import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { getAddress } from "viem";

const root = fileURLToPath(new URL("..", import.meta.url));
const TRUST_PROXY_VALUES = new Set(["cloudflare", "xff"]);

function required(env, name) {
  const v = env[name];
  if (!v) throw new Error(`Set ${name}.`);
  return v;
}

function positiveInt(env, name, fallback) {
  const raw = env[name];
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`${name} must be a positive integer, got "${raw}".`);
  return n;
}

/** Reads and checks the whole configuration up front, so a bad value fails at start, not mid-request. */
export function loadConfig(env = process.env) {
  const network = env.NETWORK ?? "bsc-mainnet";
  if (!/^[a-z0-9-]+$/.test(network)) throw new Error(`NETWORK "${network}" is not a deployment name.`);
  const file = new URL(`../deployments/${network}.json`, import.meta.url);
  if (!existsSync(file)) {
    throw new Error(
      `deployments/${network}.json is missing. It is written by scripts/deploy.mjs; ` +
        "see README \"Run it on a BSC mainnet fork\" or set NETWORK to a deployment you have.",
    );
  }
  const deployment = JSON.parse(readFileSync(file, "utf8"));
  const rpcUrls = (env.BSC_RPC_URLS ?? deployment.rpcUrls?.join(",") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  if (rpcUrls.length === 0) throw new Error("No RPC URLs: set BSC_RPC_URLS or rpcUrls in the deployment file.");
  for (const url of rpcUrls) {
    if (!/^https?:\/\//.test(url)) throw new Error(`RPC URL must be http(s): ${url}`);
  }
  const bundlerKey = required(env, "BUNDLER_PRIVATE_KEY");
  if (!/^0x[0-9a-fA-F]{64}$/.test(bundlerKey)) throw new Error("BUNDLER_PRIVATE_KEY must be 0x followed by 64 hex characters.");
  const trustProxy = env.TRUST_PROXY || null;
  if (trustProxy && !TRUST_PROXY_VALUES.has(trustProxy)) {
    throw new Error(`TRUST_PROXY must be "cloudflare" or "xff" (or unset), got "${trustProxy}".`);
  }
  if (!Number.isInteger(deployment.chainId)) throw new Error(`deployments/${network}.json has no chainId.`);

  return {
    root,
    network,
    port: positiveInt(env, "PORT", 8787),
    host: env.HOST ?? "0.0.0.0",
    dataDir: env.DATA_DIR ?? `${root}data`,
    staticDir: env.STATIC_DIR ?? `${root}web/dist`,
    rpcUrls,
    bundlerKey,
    // Which proxy header carries the real client IP. Unset: use the socket address.
    trustProxy,
    chainId: deployment.chainId,
    chainName: deployment.chainName,
    explorer: deployment.explorer,
    entryPoint: getAddress(deployment.entryPoint),
    factory: getAddress(deployment.factory),
    verifier: getAddress(deployment.verifier),
    f1600Helper: getAddress(deployment.f1600Helper),
    deployBlock: deployment.deployBlock,
    // Requests per minute, per client IP.
    limits: {
      rpc: positiveInt(env, "RPC_RATE", 600),
      send: positiveInt(env, "SEND_RATE", 12),
      estimate: positiveInt(env, "ESTIMATE_RATE", 30),
      health: positiveInt(env, "HEALTH_RATE", 30),
    },
  };
}
