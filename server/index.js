// Entry point: wires config, chain clients, the store and the bundler into the HTTP app
// (server/app.js) and drains in-flight work on SIGTERM / SIGINT.

import { createServer } from "node:http";
import { createPublicClient, defineChain, fallback, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { loadConfig } from "./config.js";
import { openStore } from "./store.js";
import { createBundler } from "./bundler.js";
import { createApp } from "./app.js";

// docker stop sends SIGTERM and kills after 10 s unless --stop-timeout is raised.
const SHUTDOWN_GRACE_MS = 9_000;
const RECEIPT_WAIT_MS = 5_000;

const log = {
  info: (m) => console.log(new Date().toISOString(), m),
  error: (m) => console.error(new Date().toISOString(), m),
};

let config;
try {
  config = loadConfig();
} catch (e) {
  log.error(`config: ${e.message}`);
  process.exit(1);
}

const chainDef = defineChain({
  id: config.chainId,
  name: config.chainName,
  nativeCurrency: { name: "BNB", symbol: "BNB", decimals: 18 },
  rpcUrls: { default: { http: config.rpcUrls } },
});
const transport = fallback(config.rpcUrls.map((url) => http(url, { timeout: 20_000, retryCount: 1 })));
const chain = createPublicClient({ chain: chainDef, transport, pollingInterval: 750 });
const account = privateKeyToAccount(config.bundlerKey);
// Signs locally; the bundler sends the raw bytes itself (see broadcast() in bundler.js).
const executor = { address: account.address, signTransaction: (tx) => account.signTransaction({ ...tx, chainId: config.chainId }) };
const store = openStore(config.dataDir);
for (const [name, c] of Object.entries(store.compacted)) log.info(`compacted ${name} log: ${c.before} lines -> ${c.after}`);
const bundler = createBundler({ chain, executor, config, store, log });
const resumed = bundler.resume();
if (resumed) log.info(`tracking receipts for ${resumed} UserOperation(s) submitted before the restart`);
const handle = createApp({ config, chain, bundler, store, bundlerAddress: account.address, log });

const server = createServer(handle);
server.requestTimeout = 60_000;
server.headersTimeout = 20_000;
server.listen(config.port, config.host, () => {
  log.info(`pq-agent-wallets on ${config.host}:${config.port} network=${config.network} bundler=${account.address} trustProxy=${config.trustProxy ?? "off"}`);
});

let stopping = false;
async function shutdown(signal) {
  if (stopping) return;
  stopping = true;
  log.info(`${signal}: no new connections; finishing submitted UserOperations`);
  server.close();
  server.closeIdleConnections?.();
  const timer = setTimeout(() => {
    log.error("shutdown grace period over; exiting with work still in flight");
    process.exit(1);
  }, SHUTDOWN_GRACE_MS);
  timer.unref();
  await bundler.drain(RECEIPT_WAIT_MS);
  log.info("drained; bye");
  process.exit(0);
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
