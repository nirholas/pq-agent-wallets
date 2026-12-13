// Cross-checks shared/mldsa-blob.js against Fireblocks' prepare.py on fresh keys.
// Usage: node scripts/check-blob.mjs <path to evm-ml-dsa-verifier checkout> [count]
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { buildPkBlob } from "../shared/mldsa-blob.js";

const repo = process.argv[2];
const count = Number(process.argv[3] ?? 5);
if (!repo) throw new Error("Pass the path to an evm-ml-dsa-verifier checkout.");
for (let n = 0; n < count; n++) {
  const { publicKey } = ml_dsa44.keygen();
  const expected = execFileSync("python3", ["-I", join(repo, "prepare/prepare.py")], {
    input: bytesToHex(publicKey),
  }).toString().trim();
  const actual = bytesToHex(buildPkBlob(publicKey));
  if (actual !== expected) {
    console.error(`MISMATCH on key ${n}`);
    process.exit(1);
  }
  console.log(`key ${n}: blob matches prepare.py (${actual.length / 2} bytes)`);
}
