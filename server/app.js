// HTTP layer: static web app, read-only chain RPC proxy, the bundler, and a small JSON API
// over the agents this deployment has bundled. Built from injected parts so tests can drive
// it without a chain (test/app.test.mjs).

import { createReadStream, existsSync, statSync } from "node:fs";
import { extname, join, normalize, sep } from "node:path";
import { RpcError } from "./bundler.js";
import { Metrics } from "./metrics.js";

export const READ_METHODS = new Set([
  "eth_chainId", "net_version", "eth_blockNumber", "eth_call", "eth_getBalance", "eth_getCode",
  "eth_getTransactionCount", "eth_getTransactionReceipt", "eth_getTransactionByHash", "eth_gasPrice",
  "eth_estimateGas", "eth_getBlockByNumber", "eth_feeHistory", "eth_maxPriorityFeePerGas", "eth_getStorageAt",
]);

const MIME = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml", ".png": "image/png", ".json": "application/json", ".woff2": "font/woff2",
  ".glb": "model/gltf-binary", ".ico": "image/x-icon", ".txt": "text/plain; charset=utf-8",
};

// Agent secret seeds live in this origin's localStorage, so the app gets a strict policy:
// only its own scripts, no framing. 'unsafe-inline' is for style attributes the client sets.
export const CONTENT_SECURITY_POLICY = [
  "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'", "img-src 'self' data:",
  "connect-src 'self'", "frame-ancestors 'none'", "object-src 'none'", "base-uri 'none'", "form-action 'none'",
].join("; ");

const SECURITY_HEADERS = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  "x-frame-options": "DENY",
  "content-security-policy": CONTENT_SECURITY_POLICY,
  "cross-origin-opener-policy": "same-origin",
  "permissions-policy": "camera=(), microphone=(), geolocation=()",
};

const MAX_RATE_KEYS = 100_000;
const HEALTH_CACHE_MS = 5_000;

/**
 * Fixed-window rate limiter per key. Bounded: when the table is full, stale windows are
 * swept, and if it is still full new keys are refused rather than letting memory grow.
 */
export function createRateLimiter({ now = Date.now, maxKeys = MAX_RATE_KEYS } = {}) {
  const windows = new Map();
  const sweep = () => {
    const t = now();
    for (const [k, w] of windows) if (t - w.start > 60_000) windows.delete(k);
  };
  return {
    allow(ip, bucket, perMinute) {
      const key = `${bucket}:${ip}`;
      const t = now();
      const w = windows.get(key);
      if (!w || t - w.start > 60_000) {
        if (!w && windows.size >= maxKeys) {
          sweep();
          if (windows.size >= maxKeys) return false;
        }
        windows.set(key, { start: t, count: 1 });
        return true;
      }
      w.count += 1;
      return w.count <= perMinute;
    },
    sweep,
    get size() {
      return windows.size;
    },
  };
}

/**
 * The client address used for rate limits. Forwarding headers are honoured only when the
 * operator says a proxy sets them (TRUST_PROXY); otherwise anyone could pick their own IP.
 */
export function clientIp(req, trustProxy) {
  if (trustProxy === "cloudflare") {
    const ip = req.headers["cf-connecting-ip"];
    if (typeof ip === "string" && ip) return ip.trim();
  } else if (trustProxy === "xff") {
    const ip = req.headers["x-forwarded-for"];
    if (typeof ip === "string" && ip) return ip.split(",")[0].trim();
  }
  return req.socket?.remoteAddress ?? "unknown";
}

export function rpcError(id, err) {
  // Only RpcErrors carry messages written for clients. viem errors have a safe shortMessage;
  // anything else is an internal failure and is not echoed.
  const message = err instanceof RpcError ? err.message : err?.shortMessage ?? "Internal error";
  return {
    jsonrpc: "2.0", id: id ?? null,
    error: { code: Number.isInteger(err?.code) ? err.code : -32603, message, ...(err?.data !== undefined ? { data: err.data } : {}) },
  };
}

async function readBody(req, limit = 256 * 1024) {
  const chunks = [];
  let total = 0;
  for await (const c of req) {
    total += c.length;
    if (total > limit) throw new RpcError(-32600, "Request too large.");
    chunks.push(c);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function send(res, status, body, headers = {}) {
  const data = typeof body === "string" ? body : JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff", ...headers });
  res.end(data);
}

const BUNDLER_METHODS = new Set(["eth_sendUserOperation", "eth_estimateUserOperationGas", "eth_getUserOperationByHash", "eth_getUserOperationReceipt", "eth_supportedEntryPoints", "eth_chainId"]);

export function createApp({ config, chain, bundler, store, bundlerAddress, log = console, limiter = createRateLimiter(), metrics = new Metrics() }) {
  const staticRoot = normalize(config.staticDir).replace(/[/\\]+$/, "");
  const assetsRoot = join(staticRoot, "assets") + sep;
  let health = null; // { at, body } cached so /healthz can't be used to burn RPC quota
  let warnedProxy = false;

  // GET /metrics. Counters are per process; gauges come from the store and the cached chain
  // read that /healthz uses, so scraping costs at most one RPC round every HEALTH_CACHE_MS.
  // Method labels are limited to known methods so arbitrary input can't grow the label set.
  const m = {
    jsonrpc: metrics.counter("wallets_jsonrpc_requests_total", "JSON-RPC calls by endpoint, method and result (ok or the JSON-RPC error code)"),
    submitted: metrics.counter("wallets_userops_submitted_total", "UserOperations accepted by eth_sendUserOperation"),
    rejected: metrics.counter("wallets_userops_rejected_total", "eth_sendUserOperation / eth_estimateUserOperationGas errors by method and JSON-RPC code (-32521 = the call would revert)"),
    limited: metrics.counter("wallets_rate_limited_total", "Requests refused by the rate limiter, by bucket"),
  };
  metrics.gauge("wallets_bundler_balance_bnb", "Bundler account balance (from the cached health read)", () => (health?.body.ok ? Number(health.body.bundlerBalanceWei) / 1e18 : undefined));
  metrics.gauge("wallets_chain_block", "Latest block seen by the health read", () => (health?.body.ok ? health.body.block : undefined));
  metrics.gauge("wallets_chain_up", "1 if the last health read reached the chain", () => (health ? (health.body.ok ? 1 : 0) : undefined));
  metrics.gauge("wallets_inflight_userops", "UserOperations submitted and waiting for a receipt", () => bundler.inflightCount());
  metrics.gauge("wallets_agents", "Agent wallets the bundler has seen", () => store.counts().agents);
  metrics.gauge("wallets_userops", "UserOperations in the store by state", () => {
    const c = store.counts();
    return ["mined", "failed", "pending"].map((state) => ({ labels: { state }, value: c[state] }));
  });
  const ipOf = (req) => {
    if (!config.trustProxy && !warnedProxy && (req.headers["cf-connecting-ip"] || req.headers["x-forwarded-for"])) {
      warnedProxy = true;
      log.error("requests carry proxy IP headers but TRUST_PROXY is unset: every client shares one rate-limit bucket. Set TRUST_PROXY=cloudflare (or xff) if your proxy sets them.");
    }
    return clientIp(req, config.trustProxy);
  };

  async function handleJsonRpc(req, res, endpoint, handler, limitFor) {
    const ip = ipOf(req);
    let body;
    try {
      body = await readBody(req);
    } catch (e) {
      return send(res, 400, rpcError(null, e instanceof RpcError ? e : new RpcError(-32700, "Parse error.")));
    }
    const one = async (msg) => {
      if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
        return rpcError(msg?.id, new RpcError(-32600, "Invalid request."));
      }
      const [bucket, perMinute] = limitFor(msg.method);
      if (!limiter.allow(ip, bucket, perMinute)) {
        m.limited.inc({ bucket });
        return rpcError(msg.id, new RpcError(-32005, "Rate limit reached. Wait a minute."));
      }
      const method = READ_METHODS.has(msg.method) || BUNDLER_METHODS.has(msg.method) ? msg.method : "other";
      try {
        const result = await handler(msg.method, msg.params ?? []);
        m.jsonrpc.inc({ endpoint, method, result: "ok" });
        if (msg.method === "eth_sendUserOperation") m.submitted.inc();
        return { jsonrpc: "2.0", id: msg.id, result };
      } catch (e) {
        if (!(e instanceof RpcError)) log.error(`${msg.method}: ${e.shortMessage ?? e.message}`);
        const reply = rpcError(msg.id, e);
        m.jsonrpc.inc({ endpoint, method, result: String(reply.error.code) });
        if (msg.method === "eth_sendUserOperation" || msg.method === "eth_estimateUserOperationGas") {
          m.rejected.inc({ method: msg.method, code: String(reply.error.code) });
        }
        return reply;
      }
    };
    if (Array.isArray(body)) {
      if (body.length === 0) return send(res, 400, rpcError(null, new RpcError(-32600, "Empty batch.")));
      if (body.length > 20) return send(res, 400, rpcError(null, new RpcError(-32600, "Batch too large.")));
      return send(res, 200, await Promise.all(body.map(one)));
    }
    return send(res, 200, await one(body));
  }

  async function proxyRead(method, params) {
    if (!READ_METHODS.has(method)) throw new RpcError(-32601, `${method} is not available on this read-only endpoint.`);
    if (!Array.isArray(params)) throw new RpcError(-32602, "params must be an array.");
    return chain.request({ method, params });
  }

  function serveStatic(req, res, pathname) {
    let decoded;
    try {
      decoded = decodeURIComponent(pathname);
    } catch {
      return send(res, 400, { error: "bad path" });
    }
    if (decoded.includes("\0")) return send(res, 400, { error: "bad path" });
    // normalize() of an absolute path cannot climb above "/", so the join stays inside the root.
    let file = join(staticRoot, normalize(`/${decoded}`));
    if (file !== staticRoot && !file.startsWith(staticRoot + sep)) return send(res, 403, { error: "forbidden" });
    if (!existsSync(file) || statSync(file).isDirectory()) file = join(staticRoot, "index.html");
    if (!existsSync(file)) return send(res, 404, { error: "Web app not built. Run npm run build." });
    const immutable = file.startsWith(assetsRoot);
    res.writeHead(200, {
      "content-type": MIME[extname(file)] ?? "application/octet-stream",
      "cache-control": immutable ? "public, max-age=31536000, immutable" : "no-cache",
      ...SECURITY_HEADERS,
    });
    if (req.method === "HEAD") return res.end();
    createReadStream(file).pipe(res);
  }

  const publicConfig = () => ({
    network: config.network,
    chainId: config.chainId,
    chainName: config.chainName,
    explorer: config.explorer,
    entryPoint: config.entryPoint,
    factory: config.factory,
    verifier: config.verifier,
    f1600Helper: config.f1600Helper,
    deployBlock: config.deployBlock,
    bundler: bundlerAddress,
  });

  async function refreshHealth() {
    if (!health || Date.now() - health.at > HEALTH_CACHE_MS) {
      try {
        const [block, balance] = await Promise.all([chain.getBlockNumber(), chain.getBalance({ address: bundlerAddress })]);
        health = { at: Date.now(), status: 200, body: { ok: true, block: Number(block), bundlerBalanceWei: balance.toString(), inflight: bundler.inflightCount() } };
      } catch (e) {
        log.error(`healthz: ${e.shortMessage ?? e.message}`);
        health = { at: Date.now(), status: 503, body: { ok: false, error: "chain unreachable" } };
      }
    }
  }

  async function healthz(req, res) {
    if (!limiter.allow(ipOf(req), "health", config.limits.health)) {
      m.limited.inc({ bucket: "health" });
      return send(res, 429, { ok: false, error: "rate limited" });
    }
    await refreshHealth();
    return send(res, health.status, health.body);
  }

  async function metricsPage(req, res) {
    if (!limiter.allow(ipOf(req), "health", config.limits.health)) {
      m.limited.inc({ bucket: "health" });
      return send(res, 429, { ok: false, error: "rate limited" });
    }
    await refreshHealth();
    return send(res, 200, metrics.render(), { "content-type": "text/plain; version=0.0.4; charset=utf-8" });
  }

  return async function handle(req, res) {
    let pathname;
    try {
      pathname = new URL(req.url, "http://x").pathname;
    } catch {
      return send(res, 400, { error: "bad request" });
    }
    try {
      if (req.method === "POST" && pathname === "/rpc") {
        return await handleJsonRpc(req, res, "rpc", proxyRead, () => ["rpc", config.limits.rpc]);
      }
      if (req.method === "POST" && pathname === "/bundler") {
        return await handleJsonRpc(req, res, "bundler", bundler.handle, (m) =>
          m === "eth_sendUserOperation" ? ["send", config.limits.send]
            : m === "eth_estimateUserOperationGas" ? ["estimate", config.limits.estimate]
              : ["rpc", config.limits.rpc]);
      }
      if (req.method === "GET" && pathname === "/api/config") return send(res, 200, publicConfig());
      if (req.method === "GET" && pathname === "/api/agents") return send(res, 200, { agents: store.agents().slice(0, 500) });
      if (req.method === "GET" && pathname === "/api/activity") return send(res, 200, { userOps: store.recentUserOps(60) });
      if (req.method === "GET" && pathname === "/healthz") return await healthz(req, res);
      if (req.method === "GET" && pathname === "/metrics") return await metricsPage(req, res);
      if (req.method === "GET" || req.method === "HEAD") return serveStatic(req, res, pathname);
      send(res, 405, { error: "method not allowed" }, { allow: "GET, HEAD, POST" });
    } catch (e) {
      log.error(`${req.method} ${pathname}: ${e.shortMessage ?? e.message}`);
      if (!res.headersSent) send(res, 500, { error: "internal error" });
      else res.destroy();
    }
  };
}
