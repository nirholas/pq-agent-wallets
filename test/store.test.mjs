import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, rmSync } from "node:fs";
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
