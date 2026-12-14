// End-to-end run against a live server (bundler + read RPC) using the same
// client code as the web app:
//   1. Agent A is funded at its predicted address by an EOA.
//   2. A's creation UserOperation deploys A and pays agent B's predicted address.
//   3. B's creation UserOperation deploys B (funded only by A) and pays A back.
//   4. Both agents sweep what they hold back to the funder.
//
//   node scripts/e2e.mjs --app http://127.0.0.1:8787 --rpc <chain rpc> --key-file <file with FUNDER_PRIVATE_KEY=>
//        [--fund 0.003] [--yes]
// Without --yes it prints the plan and stops before spending.

import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { createPublicClient, createWalletClient, defineChain, formatEther, http, parseEther } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { entryPoint08Abi } from "viem/account-abstraction";
import { agentKeyFromSeed, newAgentSeed } from "../shared/pq-signer.js";
import { jsonRpc, openAgentWallet, saltFor } from "../shared/agent-wallet.js";

const { values: args } = parseArgs({
  options: {
    app: { type: "string", default: "http://127.0.0.1:8787" },
    rpc: { type: "string" },
    "key-file": { type: "string" },
    fund: { type: "string", default: "0.003" },
    yes: { type: "boolean", default: false },
    help: { type: "boolean", short: "h", default: false },
  },
});
if (args.help) {
  console.log(`Usage: node scripts/e2e.mjs --rpc <url> --key-file <file> [--app <url>] [--fund 0.003] [--yes]

Runs two agents through their whole life against a running server: fund A, A deploys
and pays B's predicted address, B deploys and pays A, both sweep back to the funder.

  --app <url>          the pq-agent-wallets server (default http://127.0.0.1:8787)
  --rpc <url>          chain RPC the funder broadcasts through
  --key-file <file>    file with FUNDER_PRIVATE_KEY=0x...
  --fund <bnb>         BNB sent to agent A (default 0.003)
  --yes                spend; without it the plan is printed and nothing is sent
  -h, --help           show this help

Exit codes: 0 success or dry run, 1 error.`);
  process.exit(0);
}
if (!args.rpc || !args["key-file"]) throw new Error("Pass --rpc and --key-file.");
const keyLine = readFileSync(args["key-file"], "utf8").split("\n").find((l) => l.startsWith("FUNDER_PRIVATE_KEY="));
if (!keyLine) throw new Error("The key file has no FUNDER_PRIVATE_KEY= line.");
const funder = privateKeyToAccount(keyLine.slice("FUNDER_PRIVATE_KEY=".length).trim());

const deployment = await (await fetch(`${args.app}/api/config`)).json();
const chainDef = defineChain({
  id: deployment.chainId, name: deployment.chainName, nativeCurrency: { name: "BNB", symbol: "BNB", decimals: 18 },
  rpcUrls: { default: { http: [args.rpc] } },
});
const client = createPublicClient({ chain: chainDef, transport: http(`${args.app}/rpc`) });
const direct = createWalletClient({ chain: chainDef, transport: http(args.rpc), account: funder });
const directRead = createPublicClient({ chain: chainDef, transport: http(args.rpc) });
const bundler = jsonRpc(`${args.app}/bundler`);
const tx = (h) => `${deployment.explorer}/tx/${h}`;

const seedA = newAgentSeed();
const seedB = newAgentSeed();
const keyA = agentKeyFromSeed(seedA);
const keyB = agentKeyFromSeed(seedB);
const a = await openAgentWallet({ client, bundler, deployment, key: keyA, salt: saltFor("Atlas", seedA), name: "Atlas" });
const b = await openAgentWallet({ client, bundler, deployment, key: keyB, salt: saltFor("Nova", seedB), name: "Nova" });

const fund = parseEther(args.fund);
const toB = parseEther("0.0012");
const backToA = parseEther("0.0001");
console.log(`network ${deployment.network} (chain ${deployment.chainId})  factory ${deployment.factory}`);
console.log(`funder  ${funder.address}  balance ${formatEther(await directRead.getBalance({ address: funder.address }))} BNB`);
console.log(`agent A ${a.address}  (Atlas, ML-DSA-44, blob ${a.pkBlob})`);
console.log(`agent B ${b.address}  (Nova,  ML-DSA-44, blob ${b.pkBlob})`);
console.log(`plan: fund A ${args.fund} BNB -> A deploys + pays B 0.0012 -> B deploys + pays A 0.0001 -> both sweep to funder`);
if (!args.yes) {
  console.log("Dry run. Re-run with --yes to spend.");
  process.exit(0);
}

const step = (label) => (s, info) => {
  if (s === "submit") console.log(`  ${label}: submitted ${info.userOpHash} (${info.bytes}-byte signature field)`);
};

const fundHash = await direct.sendTransaction({ to: a.address, value: fund, type: "legacy" });
await directRead.waitForTransactionReceipt({ hash: fundHash });
console.log(`1. funded A with ${args.fund} BNB  ${tx(fundHash)}`);

const r1 = await a.send([{ to: b.address, value: toB }], { onStep: step("A create") });
console.log(`2. A deployed and paid B  ${tx(r1.receipt.receipt.transactionHash)}  gas ${BigInt(r1.receipt.actualGasUsed)}  cost ${formatEther(BigInt(r1.receipt.actualGasCost))} BNB`);

const r2 = await b.send([{ to: a.address, value: backToA }], { onStep: step("B create") });
console.log(`3. B deployed and paid A  ${tx(r2.receipt.receipt.transactionHash)}  gas ${BigInt(r2.receipt.actualGasUsed)}  cost ${formatEther(BigInt(r2.receipt.actualGasCost))} BNB`);

for (const [label, w] of [["A", a], ["B", b]]) {
  // withdrawAll returns the balance and the EntryPoint deposit (unused prefund) in one op.
  try {
    const r = await w.withdrawAll(funder.address, { onStep: step(`${label} sweep`) });
    console.log(`4. ${label} swept everything to funder  ${tx(r.receipt.receipt.transactionHash)}  gas ${BigInt(r.receipt.actualGasUsed)}`);
  } catch (e) {
    if (e.code !== "NOTHING_TO_WITHDRAW") throw e;
    console.log(`4. ${label} only holds its own gas; nothing to sweep.`);
  }
}
const left = async (w) => {
  const [bal, dep] = await Promise.all([
    client.getBalance({ address: w.address }),
    client.readContract({ address: deployment.entryPoint, abi: entryPoint08Abi, functionName: "balanceOf", args: [w.address] }),
  ]);
  return `${formatEther(bal)} BNB + ${formatEther(dep)} deposit`;
};
console.log(`final: A ${await left(a)}, B ${await left(b)} (the deposit is the last op's unused prefund)`);
keyA.close();
keyB.close();
