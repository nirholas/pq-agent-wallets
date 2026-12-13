// Fails if shared/abi.js has drifted from the compiled contracts.
// Usage: node scripts/check-abi.mjs [forge out dir]   (default contracts/out, or FORGE_OUT)
import { readFileSync } from "node:fs";
import { accountAbi, factoryAbi } from "../shared/abi.js";

const out = process.argv[2] ?? process.env.FORGE_OUT ?? new URL("../contracts/out", import.meta.url).pathname;
const sig = (item) => {
  const types = (inputs = []) => inputs.map((i) => (i.components ? `(${types(i.components)})${i.type.slice(5)}` : i.type)).join(",");
  return `${item.type} ${item.name}(${types(item.inputs)})${item.outputs ? `->(${types(item.outputs)})` : ""}${item.indexed ?? ""}`;
};
let failed = false;
for (const [file, name, handwritten] of [
  ["PQAgentFactory.sol", "PQAgentFactory", factoryAbi],
  ["PQAgentAccount.sol", "PQAgentAccount", accountAbi],
]) {
  const compiled = JSON.parse(readFileSync(`${out}/${file}/${name}.json`, "utf8")).abi;
  const have = new Map(compiled.filter((i) => i.name).map((i) => [`${i.type}:${i.name}`, sig(i)]));
  for (const item of handwritten) {
    const key = `${item.type}:${item.name}`;
    if (!have.has(key)) {
      console.error(`${name}: ${key} is in shared/abi.js but not in the contract`);
      failed = true;
    } else if (have.get(key) !== sig(item)) {
      console.error(`${name}: ${key} differs\n  contract: ${have.get(key)}\n  abi.js:   ${sig(item)}`);
      failed = true;
    }
  }
  console.log(`${name}: ${handwritten.length} entries checked`);
}
if (failed) process.exit(1);
console.log("shared/abi.js matches the compiled contracts");
