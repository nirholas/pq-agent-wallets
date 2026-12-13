import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { getAddress } from "viem";

const root = fileURLToPath(new URL("..", import.meta.url));

function required(name) {
  const v = process.env[name];
  if (!v) throw new Error(`Set ${name}.`);
  return v;
}

export function loadConfig() {
  const network = process.env.NETWORK ?? "bsc-mainnet";
  const deployment = JSON.parse(readFileSync(new URL(`../deployments/${network}.json`, import.meta.url), "utf8"));
  const rpcUrls = (process.env.BSC_RPC_URLS ?? deployment.rpcUrls.join(",")).split(",").map((s) => s.trim()).filter(Boolean);
  return {
    root,
    network,
    port: Number(process.env.PORT ?? 8787),
    host: process.env.HOST ?? "0.0.0.0",
    dataDir: process.env.DATA_DIR ?? `${root}data`,
    staticDir: process.env.STATIC_DIR ?? `${root}web/dist`,
    rpcUrls,
    bundlerKey: required("BUNDLER_PRIVATE_KEY"),
    chainId: deployment.chainId,
    chainName: deployment.chainName,
    explorer: deployment.explorer,
    entryPoint: getAddress(deployment.entryPoint),
    factory: getAddress(deployment.factory),
    verifier: getAddress(deployment.verifier),
    f1600Helper: getAddress(deployment.f1600Helper),
    deployBlock: deployment.deployBlock,
    // Requests per minute, per client IP.
    limits: { rpc: Number(process.env.RPC_RATE ?? 600), send: Number(process.env.SEND_RATE ?? 12), estimate: Number(process.env.ESTIMATE_RATE ?? 30) },
  };
}
