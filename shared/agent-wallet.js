// Client side of an agent wallet: address prediction, UserOperation building,
// ML-DSA-44 signing and submission to an ERC-4337 bundler. Runs unchanged in
// the browser and in Node (scripts/e2e.mjs).

import {
  concat, encodeFunctionData, formatEther, getContractAddress, keccak256, numberToHex, toHex, zeroHash, size,
} from "viem";
import { entryPoint08Abi, toPackedUserOperation } from "viem/account-abstraction";
import { accountAbi, factoryAbi } from "./abi.js";

const BLOB_INIT_PREFIX = "0x615041" + "80600a3d393df3"; // PUSH2 20545 ... (see PQAgentFactory._blobInitCode)

// Draft limits for the first signature; the bundler measures the real values.
const DRAFT = {
  deployed: { verificationGasLimit: 3_000_000n, callGasLimit: 600_000n, preVerificationGas: 400_000n },
  creation: { verificationGasLimit: 10_000_000n, callGasLimit: 600_000n, preVerificationGas: 800_000n },
};

export function blobAddressOf(factory, blobHex) {
  return getContractAddress({
    opcode: "CREATE2",
    from: factory,
    salt: zeroHash,
    bytecodeHash: keccak256(concat([BLOB_INIT_PREFIX, blobHex])),
  });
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
 * @param {ReturnType<import("./pq-signer.js").agentKeyFromSeed>} p.key
 * @param {`0x${string}`} p.salt
 * @param {string} p.name
 */
export async function openAgentWallet({ client, bundler, deployment, key, salt, name }) {
  const { entryPoint, factory } = deployment;
  const blob = key.blob();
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
    return { ...op, signature: key.sign(hash), hash };
  };

  /** Builds, measures, signs and submits one UserOperation. `onStep` reports progress. */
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
    const spend = calls.reduce((sum, c) => sum + (c.value ?? 0n), 0n);
    const need = (limits.verificationGasLimit + limits.callGasLimit + limits.preVerificationGas) * gasPrice + spend;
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
      callData: encodeCalls(calls),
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
    const signed = await sign({
      ...base,
      verificationGasLimit: BigInt(est.verificationGasLimit),
      callGasLimit: BigInt(est.callGasLimit),
      preVerificationGas: BigInt(est.preVerificationGas),
    });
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

  /** Upper bound of BNB the next UserOperation can draw for gas, at current prices. */
  async function maxGasCost() {
    const deployed = await isDeployed();
    const d = deployed ? DRAFT.deployed : DRAFT.creation;
    const gasPrice = await client.getGasPrice();
    return (d.verificationGasLimit + d.callGasLimit + d.preVerificationGas) * gasPrice;
  }

  return { address, pkBlob, isDeployed, send, maxGasCost, userOpHash };
}
