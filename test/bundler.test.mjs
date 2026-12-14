import { test } from "node:test";
import assert from "node:assert/strict";
import { createBundler, parseUserOperation, RpcError } from "../server/bundler.js";
import {
  ENTRY_POINT, GAS_PRICE, SENDER, SENDER_2, bundlerConfig, fakeChain, fakeExecutor, memoryStore, quietLog, rawOp, tick,
} from "./helpers.mjs";

const make = (chainOpts = {}, execOpts = {}) => {
  const chain = fakeChain(chainOpts);
  const executor = fakeExecutor(execOpts);
  const store = memoryStore();
  const bundler = createBundler({ chain, executor, config: bundlerConfig, store, log: quietLog });
  return { chain, executor, store, bundler, send: (op) => bundler.handle("eth_sendUserOperation", [op, ENTRY_POINT]) };
};

test("estimate → send round trip is accepted and submits one transaction", async () => {
  const { bundler, executor, send } = make();
  const draft = rawOp({ preVerificationGas: 800_000n });
  const est = await bundler.handle("eth_estimateUserOperationGas", [draft, ENTRY_POINT]);
  const op = { ...draft, ...est };
  const hash = await send(op);
  assert.match(hash, /^0x[0-9a-f]{64}$/);
  assert.equal(executor.sent.length, 1);
  assert.equal(executor.sent[0].gasPrice, GAS_PRICE);
});

// A1: before the fix a zero preVerificationGas op was submitted and the bundler paid the
// outer transaction's intrinsic + calldata gas out of pocket.
test("A1: rejects an op whose preVerificationGas does not cover the outer transaction", async () => {
  const { executor, send } = make();
  await assert.rejects(send(rawOp({ preVerificationGas: 0n })), (e) => {
    assert.ok(e instanceof RpcError);
    assert.match(e.message, /preVerificationGas must be at least \d+/);
    return true;
  });
  assert.equal(executor.sent.length, 0);
});

test("A1: rejects an op that the simulation shows would not repay the bundler", async () => {
  // EntryPoint would charge the op 100k gas but the transaction burns 1.5M.
  const { executor, send } = make({ actualGasUsed: 100_000n, handleOpsGasUsed: 1_500_000n });
  await assert.rejects(send(rawOp()), /would not pay back the bundler's gas/);
  assert.equal(executor.sent.length, 0);
});

test("A1: estimate's preVerificationGas clears the send-time floor", async () => {
  const { bundler } = make();
  const est = await bundler.handle("eth_estimateUserOperationGas", [rawOp({ preVerificationGas: 1n }), ENTRY_POINT]);
  // Re-encode with the final numbers, exactly as a client signs them.
  const final = { ...rawOp(), ...est };
  const { send } = make();
  await send(final); // throws if under the floor
});

// A2: before the fix both sends passed the in-flight check (it ran before the first await,
// the entry was added after), so the bundler submitted twice and paid for a reverted second.
test("A2: concurrent sends for one agent submit only once", async () => {
  const { executor, send } = make();
  const results = await Promise.allSettled([send(rawOp({ nonce: 0n })), send(rawOp({ nonce: 0n }))]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  const rejected = results.find((r) => r.status === "rejected");
  assert.match(rejected.reason.message, /already has a UserOperation in flight/);
  assert.equal(executor.sent.length, 1);
});

test("A2: different agents are not blocked by each other", async () => {
  const { executor, send } = make();
  await Promise.all([send(rawOp({ sender: SENDER })), send(rawOp({ sender: SENDER_2 }))]);
  assert.equal(executor.sent.length, 2);
});

// A3: before the fix a receipt timeout left the agent marked in flight until a restart.
test("A3: an agent can send again after its receipt wait times out", async () => {
  const { chain, executor, send, bundler } = make();
  let fail;
  chain.receipt = () => new Promise((_, reject) => { fail = reject; });
  await send(rawOp({ nonce: 0n }));
  await assert.rejects(send(rawOp({ nonce: 1n })), /in flight/);
  fail(new Error("Timed out while waiting for transaction"));
  await tick();
  await send(rawOp({ nonce: 1n }));
  assert.equal(executor.sent.length, 2);
  assert.equal(bundler.inflightCount(), 1);
});

test("A3: an agent can send again after its op is mined", async () => {
  const { chain, executor, send, bundler } = make();
  let mine;
  chain.receipt = () => new Promise((resolve) => { mine = resolve; });
  await send(rawOp({ nonce: 0n }));
  mine({ logs: [], status: "success", blockNumber: 1n });
  await tick();
  assert.equal(bundler.inflightCount(), 0);
  await send(rawOp({ nonce: 1n }));
  assert.equal(executor.sent.length, 2);
});

test("a failed submission releases the agent", async () => {
  const { send } = make({}, { fail: true });
  await assert.rejects(send(rawOp()), /nonce too low/);
  await assert.rejects(send(rawOp()), /nonce too low/); // not "in flight"
});

test("drain resolves even while a receipt is still pending", async () => {
  const { send, bundler } = make(); // default receipt never resolves
  await send(rawOp());
  const started = Date.now();
  await bundler.drain(50);
  assert.ok(Date.now() - started < 2_000);
});

test("refuses gas prices under the chain's", async () => {
  const { send } = make();
  await assert.rejects(send(rawOp({ maxPriority: GAS_PRICE - 1n })), /must be at least/);
});

test("refuses unknown EntryPoints and methods", async () => {
  const { bundler } = make();
  await assert.rejects(bundler.handle("eth_sendUserOperation", [rawOp(), SENDER]), /Unsupported EntryPoint/);
  await assert.rejects(bundler.handle("debug_bundler_dumpMempool", []), /not supported/);
});

test("parseUserOperation validates every numeric field and refuses paymasters", () => {
  assert.throws(() => parseUserOperation({ ...rawOp(), nonce: "12" }), /Invalid nonce/);
  assert.throws(() => parseUserOperation({ ...rawOp(), callData: "0x0" }), /Invalid callData/);
  assert.throws(() => parseUserOperation({ ...rawOp(), maxFeePerGas: `0x${"f".repeat(65)}` }), /Invalid maxFeePerGas/);
  assert.throws(() => parseUserOperation({ ...rawOp(), paymaster: SENDER }), /Paymasters/);
  assert.throws(() => parseUserOperation(null), /Missing/);
});

test("a store write failure after submission still returns the hash", async () => {
  const { store, executor, send } = make();
  store.recordUserOp = () => { throw new Error("ENOSPC: no space left on device"); };
  const hash = await send(rawOp());
  assert.match(hash, /^0x[0-9a-f]{64}$/);
  assert.equal(executor.sent.length, 1);
  await assert.rejects(send(rawOp({ nonce: 1n })), /in flight/, "the agent stays reserved until its receipt");
});
