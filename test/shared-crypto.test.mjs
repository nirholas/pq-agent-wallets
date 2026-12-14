// shared/mldsa-blob.js and shared/pq-signer.js: the key material every wallet depends on.
import { test } from "node:test";
import assert from "node:assert/strict";
import { shake256 } from "@noble/hashes/sha3.js";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { keccak256 } from "viem";
import { BLOB_SIZE, buildPkBlob } from "../shared/mldsa-blob.js";
import {
  agentKeyFromSeed, isNonDegenerate, newAgentSeed, PUBLIC_KEY_LENGTH, SIGNATURE_DATA_LENGTH,
} from "../shared/pq-signer.js";

const SEED = `0x${"11".repeat(32)}`;
const MSG = `0x${"cd".repeat(32)}`;

// Independent reference for the degenerate-key floor (SAFETY.md 3.1 (2)(i)), written
// with BigInt bit extraction rather than the 5-byte grouping the code under test uses.
function referenceNonDegenerate(pk) {
  if (pk.length !== 1312) return false;
  const Q = 8380417n;
  const GAMMA2 = (Q - 1n) / 88n;
  let bits = 0n;
  for (let i = pk.length - 1; i >= 32; i--) bits = (bits << 8n) | BigInt(pk[i]);
  let large = 0;
  for (let i = 0; i < 1024; i++) {
    const t = ((bits >> BigInt(10 * i)) & 0x3ffn) << 13n;
    const lift = t > Q / 2n ? Q - t : t;
    if (lift > GAMMA2) large++;
  }
  return large >= 512;
}

test("blob: layout, size and tr = SHAKE256(pk, 64)", () => {
  const { publicKey } = ml_dsa44.keygen(hexToBytes("22".repeat(32)));
  const blob = buildPkBlob(publicKey);
  assert.equal(blob.length, BLOB_SIZE);
  assert.equal(blob[0], 0x00, "leading zero byte keeps the data contract EIP-3541 safe");
  assert.deepEqual(blob.subarray(1, 65), shake256(publicKey, { dkLen: 64 }));
});

test("blob: deterministic and key-dependent", () => {
  const a = ml_dsa44.keygen(hexToBytes("33".repeat(32))).publicKey;
  const b = ml_dsa44.keygen(hexToBytes("34".repeat(32))).publicKey;
  assert.equal(bytesToHex(buildPkBlob(a)), bytesToHex(buildPkBlob(a)));
  assert.notEqual(bytesToHex(buildPkBlob(a)), bytesToHex(buildPkBlob(b)));
});

test("blob: rejects keys that are not 1312 bytes", () => {
  assert.throws(() => buildPkBlob(new Uint8Array(1311)), /1312 bytes/);
  assert.throws(() => buildPkBlob(new Uint8Array(1313)), /1312 bytes/);
});

test("signer: same seed, same key; different seed, different key", () => {
  const a = agentKeyFromSeed(SEED);
  const b = agentKeyFromSeed(SEED);
  const c = agentKeyFromSeed(`0x${"12".repeat(32)}`);
  assert.equal(a.publicKey, b.publicKey);
  assert.equal(a.ownerKeyHash, keccak256(a.publicKey));
  assert.notEqual(a.publicKey, c.publicKey);
  assert.equal(hexToBytes(a.publicKey.slice(2)).length, PUBLIC_KEY_LENGTH);
});

test("signer: signature field is publicKey || ML-DSA-44 signature and verifies", () => {
  const key = agentKeyFromSeed(SEED);
  const sig = key.sign(MSG);
  assert.equal((sig.length - 2) / 2, SIGNATURE_DATA_LENGTH);
  assert.ok(sig.startsWith(key.publicKey), "public key comes first");
  assert.ok(key.verify(MSG, sig));
  assert.ok(
    ml_dsa44.verify(hexToBytes(sig.slice(2 + 1312 * 2)), hexToBytes(MSG.slice(2)), hexToBytes(key.publicKey.slice(2))),
    "pure ML-DSA-44, empty context: plain noble verify accepts it",
  );
});

test("signer: verify rejects another message, a flipped bit and a short field", () => {
  const key = agentKeyFromSeed(SEED);
  const sig = key.sign(MSG);
  assert.equal(key.verify(`0x${"ce".repeat(32)}`, sig), false);
  const bytes = hexToBytes(sig.slice(2));
  bytes[1312 + 77] ^= 1;
  assert.equal(key.verify(MSG, `0x${bytesToHex(bytes)}`), false);
  assert.equal(key.verify(MSG, sig.slice(0, -2)), false);
});

test("signer: seeds must be 32 bytes; new seeds are 32 random bytes", () => {
  assert.throws(() => agentKeyFromSeed("0x1234"), /32 bytes/);
  const s1 = newAgentSeed();
  const s2 = newAgentSeed();
  assert.match(s1, /^0x[0-9a-f]{64}$/);
  assert.notEqual(s1, s2);
});

test("signer: close() wipes the secret key so it cannot sign again", () => {
  const key = agentKeyFromSeed(SEED);
  const before = key.sign(MSG);
  key.close();
  const after = key.sign(MSG);
  assert.equal(key.verify(MSG, after), false, "a zeroed secret key no longer produces valid signatures");
  assert.ok(key.verify(MSG, before));
});

test("degenerate floor: genuine keys pass, both extremes fail", () => {
  for (let i = 0; i < 8; i++) assert.ok(isNonDegenerate(ml_dsa44.keygen().publicKey));
  assert.equal(isNonDegenerate(new Uint8Array(1312)), false, "t1 = 0");
  assert.equal(isNonDegenerate(new Uint8Array(1312).fill(0xff, 32)), false, "t1 = 1023");
  assert.equal(isNonDegenerate(new Uint8Array(100)), false, "wrong length");
});

test("degenerate floor: matches an independent reference on random and biased keys (property)", () => {
  let rng = 0x9e3779b9;
  const next = () => ((rng = (Math.imul(rng ^ (rng >>> 15), 0x2c1b3c6d) + 0x6d2b79f5) >>> 0) & 0xff);
  for (let n = 0; n < 300; n++) {
    const pk = new Uint8Array(1312);
    // Mix fully random keys with keys biased toward small/large coefficients,
    // which sit near the floor's threshold.
    const bias = n % 3;
    for (let i = 0; i < pk.length; i++) {
      const r = next();
      pk[i] = bias === 0 ? r : bias === 1 ? r & 0x0f : r | 0xf0;
    }
    assert.equal(isNonDegenerate(pk), referenceNonDegenerate(pk), `key ${n}`);
  }
});
