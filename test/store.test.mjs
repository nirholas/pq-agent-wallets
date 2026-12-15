import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStore } from "../server/store.js";
import { createBundler } from "../server/bundler.js";
import { bundlerConfig, fakeChain, fakeExecutor, memoryStore, quietLog } from "./helpers.mjs";

const A = "0x1111111111111111111111111111111111111111";
const B = "0x2222222222222222222222222222222222222222";
const hash = (n) => `0x${n.toString(16).padStart(64, "0")}`;

test("replays both logs, merges updates and survives a torn last line", () => {
  const dir = mkdtempSync(join(tmpdir(), "pq-store-"));
  try {
    const s1 = openStore(dir);
    s1.recordAgent({ account: A.toLowerCase(), name: "Atlas", blockNumber: 5 });
    s1.recordAgent({ account: B, name: "Nova", blockNumber: 9 });
    s1.recordUserOp({ userOpHash: hash(1), sender: A, txHash: hash(100) });
    s1.recordUserOp({ userOpHash: hash(1), blockNumber: 6, success: true });
    s1.recordUserOp({ userOpHash: hash(2), sender: B, txHash: hash(101) }); // never mined
    appendFileSync(join(dir, "userops.jsonl"), '{"userOpHash":"0x03","blockN'); // crash mid-write

    const s2 = openStore(dir);
    assert.deepEqual(s2.agents().map((a) => a.name), ["Nova", "Atlas"], "newest first");
    assert.equal(s2.agent(A.toLowerCase()).account, A, "addresses are checksummed");
    assert.deepEqual(s2.userOp(hash(1).toUpperCase().replace("0X", "0x")), { userOpHash: hash(1), sender: A, txHash: hash(100), blockNumber: 6, success: true });
    assert.deepEqual(s2.recentUserOps().map((o) => o.userOpHash), [hash(1)], "only mined ops in the feed");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("A10: sorted views are cached until the next write", () => {
  const dir = mkdtempSync(join(tmpdir(), "pq-store-"));
  try {
    const s = openStore(dir);
    s.recordAgent({ account: A, name: "Atlas", blockNumber: 5 });
    const first = s.agents();
    assert.equal(s.agents(), first, "same array while nothing changed");
    s.recordAgent({ account: B, name: "Nova", blockNumber: 9 });
    assert.notEqual(s.agents(), first);
    assert.equal(s.agents()[0].name, "Nova");
    s.recordUserOp({ userOpHash: hash(1), blockNumber: 3, success: false });
    s.recordUserOp({ userOpHash: hash(2), blockNumber: 4, success: true });
    assert.deepEqual(s.recentUserOps(1).map((o) => o.blockNumber), [4]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("eth_getUserOperationByHash validates its argument", async () => {
  const bundler = createBundler({ chain: fakeChain(), executor: fakeExecutor(), config: bundlerConfig, store: memoryStore(), log: quietLog });
  await assert.rejects(bundler.handle("eth_getUserOperationByHash", ["nope"]), /Invalid hash/);
  await assert.rejects(bundler.handle("eth_getUserOperationByHash", [{}]), /Invalid hash/);
  assert.equal(await bundler.handle("eth_getUserOperationByHash", [hash(9)]), null);
});

test("resume() records ops and agents that were mined while the server was down", async () => {
  const { encodeAbiParameters, encodeEventTopics, keccak256 } = await import("viem");
  const { factoryAbi } = await import("../shared/abi.js");
  const { FACTORY, userOperationEventLog } = await import("./helpers.mjs");
  const dir = mkdtempSync(join(tmpdir(), "pq-store-"));
  try {
    const before = openStore(dir);
    before.recordUserOp({ userOpHash: hash(7), sender: A, txHash: hash(700), creation: true }); // then the server died
    before.recordUserOp({ userOpHash: hash(8), sender: B, txHash: hash(800), blockNumber: 3, success: true }); // settled

    const store = openStore(dir);
    assert.deepEqual(store.unsettledUserOps().map((o) => o.userOpHash), [hash(7)]);
    const publicKey = `0x${"5a".repeat(1312)}`;
    const ev = factoryAbi.find((x) => x.type === "event" && x.name === "AgentDeployed");
    const agentLog = {
      address: FACTORY,
      topics: encodeEventTopics({ abi: factoryAbi, eventName: "AgentDeployed", args: { account: A, ownerKeyHash: keccak256(publicKey) } }),
      data: encodeAbiParameters(ev.inputs.filter((i) => !i.indexed), [B, "Atlas", publicKey]),
    };
    const chain = fakeChain({
      receipt: async () => ({ status: "success", blockNumber: 12n, logs: [agentLog, userOperationEventLog({ userOpHash: hash(7), sender: A, actualGasUsed: 7_000_000n })] }),
    });
    const bundler = createBundler({ chain, executor: fakeExecutor(), config: bundlerConfig, store, log: quietLog });
    assert.equal(bundler.resume(), 1);
    await bundler.drain(1_000);
    assert.equal(store.userOp(hash(7)).blockNumber, 12);
    assert.equal(store.userOp(hash(7)).success, true);
    assert.equal(store.agent(A).name, "Atlas");
    assert.deepEqual(store.unsettledUserOps(), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("compacts a log that holds mostly superseded lines, atomically and losslessly", () => {
  const dir = mkdtempSync(join(tmpdir(), "pq-store-"));
  try {
    const s1 = openStore(dir, { compactMinLines: 10 });
    for (let i = 1; i <= 5; i++) {
      s1.recordUserOp({ userOpHash: hash(i), sender: A, txHash: hash(100 + i) });
      s1.recordUserOp({ userOpHash: hash(i), blockNumber: i, success: i !== 3 });
      s1.recordUserOp({ userOpHash: hash(i), actualGasUsed: String(1_000_000 + i) });
    }
    s1.recordUserOp({ userOpHash: hash(6), sender: B, txHash: hash(106) }); // still pending
    s1.recordAgent({ account: A, name: "Atlas", blockNumber: 1 });
    const before = readFileSync(join(dir, "userops.jsonl"), "utf8").trim().split("\n").length;
    assert.equal(before, 16);

    const s2 = openStore(dir, { compactMinLines: 10 });
    assert.deepEqual(s2.compacted, { userOps: { before: 16, after: 6 } }, "the 1-line agents log is left alone");
    assert.equal(readFileSync(join(dir, "userops.jsonl"), "utf8").trim().split("\n").length, 6);
    assert.ok(!existsSync(join(dir, "userops.jsonl.compact")), "temp file renamed away");
    assert.deepEqual(s2.counts(), { agents: 1, userOps: 6, mined: 4, failed: 1, pending: 1 });

    const s3 = openStore(dir, { compactMinLines: 10 });
    assert.deepEqual(s3.compacted, {}, "a compact log is not rewritten again");
    assert.deepEqual(s3.userOp(hash(2)), s1.userOp(hash(2)));
    assert.deepEqual(s3.unsettledUserOps().map((o) => o.userOpHash), [hash(6)]);
    s3.recordUserOp({ userOpHash: hash(6), blockNumber: 9, success: true });
    assert.equal(openStore(dir).userOp(hash(6)).blockNumber, 9, "appends after compaction replay");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
