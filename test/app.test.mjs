import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect } from "node:net";
import { clientIp, createApp, createRateLimiter, rpcError, CONTENT_SECURITY_POLICY } from "../server/app.js";
import { RpcError } from "../server/bundler.js";

const dir = mkdtempSync(join(tmpdir(), "pq-app-"));
const staticDir = join(dir, "dist");
mkdirSync(join(staticDir, "assets"), { recursive: true });
writeFileSync(join(staticDir, "index.html"), "<!doctype html><title>app</title>");
writeFileSync(join(staticDir, "assets", "app-1234.js"), "console.log(1)");
writeFileSync(join(dir, "secret.txt"), "do not serve");

const BUNDLER = "0x9C25252D074FFf6d67Fe44D7AAfe11Bd67CcCda0";
let upstreamCalls = 0;
const chain = {
  async request({ method }) { upstreamCalls += 1; return method === "eth_chainId" ? "0x38" : "0x1"; },
  async getBlockNumber() { upstreamCalls += 1; return 7n; },
  async getBalance() { upstreamCalls += 1; return 5n; },
};
const bundler = { handle: async (m) => (m === "eth_chainId" ? "0x38" : null), inflightCount: () => 0 };
const store = { agents: () => [], recentUserOps: () => [] };
const config = {
  staticDir, network: "test", chainId: 56, trustProxy: null,
  limits: { rpc: 5, send: 1, estimate: 1, health: 3 },
};

let server;
let base;
before(async () => {
  server = createServer(createApp({ config, chain, bundler, store, bundlerAddress: BUNDLER, log: { info() {}, error() {} } }));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  server.close();
  rmSync(dir, { recursive: true, force: true });
});

const rpc = (path, body, headers = {}) =>
  fetch(base + path, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });

/** Raw request, so the path reaches the server without fetch normalising it. */
function rawGet(path) {
  return new Promise((resolve, reject) => {
    const s = connect(server.address().port, "127.0.0.1", () => s.write(`GET ${path} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`));
    let out = "";
    s.on("data", (d) => { out += d; });
    s.on("end", () => resolve(out));
    s.on("error", reject);
  });
}

test("A6: the app is served with CSP and anti-framing headers", async () => {
  const res = await fetch(`${base}/`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-security-policy"), CONTENT_SECURITY_POLICY);
  assert.match(CONTENT_SECURITY_POLICY, /frame-ancestors 'none'/);
  assert.match(CONTENT_SECURITY_POLICY, /script-src 'self'(;|$)/);
  assert.equal(res.headers.get("x-frame-options"), "DENY");
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
});

test("hashed assets are immutable, the page is not", async () => {
  assert.match((await fetch(`${base}/assets/app-1234.js`)).headers.get("cache-control"), /immutable/);
  assert.equal((await fetch(`${base}/`)).headers.get("cache-control"), "no-cache");
});

test("static paths cannot escape the web root", async () => {
  for (const p of ["/../secret.txt", "/%2e%2e/secret.txt", "/..%2fsecret.txt", "/assets/../../secret.txt"]) {
    const raw = await rawGet(p);
    assert.doesNotMatch(raw, /do not serve/, p);
  }
});

test("A9: a malformed escape is a 400, and HEAD has no body", async () => {
  assert.equal((await fetch(`${base}/%E0%A4%A`)).status, 400);
  const head = await fetch(`${base}/`, { method: "HEAD" });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), "");
});

test("read proxy allows only read methods", async () => {
  const ok = await (await rpc("/rpc", { jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] })).json();
  assert.equal(ok.result, "0x38");
  const no = await (await rpc("/rpc", { jsonrpc: "2.0", id: 2, method: "eth_sendRawTransaction", params: ["0x00"] })).json();
  assert.equal(no.error.code, -32601);
  const bad = await (await rpc("/rpc", { jsonrpc: "2.0", id: 3, method: "eth_call", params: "x" })).json();
  assert.equal(bad.error.code, -32602);
});

test("batches: empty and oversize are rejected", async () => {
  assert.equal((await rpc("/rpc", [])).status, 400);
  assert.equal((await rpc("/rpc", Array.from({ length: 21 }, (_, i) => ({ jsonrpc: "2.0", id: i, method: "eth_chainId" })))).status, 400);
});

test("A7: /healthz is cached and rate limited", async () => {
  const before = upstreamCalls;
  const first = await fetch(`${base}/healthz`);
  assert.equal(first.status, 200);
  assert.deepEqual(await first.json(), { ok: true, block: 7, bundlerBalanceWei: "5", inflight: 0 });
  await fetch(`${base}/healthz`);
  assert.equal(upstreamCalls - before, 2, "second hit within 5 s is served from cache");
  await fetch(`${base}/healthz`);
  assert.equal((await fetch(`${base}/healthz`)).status, 429);
});

test("A5: spoofed forwarding headers don't reset the rate limit when no proxy is trusted", async () => {
  let limited = false;
  for (let i = 0; i < 8; i++) {
    const body = await (await rpc("/bundler", { jsonrpc: "2.0", id: i, method: "eth_chainId" }, { "x-forwarded-for": `10.0.0.${i}`, "cf-connecting-ip": `10.1.0.${i}` })).json();
    if (body.error?.code === -32005) limited = true;
  }
  assert.ok(limited);
});

test("A5: clientIp honours only the configured proxy header", () => {
  const req = { headers: { "cf-connecting-ip": "1.1.1.1", "x-forwarded-for": "2.2.2.2, 3.3.3.3" }, socket: { remoteAddress: "9.9.9.9" } };
  assert.equal(clientIp(req, null), "9.9.9.9");
  assert.equal(clientIp(req, "cloudflare"), "1.1.1.1");
  assert.equal(clientIp(req, "xff"), "2.2.2.2");
  assert.equal(clientIp({ headers: {}, socket: { remoteAddress: "9.9.9.9" } }, "cloudflare"), "9.9.9.9");
});

test("rate limiter table is bounded", () => {
  let now = 0;
  const limiter = createRateLimiter({ now: () => now, maxKeys: 3 });
  assert.ok(limiter.allow("a", "rpc", 10));
  assert.ok(limiter.allow("b", "rpc", 10));
  assert.ok(limiter.allow("c", "rpc", 10));
  assert.equal(limiter.allow("d", "rpc", 10), false, "full table refuses new keys");
  now = 61_000;
  assert.ok(limiter.allow("d", "rpc", 10), "stale windows are swept to make room");
  assert.equal(limiter.size, 1);
});

test("A8: internal errors are not echoed to clients", () => {
  assert.equal(rpcError(1, new Error("connect ECONNREFUSED https://user:key@rpc.example")).error.message, "Internal error");
  assert.equal(rpcError(1, Object.assign(new Error("long"), { shortMessage: "HTTP request failed." })).error.message, "HTTP request failed.");
  assert.equal(rpcError(1, new RpcError(-32602, "Invalid nonce.")).error.message, "Invalid nonce.");
});

test("unknown methods get 405", async () => {
  assert.equal((await fetch(`${base}/`, { method: "DELETE" })).status, 405);
});

test("warns once when proxy headers arrive without TRUST_PROXY", async () => {
  const errors = [];
  const handle = createApp({ config, chain, bundler, store, bundlerAddress: BUNDLER, log: { info() {}, error: (m) => errors.push(m) } });
  const s = createServer(handle);
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${s.address().port}/rpc`;
  for (let i = 0; i < 2; i++) {
    await fetch(url, { method: "POST", headers: { "cf-connecting-ip": "1.2.3.4" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId" }) });
  }
  s.close();
  assert.equal(errors.filter((m) => m.includes("TRUST_PROXY")).length, 1);
});

test("/metrics: Prometheus text with RPC results, submissions, rejections and cached chain gauges", async () => {
  let reads = 0;
  const chain2 = {
    async request() { return "0x1"; },
    async getBlockNumber() { reads += 1; return 123n; },
    async getBalance() { reads += 1; return 25n * 10n ** 15n; },
  };
  const bundler2 = {
    inflightCount: () => 2,
    handle: async (m) => {
      if (m === "eth_sendUserOperation") return "0x" + "ab".repeat(32);
      if (m === "eth_estimateUserOperationGas") throw new RpcError(-32521, "The agent's call would revert: nope");
      return null;
    },
  };
  const store2 = { agents: () => [], recentUserOps: () => [], counts: () => ({ agents: 4, userOps: 9, mined: 6, failed: 1, pending: 2 }) };
  const srv = createServer(createApp({ config: { ...config, limits: { ...config.limits, send: 10, estimate: 10, health: 2 } }, chain: chain2, bundler: bundler2, store: store2, bundlerAddress: BUNDLER, log: { info() {}, error() {} } }));
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${srv.address().port}`;
  try {
    const call = (method) => fetch(`${url}/bundler`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: [] }) });
    await call("eth_sendUserOperation");
    await call("eth_estimateUserOperationGas");
    await call("made_up_method");
    const res = await fetch(`${url}/metrics`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "text/plain; version=0.0.4; charset=utf-8");
    const text = await res.text();
    for (const line of [
      'wallets_jsonrpc_requests_total{endpoint="bundler",method="eth_sendUserOperation",result="ok"} 1',
      'wallets_jsonrpc_requests_total{endpoint="bundler",method="eth_estimateUserOperationGas",result="-32521"} 1',
      'wallets_jsonrpc_requests_total{endpoint="bundler",method="other",result="ok"} 1',
      "wallets_userops_submitted_total 1",
      'wallets_userops_rejected_total{code="-32521",method="eth_estimateUserOperationGas"} 1',
      "wallets_bundler_balance_bnb 0.025",
      "wallets_chain_block 123",
      "wallets_chain_up 1",
      "wallets_inflight_userops 2",
      "wallets_agents 4",
      'wallets_userops{state="mined"} 6',
      'wallets_userops{state="pending"} 2',
    ]) assert.ok(text.split("\n").includes(line), `missing: ${line}\n${text}`);
    await fetch(`${url}/metrics`);
    assert.equal(reads, 2, "the chain read is cached between scrapes");
    assert.equal((await fetch(`${url}/metrics`)).status, 429, "shares the health rate limit");
    assert.equal((await fetch(`${url}/healthz`)).status, 429);
  } finally {
    srv.close();
  }
});
