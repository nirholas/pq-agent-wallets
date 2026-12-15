// A scripted stand-in for the chain and the executor wallet, so bundler and HTTP tests run
// offline and deterministically.

import {
  concat, decodeFunctionData, encodeAbiParameters, encodeEventTopics, encodeFunctionData, hexToString, keccak256, numberToHex,
  pad, stringToHex,
} from "viem";
import { entryPoint08Abi } from "viem/account-abstraction";
import { accountAbi } from "../shared/abi.js";

export const ENTRY_POINT = "0x4337084D9E255Ff0702461CF8895CE9E3b5Ff108";
export const FACTORY = "0xfABc8883383D596a33bE14e5E5259CE15c83365A";
export const VERIFIER = "0xa3a6EA96DbD656DA696fb3cE5554066C76Cec4d0";
export const SENDER = "0x1111111111111111111111111111111111111111";
export const SENDER_2 = "0x2222222222222222222222222222222222222222";
export const GAS_PRICE = 50_000_000n; // 0.05 gwei, BSC's floor

export const bundlerConfig = { entryPoint: ENTRY_POINT, factory: FACTORY, verifier: VERIFIER, chainId: 56 };

const opEventAbi = entryPoint08Abi.find((x) => x.type === "event" && x.name === "UserOperationEvent");

export function userOperationEventLog({ userOpHash, sender, success = true, actualGasUsed, gasPrice = GAS_PRICE, nonce = 0n }) {
  const topics = encodeEventTopics({
    abi: entryPoint08Abi, eventName: "UserOperationEvent",
    args: { userOpHash, sender, paymaster: "0x0000000000000000000000000000000000000000" },
  });
  const data = encodeAbiParameters(
    opEventAbi.inputs.filter((i) => !i.indexed),
    [nonce, success, actualGasUsed * gasPrice, actualGasUsed],
  );
  return { address: ENTRY_POINT, topics, data, blockNumber: "0x1", transactionHash: pad("0x01"), logIndex: "0x0" };
}

export const opHashFor = (sender, nonce) => keccak256(concat([sender, numberToHex(nonce, { size: 32 })]));

/** A raw (JSON-RPC shaped) UserOperation for an already-deployed agent. */
export function rawOp({ sender = SENDER, nonce = 0n, preVerificationGas = 200_000n, maxFee = GAS_PRICE, maxPriority = GAS_PRICE } = {}) {
  return {
    sender,
    nonce: numberToHex(nonce),
    callData: encodeFunctionData({ abi: accountAbi, functionName: "execute", args: [SENDER_2, 1n, "0x"] }),
    callGasLimit: numberToHex(100_000n),
    verificationGasLimit: numberToHex(2_000_000n),
    preVerificationGas: numberToHex(preVerificationGas),
    maxFeePerGas: numberToHex(maxFee),
    maxPriorityFeePerGas: numberToHex(maxPriority),
    signature: `0x${"ab".repeat(1312 + 2420)}`,
  };
}

/**
 * Fake chain. `handleOpsGasUsed` is the simulated transaction's gasUsed; the op's
 * actualGasUsed defaults to what EntryPoint would charge: preVerificationGas + execution.
 */
export function fakeChain({
  handleOpsGasUsed = 1_500_000n, executionGas = 1_400_000n, actualGasUsed, receipt,
  stalePending = false, rawError, txKnown = false,
} = {}) {
  const calls = { simulate: 0 };
  const usedNonces = new Set();
  const chain = {
    calls,
    sent: [], // transactions the "network" accepted, decoded
    async getTransactionCount() { return stalePending ? 0 : usedNonces.size; },
    async sendRawTransaction({ serializedTransaction }) {
      const tx = JSON.parse(hexToString(serializedTransaction));
      const custom = rawError?.(tx);
      if (custom) throw custom;
      if (usedNonces.has(tx.nonce)) throw Object.assign(new Error("nonce too low"), { details: "nonce too low" });
      usedNonces.add(tx.nonce);
      chain.sent.push({ ...tx, gas: BigInt(tx.gas), gasPrice: BigInt(tx.gasPrice) });
      return keccak256(serializedTransaction);
    },
    receipt: receipt ?? (() => new Promise(() => {})), // default: never mined
    async getGasPrice() { return GAS_PRICE; },
    async getBalance() { return 10n ** 18n; },
    async getBlockNumber() { return 123n; },
    async readContract({ functionName, args }) {
      if (functionName === "getUserOpHash") return opHashFor(args[0].sender, args[0].nonce);
      if (functionName === "senderCreator") return "0x449ED7C3e6Fee6a97311d4b55475DF59C44AdD33";
      throw new Error(`unexpected readContract ${functionName}`);
    },
    async request({ method, params }) {
      if (method !== "eth_simulateV1") throw new Error(`unexpected request ${method}`);
      calls.simulate += 1;
      const block = params[0].blockStateCalls[0];
      const results = block.calls.map((call) => {
        if (call.to.toLowerCase() === ENTRY_POINT.toLowerCase()) {
          // handleOps: read the op back out of the calldata to echo its hash and pvg.
          const { args } = decodeFunctionData({ abi: entryPoint08Abi, data: call.data });
          const packed = args[0][0];
          const pvg = packed.preVerificationGas;
          return {
            status: "0x1",
            gasUsed: numberToHex(handleOpsGasUsed),
            returnData: "0x",
            logs: [userOperationEventLog({
              userOpHash: opHashFor(packed.sender, packed.nonce), sender: packed.sender,
              actualGasUsed: actualGasUsed ?? pvg + executionGas,
            })],
          };
        }
        return { status: "0x1", gasUsed: numberToHex(80_000n), returnData: "0x", logs: [] };
      });
      return [{ calls: results }];
    },
    async waitForTransactionReceipt({ hash }) { return chain.receipt(hash); },
    async getTransactionReceipt() { return null; },
    async getTransaction() {
      if (txKnown) return {};
      throw Object.assign(new Error("Transaction could not be found."), { name: "TransactionNotFoundError" });
    },
  };
  return chain;
}

/** Signs by JSON-encoding the transaction, which the fake chain decodes. */
export function fakeExecutor() {
  const signed = [];
  return {
    address: "0x9C25252D074FFf6d67Fe44D7AAfe11Bd67CcCda0",
    signed,
    async signTransaction(tx) {
      signed.push(tx);
      return stringToHex(JSON.stringify(tx, (_, v) => (typeof v === "bigint" ? v.toString() : v)));
    },
  };
}

export function memoryStore({ agents = [SENDER, SENDER_2] } = {}) {
  const ops = [];
  return {
    ops,
    agent: (a) => (agents.some((x) => x.toLowerCase() === a.toLowerCase()) ? { account: a } : undefined),
    agents: () => agents.map((account) => ({ account })),
    recordAgent() {},
    recordUserOp(o) { ops.push(o); },
    userOp: (h) => ops.find((o) => o.userOpHash.toLowerCase() === String(h).toLowerCase()),
    recentUserOps: () => [],
    counts: () => ({ agents: agents.length, userOps: ops.length, mined: 0, failed: 0, pending: ops.length }),
  };
}

export const quietLog = { info() {}, error() {} };

/** Lets pending promise callbacks run. */
export const tick = () => new Promise((r) => setImmediate(r));
