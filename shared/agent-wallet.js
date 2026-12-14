// Client side of an agent wallet: address prediction, UserOperation building,
// ML-DSA-44 signing and submission to an ERC-4337 bundler. Runs unchanged in
// the browser and in Node (scripts/e2e.mjs).

import {
  concat, encodeFunctionData, formatEther, getContractAddress, hexToBytes, keccak256, numberToHex, toHex, zeroHash, size,
} from "viem";
import { entryPoint08Abi, toPackedUserOperation } from "viem/account-abstraction";
import { accountAbi, factoryAbi } from "./abi.js";

const BLOB_INIT_PREFIX = "0x615041" + "80600a3d393df3"; // PUSH2 20545 ... (see PQAgentFactory._blobInitCode)

// Draft limits for the first signature; the bundler measures the real values.
const DRAFT = {
  deployed: { verificationGasLimit: 3_000_000n, callGasLimit: 600_000n, preVerificationGas: 400_000n },
  creation: { verificationGasLimit: 10_000_000n, callGasLimit: 600_000n, preVerificationGas: 800_000n },
};

/** EVM calldata cost: 16 gas per non-zero byte, 4 per zero byte. */
function calldataGas(hex) {
  let gas = 0n;
  for (const b of hexToBytes(hex)) gas += b === 0 ? 4n : 16n;
  return gas;
}

export function blobAddressOf(factory, blobHex) {
  return getContractAddress({
    opcode: "CREATE2",
    from: factory,
    salt: zeroHash,
    bytecodeHash: keccak256(concat([BLOB_INIT_PREFIX, blobHex])),
  });
}

/**
 * How much of a full withdrawal comes from the EntryPoint deposit and how much from the
 * account's balance. EntryPoint takes the prefund from the deposit first and asks the
 * account for the rest during validation, so: deposit >= prefund leaves the whole balance
 * free; otherwise the shortfall comes out of the balance.
 */
export function planWithdrawAll({ balance, deposit, prefund }) {
  const fromDeposit = deposit > prefund ? deposit - prefund : 0n;
  const shortfall = prefund > deposit ? prefund - deposit : 0n;
  const fromBalance = balance > shortfall ? balance - shortfall : 0n;
  return { fromDeposit, fromBalance, total: fromDeposit + fromBalance };
}

export function saltFor(name, seedHex) {
  return keccak256(concat([toHex("pq-agent-wallets/salt/v1:"), toHex(name), seedHex]));
}

/// JSON-RPC over fetch with readable errors (ERC-4337 bundlers return AAxx reasons in error.message).
export function jsonRpc(url) {
  let id = 0;
  return async (method, params = []) => {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }),
    });
    if (!res.ok && res.status !== 400) throw new Error(`${method}: HTTP ${res.status}`);
    const body = await res.json();
    if (body.error) {
      const err = new Error(body.error.message ?? `${method} failed`);
      err.code = body.error.code;
      err.data = body.error.data;
      throw err;
    }
    return body.result;
  };
}

function toRpcUserOperation(op) {
  const out = {
    sender: op.sender,
    nonce: numberToHex(op.nonce),
    callData: op.callData,
    callGasLimit: numberToHex(op.callGasLimit),
    verificationGasLimit: numberToHex(op.verificationGasLimit),
    preVerificationGas: numberToHex(op.preVerificationGas),
    maxFeePerGas: numberToHex(op.maxFeePerGas),
    maxPriorityFeePerGas: numberToHex(op.maxPriorityFeePerGas),
    signature: op.signature,
  };
  if (op.factory) {
    out.factory = op.factory;
    out.factoryData = op.factoryData;
  }
  return out;
}

export function encodeCalls(calls) {
  if (calls.length === 1) {
    const [c] = calls;
    return encodeFunctionData({ abi: accountAbi, functionName: "execute", args: [c.to, c.value ?? 0n, c.data ?? "0x"] });
  }
  return encodeFunctionData({
    abi: accountAbi,
    functionName: "executeBatch",
    args: [calls.map((c) => ({ target: c.to, value: c.value ?? 0n, data: c.data ?? "0x" }))],
  });
}

/**
 * @param {object} p
 * @param {import("viem").PublicClient} p.client  chain reads
 * @param {(method: string, params?: any[]) => Promise<any>} p.bundler  bundler JSON-RPC
 * @param {{ entryPoint: `0x${string}`, factory: `0x${string}` }} p.deployment
 * @param {ReturnType<import("./pq-signer.js").agentKeyFromSeed>} p.key  blob() and sign() may also return promises
 * @param {`0x${string}`} p.salt
 * @param {string} p.name
 */
export async function openAgentWallet({ client, bundler, deployment, key, salt, name }) {
  const { entryPoint, factory } = deployment;
  const blob = await key.blob();
  const pkBlob = blobAddressOf(factory, blob);
  const address = await client.readContract({
    address: factory, abi: factoryAbi, functionName: "getAddress", args: [key.ownerKeyHash, pkBlob, salt],
  });

  const isDeployed = async () => {
    const code = await client.getCode({ address });
    return Boolean(code && code !== "0x");
  };

  const userOpHash = (op) =>
    client.readContract({
      address: entryPoint, abi: entryPoint08Abi, functionName: "getUserOpHash", args: [toPackedUserOperation(op)],
    });

  const sign = async (op) => {
    const hash = await userOpHash(op);
    return { ...op, signature: await key.sign(hash), hash };
  };

  /** Builds, measures, signs and submits one UserOperation. `onStep` reports progress. */
  /**
   * `calls` is an array, or a function `({ balance, deposit, prefund }) => calls` that is
   * called once for the draft and again with the final prefund, so amounts can be sized to
   * exactly what the UserOperation leaves (see withdrawAll).
   */
  async function send(calls, { onStep = () => {} } = {}) {
    const deployed = await isDeployed();
    const [nonce, gasPrice] = await Promise.all([
      client.readContract({ address: entryPoint, abi: entryPoint08Abi, functionName: "getNonce", args: [address, 0n] }),
      client.getGasPrice(),
    ]);
    const limits = deployed ? DRAFT.deployed : DRAFT.creation;
    const [balance, deposit] = await Promise.all([
      client.getBalance({ address }),
      client.readContract({ address: entryPoint, abi: entryPoint08Abi, functionName: "balanceOf", args: [address] }),
    ]);
    const prefundOf = (l) => (l.verificationGasLimit + l.callGasLimit + l.preVerificationGas) * gasPrice;
    const callsFor = (prefund) => (typeof calls === "function" ? calls({ balance, deposit, prefund }) : calls);
    const draftCalls = callsFor(prefundOf(limits));
    const spend = draftCalls.reduce((sum, c) => sum + (c.value ?? 0n), 0n);
    const need = prefundOf(limits) + spend;
    if (balance + deposit < need) {
      throw Object.assign(
        new Error(`The agent wallet holds ${formatEther(balance + deposit)} BNB but needs ${formatEther(need)} BNB ` +
          `(${formatEther(spend)} to send plus up to ${formatEther(need - spend)} gas prefund; unused prefund stays with the agent).`),
        { code: "INSUFFICIENT_FUNDS", need, have: balance + deposit },
      );
    }
    const base = {
      sender: address,
      nonce,
      callData: encodeCalls(draftCalls),
      maxFeePerGas: gasPrice,
      maxPriorityFeePerGas: gasPrice,
      ...(deployed
        ? {}
        : {
            factory,
            factoryData: encodeFunctionData({
              abi: factoryAbi, functionName: "createAccount", args: [key.publicKey, blob, salt, name],
            }),
          }),
    };

    onStep("sign-draft");
    const draft = await sign({ ...base, ...limits });
    onStep("estimate");
    const est = await bundler("eth_estimateUserOperationGas", [toRpcUserOperation(draft), entryPoint]);
    onStep("sign");
    const final = {
      verificationGasLimit: BigInt(est.verificationGasLimit),
      callGasLimit: BigInt(est.callGasLimit),
      preVerificationGas: BigInt(est.preVerificationGas),
    };
    // Amounts may depend on the prefund; only values change, so the measured gas still holds.
    const finalCalls = typeof calls === "function" ? callsFor(prefundOf(final)) : draftCalls;
    const finalCallData = encodeCalls(finalCalls);
    // Re-sized amounts can turn zero bytes into non-zero ones; the bundler prices calldata
    // into preVerificationGas, so carry any increase over from the measured draft.
    const grew = calldataGas(finalCallData) - calldataGas(base.callData);
    if (grew > 0n) final.preVerificationGas += grew;
    const signed = await sign({ ...base, callData: finalCallData, ...final });
    onStep("submit", { userOpHash: signed.hash, bytes: size(signed.signature) });
    const returned = await bundler("eth_sendUserOperation", [toRpcUserOperation(signed), entryPoint]);
    if (returned.toLowerCase() !== signed.hash.toLowerCase()) throw new Error("Bundler returned an unexpected UserOperation hash.");

    for (let attempt = 0; attempt < 120; attempt++) {
      const receipt = await bundler("eth_getUserOperationReceipt", [signed.hash]);
      if (receipt) {
        onStep("mined", receipt);
        if (!receipt.success) throw Object.assign(new Error(receipt.reason || "The UserOperation reverted on-chain."), { receipt });
        return { userOpHash: signed.hash, receipt, signatureBytes: size(signed.signature) };
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
    throw new Error(`No receipt for ${signed.hash} after 2 minutes. It may still land; check the explorer.`);
  }

  /**
   * Sends everything the agent holds to `to`, including its EntryPoint deposit (where
   * unused gas prefund accumulates). Only the gas of this UserOperation stays behind:
   * its unused prefund is refunded to the deposit after execution, as ERC-4337 requires.
   */
  function withdrawAll(to, options) {
    return send((ctx) => {
      const plan = planWithdrawAll(ctx);
      if (plan.total <= 0n) throw Object.assign(new Error("Nothing to withdraw: the wallet only holds this operation's gas."), { code: "NOTHING_TO_WITHDRAW" });
      // Always both calls (withdrawTo of 0 is valid), so the draft the bundler measures
      // has the same shape as the final operation whatever the amounts turn out to be.
      return [
        { to: entryPoint, data: encodeFunctionData({ abi: entryPoint08Abi, functionName: "withdrawTo", args: [to, plan.fromDeposit] }) },
        { to, value: plan.fromBalance },
      ];
    }, options);
  }

  /** Upper bound of BNB the next UserOperation can draw for gas, at current prices. */
  async function maxGasCost() {
    const deployed = await isDeployed();
    const d = deployed ? DRAFT.deployed : DRAFT.creation;
    const gasPrice = await client.getGasPrice();
    return (d.verificationGasLimit + d.callGasLimit + d.preVerificationGas) * gasPrice;
  }

  return { address, pkBlob, isDeployed, send, withdrawAll, maxGasCost, userOpHash };
}
