// Cross-checks shared/mldsa-blob.js against Fireblocks' prepare.py, byte for byte.
//
//   node scripts/check-blob.mjs [path] [count]
//
// `path` is a directory holding prepare.py (or an evm-ml-dsa-verifier checkout with
// prepare/prepare.py). It defaults to FIREBLOCKS_DIR, then to the copy vendored at
// contracts/src/vendor/fireblocks/prepare (pinned to UPSTREAM_COMMIT). Needs python3.
// Checks fixed seeds (reproducible), `count` random keys (default 5), and the two
// degenerate extremes (t1 all zero, t1 all 1023) so the packing edges are covered.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";
import { buildPkBlob } from "../shared/mldsa-blob.js";

const vendored = fileURLToPath(new URL("../contracts/src/vendor/fireblocks/prepare", import.meta.url));
const dir = process.argv[2] ?? process.env.FIREBLOCKS_DIR ?? vendored;
const count = Number(process.argv[3] ?? 5);
const script = [join(dir, "prepare.py"), join(dir, "prepare/prepare.py")].find(existsSync);
if (!script) {
  console.error(`No prepare.py under ${dir}. Pass a directory or set FIREBLOCKS_DIR.`);
  process.exit(2);
}

const cases = [];
for (const seed of ["00".repeat(32), "11".repeat(32), "ff".repeat(32)]) {
  cases.push([`seed ${seed.slice(0, 4)}…`, ml_dsa44.keygen(hexToBytes(seed)).publicKey]);
}
for (let n = 0; n < count; n++) cases.push([`random ${n}`, ml_dsa44.keygen().publicKey]);
const zeroT1 = new Uint8Array(1312).fill(0x5a, 0, 32);
const maxT1 = new Uint8Array(1312).fill(0x5a, 0, 32).fill(0xff, 32);
cases.push(["t1 all zero", zeroT1], ["t1 all 1023", maxT1]);

let failed = 0;
for (const [label, pk] of cases) {
  const expected = execFileSync("python3", ["-I", "-B", script], { input: bytesToHex(pk) }).toString().trim();
  const actual = bytesToHex(buildPkBlob(pk));
  if (actual !== expected) {
    failed++;
    console.error(`MISMATCH: ${label}`);
  } else {
    console.log(`ok  ${label}: ${actual.length / 2} bytes`);
  }
}
if (failed) {
  console.error(`${failed} of ${cases.length} keys differ from prepare.py`);
  process.exit(1);
}
console.log(`shared/mldsa-blob.js matches prepare.py on ${cases.length} keys (${script})`);
