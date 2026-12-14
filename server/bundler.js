// A focused ERC-4337 v0.8 bundler for PQ agent wallets. It serves only accounts
// from our PQAgentFactory, bundles one UserOperation per transaction, and
// measures gas with eth_simulateV1 against the live chain before it signs
// anything. Methods: eth_chainId, eth_supportedEntryPoints,
// eth_estimateUserOperationGas, eth_sendUserOperation,
// eth_getUserOperationReceipt, eth_getUserOperationByHash.

import {
  decodeErrorResult, decodeEventLog, decodeFunctionData, encodeFunctionData, getAddress, isAddressEqual,
  numberToHex, parseEventLogs, size, hexToBytes, keccak256,
} from "viem";
import { entryPoint08Abi, toPackedUserOperation } from "viem/account-abstraction";
import { accountAbi, factoryAbi } from "../shared/abi.js";

const MAX_USER_OP_BYTES = 40_000;
// Gas the outer transaction spends outside EntryPoint's per-op accounting (measured
// 3.7k-8.6k on BSC; this keeps the bundler at or above break-even).
const PER_OP_OVERHEAD = 35_000n;
const VERIFICATION_MARGIN_BPS = 1_200n; // +12%
const CALL_MARGIN = 15_000n;
// Added to the estimated preVerificationGas so a signed op still clears the send-time floor:
// the floor is priced on the final op, whose gas fields encode to a few more non-zero bytes.
const PVG_SLACK = 1_000n;
const SIM_GAS = 30_000_000n;
const BLOB_CODE_SIZE = 20545;
// Reuse our own last nonce + 1 only this soon after sending: long enough to ride over an RPC
// node whose pending count lags, short enough that a dropped transaction's gap heals itself.
const NONCE_MEMORY_MS = 30_000;
const NONCE_ERRORS = /nonce too low|nonce has already been used|replacement transaction underpriced/i;
const KNOWN_TX_ERRORS = /already known|known transaction/i;

export class RpcError extends Error {
  constructor(code, message, data) {
    super(message);
    this.code = code;
    this.data = data;
  }
}

const big = (v, field) => {
  if (typeof v !== "string" || !/^0x[0-9a-fA-F]{1,64}$/.test(v)) throw new RpcError(-32602, `Invalid ${field}.`);
  return BigInt(v);
};
const hexData = (v, field) => {
  if (typeof v !== "string" || !/^0x([0-9a-fA-F]{2})*$/.test(v)) throw new RpcError(-32602, `Invalid ${field}.`);
  return v;
};

export function parseUserOperation(raw) {
  if (!raw || typeof raw !== "object") throw new RpcError(-32602, "Missing UserOperation.");
  if (raw.paymaster && raw.paymaster !== "0x") throw new RpcError(-32602, "Paymasters are not supported.");
  if (raw.eip7702Auth) throw new RpcError(-32602, "EIP-7702 authorizations are not supported.");
  const op = {
    sender: getAddress(raw.sender),
    nonce: big(raw.nonce, "nonce"),
    callData: hexData(raw.callData, "callData"),
    callGasLimit: big(raw.callGasLimit, "callGasLimit"),
    verificationGasLimit: big(raw.verificationGasLimit, "verificationGasLimit"),
    preVerificationGas: big(raw.preVerificationGas, "preVerificationGas"),
    maxFeePerGas: big(raw.maxFeePerGas, "maxFeePerGas"),
    maxPriorityFeePerGas: big(raw.maxPriorityFeePerGas, "maxPriorityFeePerGas"),
    signature: hexData(raw.signature, "signature"),
  };
  if (raw.factory && raw.factory !== "0x") {
    op.factory = getAddress(raw.factory);
    op.factoryData = hexData(raw.factoryData, "factoryData");
  }
  return op;
}

function calldataGas(hex) {
  let gas = 0n;
  for (const b of hexToBytes(hex)) gas += b === 0 ? 4n : 16n;
  return gas;
}

function decodeFailure(data) {
  if (!data || data === "0x") return "reverted without a reason";
  try {
    const err = decodeErrorResult({ abi: [...entryPoint08Abi, ...factoryAbi, ...accountAbi], data });
    if (err.errorName === "FailedOp") return err.args[1];
    if (err.errorName === "FailedOpWithRevert") {
      let inner = err.args[2];
      try {
        inner = decodeErrorResult({ abi: [...factoryAbi, ...accountAbi], data: err.args[2] }).errorName;
      } catch {}
      return `${err.args[1]} (${inner})`;
    }
    return err.errorName;
  } catch {
    return `reverted: ${data.slice(0, 138)}`;
  }
}

/** The agent's calls as { to, value } for the activity feed. */
export function describeCalls(callData) {
  const { functionName, args } = decodeFunctionData({ abi: accountAbi, data: callData });
  const list = functionName === "execute" ? [{ target: args[0], value: args[1], data: args[2] }] : args[0];
  return list.map((c) => ({ to: getAddress(c.target), value: c.value.toString(), hasData: c.data !== "0x" }));
}

/**
 * executor: { address, signTransaction(tx) -> serialized hex }. Transactions are signed here and
 * sent raw, so the hash is known before broadcast and a resend of the same bytes is harmless.
 */
export function createBundler({
  chain, executor, config, store, log = console,
  clock = Date.now, receiptTimeoutMs = 180_000, penaltyMs = 10 * 60_000,
}) {
  const { entryPoint, factory, verifier, chainId } = config;
  let queue = Promise.resolve();
  let lastNonce = null;
  let lastSentAt = 0;
  // Senders whose last bundle passed simulation but reverted on chain (the bundler paid for it),
  // for example because the same op was also sent to another bundler. sender -> until (ms).
  const penalties = new Map();
  const inflight = new Map(); // userOpHash -> { op, txHash, submittedAt }
  // Senders with an op being checked, submitted or mined. Reserved synchronously, before the
  // first await in send(), so two concurrent sends for one agent can't both reach the chain.
  const busySenders = new Set();
  const tracking = new Set(); // receipt-tracking promises, awaited on shutdown

  async function assertAgent(op) {
    if (op.factory) {
      if (!isAddressEqual(op.factory, factory)) throw new RpcError(-32602, "Only PQAgentFactory accounts are bundled here.");
      try {
        const { functionName } = decodeFunctionData({ abi: factoryAbi, data: op.factoryData });
        if (functionName !== "createAccount") throw new Error();
      } catch {
        throw new RpcError(-32602, "factoryData must call PQAgentFactory.createAccount.");
      }
      return;
    }
    if (store.agent(op.sender)) return;
    const [ep, fv, blob] = await Promise.all(
      ["entryPoint", "fallbackVerifier", "pkBlob"].map((functionName) =>
        chain.readContract({ address: op.sender, abi: accountAbi, functionName }).catch(() => null),
      ),
    );
    const blobCode = blob ? await chain.getCode({ address: blob }) : null;
    if (
      !ep || !fv || !isAddressEqual(ep, entryPoint) || !isAddressEqual(fv, verifier) ||
      !blobCode || size(blobCode) !== BLOB_CODE_SIZE
    ) {
      throw new RpcError(-32602, "Sender is not a PQ agent account from this deployment.");
    }
  }

  function assertCallData(op) {
    try {
      const { functionName } = decodeFunctionData({ abi: accountAbi, data: op.callData });
      if (functionName !== "execute" && functionName !== "executeBatch") throw new Error();
    } catch {
      throw new RpcError(-32602, "callData must be PQAgentAccount.execute or executeBatch.");
    }
  }

  const handleOpsData = (op) =>
    encodeFunctionData({ abi: entryPoint08Abi, functionName: "handleOps", args: [[toPackedUserOperation(op)], executor.address] });

  async function simulate(calls, stateOverrides) {
    const [block] = await chain.request({
      method: "eth_simulateV1",
      params: [{ blockStateCalls: [{ calls, ...(stateOverrides ? { stateOverrides } : {}) }], validation: false }, "latest"],
    });
    return block.calls;
  }

  /** Runs handleOps for one op on current state; returns gas used and the op's own outcome. */
  async function simulateHandleOps(op) {
    const data = handleOpsData(op);
    const [result] = await simulate([{ from: executor.address, to: entryPoint, data, gas: numberToHex(SIM_GAS) }]);
    if (result.status !== "0x1") {
      throw new RpcError(-32500, decodeFailure(result.error?.data ?? result.returnData), { simulated: true });
    }
    const events = parseEventLogs({ abi: entryPoint08Abi, logs: result.logs ?? [] });
    const opEvent = events.find((e) => e.eventName === "UserOperationEvent");
    const revert = events.find((e) => e.eventName === "UserOperationRevertReason");
    let reason = null;
    if (revert) reason = decodeFailure(revert.args.revertReason);
    return { gasUsed: BigInt(result.gasUsed), data, success: opEvent?.args.success ?? false, reason, actualGasUsed: opEvent?.args.actualGasUsed };
  }

  /** Gas the account's execute/executeBatch needs, measured as a call from the EntryPoint. */
  async function measureCallGas(op) {
    const call = { from: entryPoint, to: op.sender, data: op.callData, gas: numberToHex(SIM_GAS) };
    let calls = [call];
    const overrides = { [op.sender]: { balance: numberToHex(10n ** 24n) } };
    if (op.factory) {
      // The account does not exist yet: create it in the simulated block first.
      const senderCreator = await chain.readContract({ address: factory, abi: factoryAbi, functionName: "senderCreator" });
      calls = [{ from: senderCreator, to: op.factory, data: op.factoryData, gas: numberToHex(SIM_GAS) }, call];
    }
    const results = await simulate(calls, overrides);
    const last = results[results.length - 1];
    if (last.status !== "0x1") {
      throw new RpcError(-32521, `The agent's call would revert: ${decodeFailure(last.error?.data ?? last.returnData)}`);
    }
    return BigInt(last.gasUsed) - 21_000n - calldataGas(op.callData) + CALL_MARGIN;
  }

  async function estimate(rawOp, ep) {
    if (!ep || !isAddressEqual(getAddress(ep), entryPoint)) throw new RpcError(-32602, "Unsupported EntryPoint.");
    const op = parseUserOperation(rawOp);
    await assertAgent(op);
    assertCallData(op);

    const sim = await simulateHandleOps(op);
    if (!sim.success) throw new RpcError(-32521, `The agent's call would revert: ${sim.reason ?? "unknown reason"}`);
    const callGasLimit = await measureCallGas(op);
    const txCalldataGas = calldataGas(sim.data);
    const preVerificationGas = 21_000n + txCalldataGas + PER_OP_OVERHEAD + PVG_SLACK;
    // Everything handleOps spent beyond intrinsic cost, which bounds validation (+ deployment) from above.
    const executed = sim.gasUsed - 21_000n - txCalldataGas;
    const verificationGasLimit = (executed * (10_000n + VERIFICATION_MARGIN_BPS)) / 10_000n;
    return {
      preVerificationGas: numberToHex(preVerificationGas),
      verificationGasLimit: numberToHex(verificationGasLimit),
      callGasLimit: numberToHex(callGasLimit),
      paymasterVerificationGasLimit: "0x0",
      paymasterPostOpGasLimit: "0x0",
    };
  }

  async function send(rawOp, ep) {
    if (!ep || !isAddressEqual(getAddress(ep), entryPoint)) throw new RpcError(-32602, "Unsupported EntryPoint.");
    const op = parseUserOperation(rawOp);
    await assertAgent(op);
    assertCallData(op);
    const opData = handleOpsData(op);
    if (size(opData) > MAX_USER_OP_BYTES) throw new RpcError(-32602, "UserOperation too large.");
    // The bundler pays the outer transaction's intrinsic and calldata gas; EntryPoint pays it
    // back only through preVerificationGas.
    const minPreVerificationGas = 21_000n + calldataGas(opData) + PER_OP_OVERHEAD;
    if (op.preVerificationGas < minPreVerificationGas) {
      throw new RpcError(-32602, `preVerificationGas must be at least ${minPreVerificationGas}. Use eth_estimateUserOperationGas.`);
    }
    const senderKey = op.sender.toLowerCase();
    const until = penalties.get(senderKey);
    if (until !== undefined) {
      if (clock() < until) {
        throw new RpcError(-32504, `This agent's last UserOperation reverted on chain after passing simulation. Try again in ${Math.ceil((until - clock()) / 1000)} s.`);
      }
      penalties.delete(senderKey);
    }
    if (busySenders.has(senderKey)) throw new RpcError(-32602, "This agent already has a UserOperation in flight.");
    busySenders.add(senderKey);
    let handedOff = false;
    try {
      const hash = await submit(op);
      handedOff = true;
      return hash;
    } finally {
      if (!handedOff) busySenders.delete(senderKey);
    }
  }

  async function submit(op) {
    const gasPrice = await chain.getGasPrice();
    if (op.maxFeePerGas < gasPrice || op.maxPriorityFeePerGas < gasPrice) {
      throw new RpcError(-32602, `maxFeePerGas and maxPriorityFeePerGas must be at least ${gasPrice} wei.`);
    }
    const hash = await chain.readContract({
      address: entryPoint, abi: entryPoint08Abi, functionName: "getUserOpHash", args: [toPackedUserOperation(op)],
    });

    const sim = await simulateHandleOps(op);
    if (!sim.success) throw new RpcError(-32521, `The agent's call would revert: ${sim.reason ?? "unknown reason"}`);
    // EntryPoint pays the beneficiary actualGasUsed at the op's gas price (at least
    // min(maxFee, maxPriority)); the bundler pays the whole transaction at gasPrice.
    const opGasPrice = op.maxFeePerGas < op.maxPriorityFeePerGas ? op.maxFeePerGas : op.maxPriorityFeePerGas;
    if (sim.actualGasUsed === undefined || sim.actualGasUsed * opGasPrice < sim.gasUsed * gasPrice) {
      throw new RpcError(-32602, "This UserOperation would not pay back the bundler's gas. Raise preVerificationGas.");
    }

    const submission = queue.catch(() => {}).then(async () => {
      const gas = (sim.gasUsed * 120n) / 100n;
      const balance = await chain.getBalance({ address: executor.address });
      if (balance < gas * gasPrice) throw new RpcError(-32500, "The bundler is out of gas money. Try again later.");
      return broadcast({ to: entryPoint, data: sim.data, gas, gasPrice, type: "legacy" });
    });
    queue = submission;
    const txHash = await submission;

    // The transaction is out: from here nothing may throw back to the client, or it would
    // retry an op that is already on its way.
    inflight.set(hash, { op, txHash, submittedAt: Date.now() });
    try {
      store.recordUserOp({
        userOpHash: hash, sender: op.sender, txHash, creation: Boolean(op.factory), calls: describeCalls(op.callData), submittedAt: Date.now(),
      });
    } catch (e) {
      log.error?.(`store write for ${hash} failed (op was submitted in ${txHash}): ${e.message}`);
    }
    log.info?.(`userop ${hash} sender ${op.sender} tx ${txHash}`);
    const tracked = trackReceipt(hash, txHash, op.sender)
      .catch((e) => log.error?.(`receipt tracking ${hash}: ${e.shortMessage ?? e.message}`))
      .finally(() => {
        // Whatever happened (mined, reverted, timed out), the agent may send again.
        inflight.delete(hash);
        busySenders.delete(op.sender.toLowerCase());
        tracking.delete(tracked);
      });
    tracking.add(tracked);
    return hash;
  }

  function parseReceipt(hash, receipt) {
    const logs = receipt.logs;
    let opEvent;
    let revertReason = null;
    const opLogs = [];
    let collecting = true;
    for (const l of logs) {
      if (isAddressEqual(l.address, entryPoint)) {
        try {
          const ev = decodeEventLog({ abi: entryPoint08Abi, data: l.data, topics: l.topics });
          if (ev.eventName === "UserOperationEvent" && ev.args.userOpHash === hash) {
            opEvent = ev;
            collecting = false;
            continue;
          }
          if (ev.eventName === "UserOperationRevertReason" && ev.args.userOpHash === hash) {
            revertReason = decodeFailure(ev.args.revertReason);
          }
          if (ev.eventName === "BeforeExecution") continue;
        } catch {}
      }
      if (collecting) opLogs.push(l);
    }
    if (!opEvent) return null;
    return { opEvent, revertReason, opLogs };
  }

  async function nextNonce() {
    const pending = Number(await chain.getTransactionCount({ address: executor.address, blockTag: "pending" }));
    if (lastNonce !== null && clock() - lastSentAt < NONCE_MEMORY_MS && lastNonce + 1 > pending) return lastNonce + 1;
    return pending;
  }

  /** Signs and sends one transaction; moves past nonces the RPC wrongly reported as free. */
  async function broadcast(tx) {
    for (let attempt = 0; ; attempt++) {
      const nonce = await nextNonce();
      const serialized = await executor.signTransaction({ ...tx, nonce });
      const txHash = keccak256(serialized);
      try {
        await chain.sendRawTransaction({ serializedTransaction: serialized });
      } catch (e) {
        const text = `${e.details ?? ""} ${e.shortMessage ?? ""} ${e.message ?? ""}`;
        if (KNOWN_TX_ERRORS.test(text)) {
          // These exact bytes are already in the pool: it is our transaction.
        } else if (attempt < 2 && NONCE_ERRORS.test(text)) {
          lastNonce = lastNonce === null ? nonce : Math.max(lastNonce, nonce);
          lastSentAt = clock();
          log.error?.(`nonce ${nonce} was already used; retrying with the next one`);
          continue;
        } else {
          throw e;
        }
      }
      lastNonce = nonce;
      lastSentAt = clock();
      return txHash;
    }
  }

  async function trackReceipt(hash, txHash, sender) {
    let receipt;
    try {
      receipt = await chain.waitForTransactionReceipt({ hash: txHash, timeout: receiptTimeoutMs });
    } catch (e) {
      const known = await chain.getTransaction({ hash: txHash }).then(
        () => true,
        (err) => err?.name !== "TransactionNotFoundError", // other errors: can't tell, assume known
      );
      if (known) throw e;
      store.recordUserOp({ userOpHash: hash, txHash, failed: true, dropped: true });
      log.error?.(`userop ${hash}: transaction ${txHash} was dropped before it was mined`);
      return;
    }
    const parsed = parseReceipt(hash, receipt);
    const entry = inflight.get(hash);
    if (!parsed) {
      store.recordUserOp({ userOpHash: hash, txHash, failed: true, status: receipt.status, blockNumber: Number(receipt.blockNumber) });
      if (receipt.status === "reverted" && sender) {
        penalties.set(sender.toLowerCase(), clock() + penaltyMs);
        log.error?.(`userop ${hash}: bundle ${txHash} reverted on chain; ${sender} paused for ${penaltyMs / 1000} s`);
      }
      return;
    }
    const { opEvent } = parsed;
    store.recordUserOp({
      userOpHash: hash,
      sender: opEvent.args.sender,
      txHash,
      blockNumber: Number(receipt.blockNumber),
      success: opEvent.args.success,
      actualGasCost: opEvent.args.actualGasCost.toString(),
      actualGasUsed: opEvent.args.actualGasUsed.toString(),
      minedAt: Date.now(),
    });
    for (const ev of parseEventLogs({ abi: factoryAbi, logs: receipt.logs })) {
      if (ev.eventName === "AgentDeployed" && isAddressEqual(ev.address, factory)) {
        store.recordAgent({
          account: ev.args.account,
          ownerKeyHash: ev.args.ownerKeyHash,
          pkBlob: ev.args.pkBlob,
          name: ev.args.name,
          publicKeyHash: keccak256(ev.args.publicKey),
          txHash,
          blockNumber: Number(receipt.blockNumber),
          deployedAt: Date.now(),
        });
      }
    }
    if (entry) log.info?.(`mined ${hash} success=${opEvent.args.success} gas=${opEvent.args.actualGasUsed}`);
  }

  async function receipt(hash) {
    if (typeof hash !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(hash)) throw new RpcError(-32602, "Invalid hash.");
    const rec = store.userOp(hash);
    if (!rec?.txHash) return null;
    const txReceipt = await chain.getTransactionReceipt({ hash: rec.txHash }).catch(() => null);
    if (!txReceipt) return null;
    const parsed = parseReceipt(hash, txReceipt);
    if (!parsed) return null;
    const { opEvent, revertReason, opLogs } = parsed;
    const json = (v) => JSON.parse(JSON.stringify(v, (_, x) => (typeof x === "bigint" ? numberToHex(x) : x)));
    return {
      userOpHash: hash,
      entryPoint,
      sender: opEvent.args.sender,
      nonce: numberToHex(opEvent.args.nonce),
      paymaster: opEvent.args.paymaster,
      actualGasCost: numberToHex(opEvent.args.actualGasCost),
      actualGasUsed: numberToHex(opEvent.args.actualGasUsed),
      success: opEvent.args.success,
      reason: revertReason ?? "",
      logs: json(opLogs),
      receipt: json(txReceipt),
    };
  }

  async function byHash(hash) {
    if (typeof hash !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(hash)) throw new RpcError(-32602, "Invalid hash.");
    const rec = store.userOp(hash);
    if (!rec?.txHash) return null;
    const tx = await chain.getTransaction({ hash: rec.txHash }).catch(() => null);
    if (!tx) return null;
    return {
      entryPoint,
      transactionHash: rec.txHash,
      blockHash: tx.blockHash,
      blockNumber: tx.blockNumber == null ? null : numberToHex(tx.blockNumber),
      userOperation: inflight.get(hash)?.op ? JSON.parse(JSON.stringify(inflight.get(hash).op, (_, x) => (typeof x === "bigint" ? numberToHex(x) : x))) : null,
    };
  }

  return {
    async handle(method, params) {
      switch (method) {
        case "eth_chainId": return numberToHex(chainId);
        case "eth_supportedEntryPoints": return [entryPoint];
        case "eth_estimateUserOperationGas": return estimate(params?.[0], params?.[1]);
        case "eth_sendUserOperation": return send(params?.[0], params?.[1]);
        case "eth_getUserOperationReceipt": return receipt(params?.[0]);
        case "eth_getUserOperationByHash": return byHash(params?.[0]);
        default: throw new RpcError(-32601, `Method ${method} is not supported by this bundler.`);
      }
    },
    inflightCount: () => inflight.size,
    /**
     * Picks up receipt tracking for ops submitted before a restart, so their outcome and any
     * AgentDeployed event still reach the store (and the world view). Returns how many.
     */
    resume() {
      const pending = store.unsettledUserOps?.() ?? [];
      for (const rec of pending) {
        const tracked = trackReceipt(rec.userOpHash, rec.txHash, rec.sender)
          .catch((e) => log.error?.(`resumed receipt ${rec.userOpHash}: ${e.shortMessage ?? e.message}`))
          .finally(() => tracking.delete(tracked));
        tracking.add(tracked);
      }
      return pending.length;
    },
    /**
     * Resolves once every queued submission has reached the chain, then waits up to
     * receiptWaitMs for their receipts. A receipt not recorded by then is still served later
     * by eth_getUserOperationReceipt, which looks the transaction up by hash.
     */
    async drain(receiptWaitMs = 10_000) {
      await queue.catch(() => {});
      let timer;
      await Promise.race([
        Promise.allSettled([...tracking]),
        new Promise((r) => { timer = setTimeout(r, receiptWaitMs); }),
      ]);
      clearTimeout(timer);
    },
  };
}
