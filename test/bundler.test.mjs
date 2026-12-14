import { test } from "node:test";
import assert from "node:assert/strict";
import { createBundler, parseUserOperation, RpcError } from "../server/bundler.js";
import {
  ENTRY_POINT, GAS_PRICE, SENDER, SENDER_2, bundlerConfig, fakeChain, fakeExecutor, memoryStore, quietLog, rawOp, tick,
} from "./helpers.mjs";

const make = (chainOpts = {}, bundlerOpts = {}) => {
  const chain = fakeChain(chainOpts);
  const executor = fakeExecutor();
  const store = memoryStore();
  const bundler = createBundler({ chain, executor, config: bundlerConfig, store, log: quietLog, ...bundlerOpts });
  return { chain, executor, store, bundler, send: (op) => bundler.handle("eth_sendUserOperation", [op, ENTRY_POINT]) };
};

test("estimate → send round trip is accepted and submits one transaction", async () => {
  const { bundler, chain, send } = make();
  const draft = rawOp({ preVerificationGas: 800_000n });
  const est = await bundler.handle("eth_estimateUserOperationGas", [draft, ENTRY_POINT]);
  const op = { ...draft, ...est };
  const hash = await send(op);
  assert.match(hash, /^0x[0-9a-f]{64}$/);
  assert.equal(chain.sent.length, 1);
  assert.equal(chain.sent[0].gasPrice, GAS_PRICE);
});

// A1: before the fix a zero preVerificationGas op was submitted and the bundler paid the
// outer transaction's intrinsic + calldata gas out of pocket.
test("A1: rejects an op whose preVerificationGas does not cover the outer transaction", async () => {
  const { chain, send } = make();
  await assert.rejects(send(rawOp({ preVerificationGas: 0n })), (e) => {
    assert.ok(e instanceof RpcError);
    assert.match(e.message, /preVerificationGas must be at least \d+/);
    return true;
  });
  assert.equal(chain.sent.length, 0);
});

test("A1: rejects an op that the simulation shows would not repay the bundler", async () => {
  // EntryPoint would charge the op 100k gas but the transaction burns 1.5M.
  const { chain, send } = make({ actualGasUsed: 100_000n, handleOpsGasUsed: 1_500_000n });
  await assert.rejects(send(rawOp()), /would not pay back the bundler's gas/);
  assert.equal(chain.sent.length, 0);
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
  const { chain, send } = make();
  const results = await Promise.allSettled([send(rawOp({ nonce: 0n })), send(rawOp({ nonce: 0n }))]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  const rejected = results.find((r) => r.status === "rejected");
  assert.match(rejected.reason.message, /already has a UserOperation in flight/);
  assert.equal(chain.sent.length, 1);
});

test("A2: different agents are not blocked by each other", async () => {
  const { chain, send } = make();
  await Promise.all([send(rawOp({ sender: SENDER })), send(rawOp({ sender: SENDER_2 }))]);
  assert.equal(chain.sent.length, 2);
});

// A3: before the fix a receipt timeout left the agent marked in flight until a restart.
test("A3: an agent can send again after its receipt wait times out", async () => {
  const { chain, send, bundler } = make();
  let fail;
  chain.receipt = () => new Promise((_, reject) => { fail = reject; });
  await send(rawOp({ nonce: 0n }));
  await assert.rejects(send(rawOp({ nonce: 1n })), /in flight/);
  fail(new Error("Timed out while waiting for transaction"));
  await tick();
  await send(rawOp({ nonce: 1n }));
  assert.equal(chain.sent.length, 2);
  assert.equal(bundler.inflightCount(), 1);
});

test("A3: an agent can send again after its op is mined", async () => {
  const { chain, send, bundler } = make();
  let mine;
  chain.receipt = () => new Promise((resolve) => { mine = resolve; });
  await send(rawOp({ nonce: 0n }));
  mine({ logs: [], status: "success", blockNumber: 1n });
  await tick();
  assert.equal(bundler.inflightCount(), 0);
  await send(rawOp({ nonce: 1n }));
  assert.equal(chain.sent.length, 2);
});

test("a failed submission releases the agent", async () => {
  const { send } = make({ rawError: () => new Error("insufficient funds for gas * price + value") });
  await assert.rejects(send(rawOp()), /insufficient funds/);
  await assert.rejects(send(rawOp()), /insufficient funds/); // not "in flight"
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
  const { store, chain, send } = make();
  store.recordUserOp = () => { throw new Error("ENOSPC: no space left on device"); };
  const hash = await send(rawOp());
  assert.match(hash, /^0x[0-9a-f]{64}$/);
  assert.equal(chain.sent.length, 1);
  await assert.rejects(send(rawOp({ nonce: 1n })), /in flight/, "the agent stays reserved until its receipt");
});

// Nonces: the bundler signs locally and sends raw bytes, so it controls the nonce.
test("a lagging pending-nonce RPC does not reuse a nonce within the memory window", async () => {
  const { chain, send } = make({ stalePending: true });
  await send(rawOp({ sender: SENDER }));
  await send(rawOp({ sender: SENDER_2 }));
  assert.deepEqual(chain.sent.map((t) => t.nonce), [0, 1]);
});

test("after the memory window, used nonces reported as free are skipped", async () => {
  let now = 1_000_000;
  const { chain, send } = make({ stalePending: true }, { clock: () => now });
  chain.receipt = async () => ({ status: "success", logs: [], blockNumber: 1n }); // settle at once
  await send(rawOp({ sender: SENDER }));
  await send(rawOp({ sender: SENDER_2 }));
  await tick();
  now += 31_000; // memory expired; the RPC still says nonce 0 is free
  await send(rawOp({ sender: SENDER, nonce: 1n }));
  assert.deepEqual(chain.sent.map((t) => t.nonce), [0, 1, 2]);
});

test("'already known' means our bytes are in the pool: the op counts as submitted", async () => {
  const { chain, send } = make({ rawError: () => new Error("already known") });
  const hash = await send(rawOp());
  assert.match(hash, /^0x[0-9a-f]{64}$/);
  assert.equal(chain.sent.length, 0);
});

test("a transaction that vanished without a receipt is recorded as dropped", async () => {
  const { chain, store, send } = make();
  chain.receipt = () => Promise.reject(new Error("Timed out while waiting for transaction"));
  const hash = await send(rawOp());
  await tick();
  await tick();
  const rec = store.ops.filter((o) => o.userOpHash === hash).at(-1);
  assert.equal(rec.dropped, true);
  assert.equal(rec.failed, true);
});

test("a transaction still known to the node is not marked dropped", async () => {
  const { chain, store, send } = make({ txKnown: true });
  chain.receipt = () => Promise.reject(new Error("Timed out while waiting for transaction"));
  const hash = await send(rawOp());
  await tick();
  await tick();
  assert.ok(!store.ops.some((o) => o.userOpHash === hash && o.dropped));
});

test("a sender whose bundle reverted on chain is paused, others are not", async () => {
  let now = 5_000_000;
  const { chain, send } = make({}, { clock: () => now, penaltyMs: 60_000 });
  chain.receipt = async () => ({ status: "reverted", logs: [], blockNumber: 9n });
  await send(rawOp({ sender: SENDER }));
  await tick();
  await tick();
  await assert.rejects(send(rawOp({ sender: SENDER, nonce: 1n })), (e) => e.code === -32504 && /reverted on chain/.test(e.message));
  await send(rawOp({ sender: SENDER_2 }));
  now += 61_000;
  await send(rawOp({ sender: SENDER, nonce: 1n }));
  assert.equal(chain.sent.length, 3);
});
