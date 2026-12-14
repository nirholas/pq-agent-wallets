// Deploys the Keccak-f[1600] helper, MLDSA44Verifier and PQAgentFactory through
// the deterministic CREATE2 deployer (0x4e59b448...), so every address is a
// pure function of the bytecode and anyone can reproduce it. Idempotent: a
// contract that is already deployed is skipped.
//
//   node scripts/deploy.mjs --network bsc-mainnet --rpc <url> --key-file <file>          # dry run
//   node scripts/deploy.mjs --network bsc-mainnet --rpc <url> --key-file <file> --yes    # broadcast
//
// The key file holds DEPLOYER_PRIVATE_KEY=0x... . Bytecode comes from `forge build`
// in contracts/ (FORGE_OUT overrides the artifact directory).

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import {
  concat, createPublicClient, createWalletClient, encodeAbiParameters, formatEther, getContractAddress, http,
  keccak256, padHex, defineChain,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";

const CREATE2_DEPLOYER = "0x4e59b44847b379578588920cA78FbF26c0B4956C";
const ENTRY_POINT_V08 = "0x4337084D9E255Ff0702461CF8895CE9E3b5Ff108";
const SALT = padHex("0x7071", { size: 32 }); // "pq"

const { values: args } = parseArgs({
  options: {
    network: { type: "string", default: "bsc-mainnet" },
    rpc: { type: "string" },
    "key-file": { type: "string" },
    yes: { type: "boolean", default: false },
    help: { type: "boolean", short: "h", default: false },
    "chain-name": { type: "string", default: "BNB Smart Chain" },
    explorer: { type: "string", default: "https://bscscan.com" },
  },
});
if (args.help) {
  console.log(`Usage: node scripts/deploy.mjs --rpc <url> --key-file <file> [--network bsc-mainnet] [--yes]

Deploys the Keccak-f[1600] helper, MLDSA44Verifier and PQAgentFactory through the
deterministic CREATE2 deployer and writes deployments/<network>.json.

  --rpc <url>          chain RPC to read from and broadcast to
  --key-file <file>    file with DEPLOYER_PRIVATE_KEY=0x... (never pass keys as arguments)
  --network <name>     deployment record name (default bsc-mainnet)
  --chain-name <name>  display name stored in the record (default "BNB Smart Chain")
  --explorer <url>     block explorer stored in the record (default https://bscscan.com)
  --yes                broadcast; without it this is a dry run that prints addresses and cost
  -h, --help           show this help

Exit codes: 0 success or dry run, 1 error.`);
  process.exit(0);
}
if (!args.rpc || !args["key-file"]) throw new Error("Pass --rpc and --key-file.");

const root = new URL("..", import.meta.url);
const forgeOut = process.env.FORGE_OUT ?? new URL("contracts/out/", root).pathname;
const artifact = (file, name) => {
  const p = `${forgeOut}/${file}/${name}.json`;
  if (!existsSync(p)) throw new Error(`Missing ${p}. Run forge build in contracts/.`);
  return JSON.parse(readFileSync(p, "utf8")).bytecode.object;
};
const keyLine = readFileSync(args["key-file"], "utf8").split("\n").find((l) => l.startsWith("DEPLOYER_PRIVATE_KEY="));
if (!keyLine) throw new Error("The key file has no DEPLOYER_PRIVATE_KEY= line.");
const account = privateKeyToAccount(keyLine.slice("DEPLOYER_PRIVATE_KEY=".length).trim());

const client = createPublicClient({ transport: http(args.rpc) });
const chainId = await client.getChainId();
const chain = defineChain({
  id: chainId, name: args["chain-name"], nativeCurrency: { name: "BNB", symbol: "BNB", decimals: 18 },
  rpcUrls: { default: { http: [args.rpc] } },
});
const wallet = createWalletClient({ chain, transport: http(args.rpc), account });

for (const [label, address] of [["CREATE2 deployer", CREATE2_DEPLOYER], ["EntryPoint v0.8", ENTRY_POINT_V08]]) {
  const code = await client.getCode({ address });
  if (!code || code === "0x") throw new Error(`${label} ${address} is not deployed on chain ${chainId}.`);
}

const helperRuntime = `0x${readFileSync(new URL("contracts/helpers/f1600_170.hex", root), "utf8").trim().replace(/^0x/, "")}`;
const helperLen = (helperRuntime.length - 2) / 2;
const helperInit = concat(["0x61", padHex(`0x${helperLen.toString(16)}`, { size: 2 }), "0x80600a3d393df3", helperRuntime]);

const predict = (initCode) =>
  getContractAddress({ opcode: "CREATE2", from: CREATE2_DEPLOYER, salt: SALT, bytecodeHash: keccak256(initCode) });

const helper = predict(helperInit);
const verifierInit = concat([
  artifact("MLDSA44Verifier.sol", "MLDSA44Verifier"),
  encodeAbiParameters([{ type: "address" }], [helper]),
]);
const verifier = predict(verifierInit);
const factoryInit = concat([
  artifact("PQAgentFactory.sol", "PQAgentFactory"),
  encodeAbiParameters([{ type: "address" }, { type: "address" }], [ENTRY_POINT_V08, verifier]),
]);
const factory = predict(factoryInit);

const steps = [
  { name: "Keccak-f[1600] helper", address: helper, initCode: helperInit },
  { name: "MLDSA44Verifier", address: verifier, initCode: verifierInit },
  { name: "PQAgentFactory", address: factory, initCode: factoryInit },
];

const gasPrice = await client.getGasPrice();
const balance = await client.getBalance({ address: account.address });
console.log(`chain ${chainId}  deployer ${account.address}  balance ${formatEther(balance)} BNB  gasPrice ${gasPrice} wei`);
let total = 0n;
for (const s of steps) {
  const code = await client.getCode({ address: s.address });
  s.done = Boolean(code && code !== "0x");
  if (!s.done) {
    // Deploy order matters: estimate later steps only after earlier ones exist.
    s.gas = steps.indexOf(s) === 0 || steps.slice(0, steps.indexOf(s)).every((p) => p.done)
      ? await client.estimateGas({ account: account.address, to: CREATE2_DEPLOYER, data: concat([SALT, s.initCode]) })
      : BigInt(Math.ceil(((s.initCode.length - 2) / 2) * 260 + 1_500_000));
    total += s.gas;
  }
  console.log(`  ${s.name.padEnd(22)} ${s.address}  ${s.done ? "already deployed" : `~${s.gas} gas`}`);
}
const cost = (total * gasPrice * 12n) / 10n;
console.log(`estimated cost (with 20% headroom): ${formatEther(cost)} BNB`);

if (!args.yes) {
  console.log("Dry run. Re-run with --yes to broadcast.");
  process.exit(0);
}
if (balance < cost) throw new Error(`Deployer needs ${formatEther(cost)} BNB, has ${formatEther(balance)}.`);

let deployBlock;
for (const s of steps) {
  if (s.done) continue;
  const gas = (await client.estimateGas({ account: account.address, to: CREATE2_DEPLOYER, data: concat([SALT, s.initCode]) }) * 12n) / 10n;
  const hash = await wallet.sendTransaction({ to: CREATE2_DEPLOYER, data: concat([SALT, s.initCode]), gas, gasPrice, type: "legacy" });
  const receipt = await client.waitForTransactionReceipt({ hash });
  const code = await client.getCode({ address: s.address });
  if (receipt.status !== "success" || !code || code === "0x") throw new Error(`${s.name} deployment failed in ${hash}.`);
  deployBlock ??= Number(receipt.blockNumber);
  console.log(`  deployed ${s.name} at ${s.address} in ${hash} (${receipt.gasUsed} gas)`);
}

const out = new URL(`deployments/${args.network}.json`, root);
const previous = existsSync(out) ? JSON.parse(readFileSync(out, "utf8")) : {};
const deployment = {
  chainId,
  chainName: args["chain-name"],
  explorer: args.explorer,
  rpcUrls: previous.rpcUrls ?? [args.rpc],
  entryPoint: ENTRY_POINT_V08,
  create2Deployer: CREATE2_DEPLOYER,
  salt: SALT,
  f1600Helper: helper,
  verifier,
  factory,
  deployBlock: previous.factory === factory ? previous.deployBlock : (deployBlock ?? previous.deployBlock ?? null),
};
writeFileSync(out, JSON.stringify(deployment, null, 2) + "\n");
console.log(`wrote ${out.pathname}`);
