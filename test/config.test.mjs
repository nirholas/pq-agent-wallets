import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadConfig } from "../server/config.js";

const KEY = `0x${"11".repeat(32)}`;
// deployments/bsc-fork.json is gitignored, so tests use the committed test fixture.
const env = (extra = {}) => ({ NETWORK: "test-fixture", BUNDLER_PRIVATE_KEY: KEY, ...extra });

test("loads the fixture deployment with defaults", () => {
  const c = loadConfig(env());
  assert.equal(c.chainId, 56);
  assert.equal(c.port, 8787);
  assert.equal(c.trustProxy, null);
  assert.deepEqual(c.limits, { rpc: 600, send: 12, estimate: 30, health: 30 });
  assert.deepEqual(c.rpcUrls, ["http://127.0.0.1:8545"]);
});

test("A4: a missing deployment file fails with a pointer to the fix", () => {
  assert.throws(() => loadConfig(env({ NETWORK: "bsc-nowhere" })), /deployments\/bsc-nowhere\.json is missing.*deploy\.mjs/);
});

test("rejects path-like NETWORK values", () => {
  assert.throws(() => loadConfig(env({ NETWORK: "../package" })), /not a deployment name/);
});

test("fails fast on a missing or malformed key", () => {
  assert.throws(() => loadConfig(env({ BUNDLER_PRIVATE_KEY: "" })), /Set BUNDLER_PRIVATE_KEY/);
  assert.throws(() => loadConfig(env({ BUNDLER_PRIVATE_KEY: "0x1234" })), /64 hex/);
});

test("fails fast on bad numbers, proxies and RPC URLs", () => {
  assert.throws(() => loadConfig(env({ PORT: "eighty" })), /PORT must be a positive integer/);
  assert.throws(() => loadConfig(env({ SEND_RATE: "0" })), /SEND_RATE/);
  assert.throws(() => loadConfig(env({ TRUST_PROXY: "yes" })), /TRUST_PROXY/);
  assert.throws(() => loadConfig(env({ BSC_RPC_URLS: "ws://x" })), /http\(s\)/);
  assert.equal(loadConfig(env({ TRUST_PROXY: "cloudflare" })).trustProxy, "cloudflare");
});

test("the fixture's addresses are the deterministic mainnet ones the README documents", () => {
  const fixture = JSON.parse(readFileSync(new URL("../deployments/test-fixture.json", import.meta.url)));
  assert.equal(fixture.factory, "0xfABc8883383D596a33bE14e5E5259CE15c83365A");
});
