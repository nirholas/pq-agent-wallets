// Bridge from Foundry tests to the shared ML-DSA-44 signer.
//   keygen <seed>          -> abi.encode(bytes publicKey, bytes blob)
//   sign <seed> <message>  -> abi.encode(bytes signatureData)
//   degenerate             -> abi.encode(bytes publicKey, bytes blob) with t1 = 0
//   blobaddr <seed> <factory> -> abi.encode(address) from shared/agent-wallet.js blobAddressOf
import { encodeAbiParameters, bytesToHex } from "viem";
import { agentKeyFromSeed } from "../../../shared/pq-signer.js";
import { buildPkBlob } from "../../../shared/mldsa-blob.js";
import { blobAddressOf } from "../../../shared/agent-wallet.js";

const [command, seed, message] = process.argv.slice(2);
const out = (types, values) => process.stdout.write(encodeAbiParameters(types.map((type) => ({ type })), values));

if (command === "keygen") {
  const key = agentKeyFromSeed(seed);
  out(["bytes", "bytes"], [key.publicKey, key.blob()]);
} else if (command === "sign") {
  out(["bytes"], [agentKeyFromSeed(seed).sign(message)]);
} else if (command === "blobaddr") {
  out(["address"], [blobAddressOf(message, agentKeyFromSeed(seed).blob())]);
} else if (command === "degenerate") {
  const pk = new Uint8Array(1312);
  pk.fill(0x5a, 0, 32);
  out(["bytes", "bytes"], [bytesToHex(pk), bytesToHex(buildPkBlob(pk))]);
} else {
  process.stderr.write("usage: pq.mjs keygen <seed> | sign <seed> <message> | blobaddr <seed> <factory> | degenerate\n");
  process.exit(2);
}
