// HTTP entry point: static web app, read-only chain RPC proxy, the bundler,
// and a small JSON API over the agents this deployment has bundled.

import { createServer } from "node:http";
import { createReadStream, existsSync, statSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { createPublicClient, createWalletClient, defineChain, fallback, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { loadConfig } from "./config.js";
import { openStore } from "./store.js";
import { createBundler, RpcError } from "./bundler.js";

const config = loadConfig();
const chainDef = defineChain({
  id: config.chainId,
  name: config.chainName,
  nativeCurrency: { name: "BNB", symbol: "BNB", decimals: 18 },
  rpcUrls: { default: { http: config.rpcUrls } },
});
const transport = fallback(config.rpcUrls.map((url) => http(url, { timeout: 20_000, retryCount: 1 })));
const chain = createPublicClient({ chain: chainDef, transport, pollingInterval: 750 });
const account = privateKeyToAccount(config.bundlerKey);
const executor = createWalletClient({ chain: chainDef, transport, account });
executor.address = account.address;
const store = openStore(config.dataDir);
const log = {
  info: (m) => console.log(new Date().toISOString(), m),
  error: (m) => console.error(new Date().toISOString(), m),
};
const bundler = createBundler({ chain, executor, config, store, log });

const READ_METHODS = new Set([
  "eth_chainId", "net_version", "eth_blockNumber", "eth_call", "eth_getBalance", "eth_getCode",
  "eth_getTransactionCount", "eth_getTransactionReceipt", "eth_getTransactionByHash", "eth_gasPrice",
  "eth_estimateGas", "eth_getBlockByNumber", "eth_feeHistory", "eth_maxPriorityFeePerGas", "eth_getStorageAt",
]);

const MIME = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml", ".png": "image/png", ".json": "application/json", ".woff2": "font/woff2",
  ".glb": "model/gltf-binary", ".ico": "image/x-icon", ".txt": "text/plain; charset=utf-8",
};

// Fixed-window rate limiter per client IP and bucket.
const windows = new Map();
function allow(ip, bucket, perMinute) {
  const key = `${bucket}:${ip}`;
  const now = Date.now();
  const w = windows.get(key);
  if (!w || now - w.start > 60_000) {
    windows.set(key, { start: now, count: 1 });
    return true;
  }
  w.count += 1;
  return w.count <= perMinute;
}
setInterval(() => {
  const now = Date.now();
  for (const [k, w] of windows) if (now - w.start > 120_000) windows.delete(k);
}, 60_000).unref();

const clientIp = (req) =>
  req.headers["cf-connecting-ip"] ?? req.headers["x-forwarded-for"]?.split(",")[0]?.trim() ?? req.socket.remoteAddress;

function send(res, status, body, headers = {}) {
  const data = typeof body === "string" ? body : JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", ...headers });
  res.end(data);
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

const rpcError = (id, err) => ({
  jsonrpc: "2.0", id: id ?? null,
  error: { code: err.code ?? -32603, message: err.shortMessage ?? err.message ?? "Internal error", ...(err.data ? { data: err.data } : {}) },
});

async function handleJsonRpc(req, res, handler, limitFor) {
  const ip = clientIp(req);
  let body;
  try {
    body = await readBody(req);
  } catch (e) {
    return send(res, 400, rpcError(null, e instanceof RpcError ? e : new RpcError(-32700, "Parse error.")));
  }
  const one = async (msg) => {
    if (!msg || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") return rpcError(msg?.id, new RpcError(-32600, "Invalid request."));
    const [bucket, perMinute] = limitFor(msg.method);
    if (!allow(ip, bucket, perMinute)) return rpcError(msg.id, new RpcError(-32005, "Rate limit reached. Wait a minute."));
    try {
      return { jsonrpc: "2.0", id: msg.id, result: await handler(msg.method, msg.params ?? []) };
    } catch (e) {
      if (!(e instanceof RpcError)) log.error(`${msg.method}: ${e.message}`);
      return rpcError(msg.id, e);
    }
  };
  if (Array.isArray(body)) {
    if (body.length > 20) return send(res, 400, rpcError(null, new RpcError(-32600, "Batch too large.")));
    return send(res, 200, await Promise.all(body.map(one)));
  }
  return send(res, 200, await one(body));
}

async function proxyRead(method, params) {
  if (!READ_METHODS.has(method)) throw new RpcError(-32601, `${method} is not available on this read-only endpoint.`);
  return chain.request({ method, params });
}

function serveStatic(req, res) {
  const url = new URL(req.url, "http://x");
  let path = normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.[/\\])+/, "");
  let file = join(config.staticDir, path);
  if (!file.startsWith(config.staticDir)) return send(res, 403, { error: "forbidden" });
  if (!existsSync(file) || statSync(file).isDirectory()) file = join(config.staticDir, "index.html");
  if (!existsSync(file)) return send(res, 404, { error: "Web app not built. Run npm run build." });
  const ext = extname(file);
  const immutable = file.includes(`${join(config.staticDir, "assets")}`);
  res.writeHead(200, {
    "content-type": MIME[ext] ?? "application/octet-stream",
    "cache-control": immutable ? "public, max-age=31536000, immutable" : "no-cache",
    "x-content-type-options": "nosniff",
    "referrer-policy": "strict-origin-when-cross-origin",
  });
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
  bundler: account.address,
});

const server = createServer(async (req, res) => {
  const { pathname } = new URL(req.url, "http://x");
  try {
    if (req.method === "POST" && pathname === "/rpc") {
      return await handleJsonRpc(req, res, proxyRead, () => ["rpc", config.limits.rpc]);
    }
    if (req.method === "POST" && pathname === "/bundler") {
      return await handleJsonRpc(req, res, bundler.handle, (m) =>
        m === "eth_sendUserOperation" ? ["send", config.limits.send]
          : m === "eth_estimateUserOperationGas" ? ["estimate", config.limits.estimate]
            : ["rpc", config.limits.rpc]);
    }
    if (req.method === "GET" && pathname === "/api/config") return send(res, 200, publicConfig());
    if (req.method === "GET" && pathname === "/api/agents") {
      return send(res, 200, { agents: store.agents().slice(0, 500) });
    }
    if (req.method === "GET" && pathname === "/api/activity") {
      return send(res, 200, { userOps: store.recentUserOps(60) });
    }
    if (req.method === "GET" && pathname === "/healthz") {
      const [block, balance] = await Promise.all([chain.getBlockNumber(), chain.getBalance({ address: account.address })]);
      return send(res, 200, { ok: true, block: Number(block), bundlerBalanceWei: balance.toString(), inflight: bundler.inflightCount() });
    }
    if (req.method === "GET" || req.method === "HEAD") return serveStatic(req, res);
    send(res, 405, { error: "method not allowed" });
  } catch (e) {
    log.error(`${req.method} ${pathname}: ${e.message}`);
    if (!res.headersSent) send(res, 500, { error: "internal error" });
  }
});

server.listen(config.port, config.host, () => {
  log.info(`pq-agent-wallets on ${config.host}:${config.port} network=${config.network} bundler=${account.address}`);
});
