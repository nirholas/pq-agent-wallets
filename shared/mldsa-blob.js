// Builds the 20,545-byte public-key blob that the Fireblocks MLDSA44Verifier
// reads with EXTCODECOPY. A line-for-line port of prepare/prepare.py and
// prepare/mldsa_min.py from fireblocks-labs/evm-ml-dsa-verifier (MIT), checked
// byte for byte against that program by scripts/check-blob.mjs.
//
// Layout: 0x00 || tr (64) || t1hat (4 polys) || Ahat (16 polys, row-major i*4+j).
// Each poly is 32 big-endian 32-byte words; word w holds coefficients 8w..8w+7,
// coefficient 8w+s at bit offset 32*s.

import { shake128, shake256 } from "@noble/hashes/sha3.js";

const Q = 8380417;
const N = 256;
const D = 13;
const K = 4;
const L = 4;
const ZETA = 1753;

export const PK_SIZE = 1312;
export const BLOB_SIZE = 20545;

function modpow(base, exp, mod) {
  let result = 1n;
  let b = BigInt(base) % BigInt(mod);
  let e = BigInt(exp);
  const m = BigInt(mod);
  while (e > 0n) {
    if (e & 1n) result = (result * b) % m;
    b = (b * b) % m;
    e >>= 1n;
  }
  return Number(result);
}

function brv8(i) {
  let r = 0;
  for (let b = 0; b < 8; b++) r |= ((i >> b) & 1) << (7 - b);
  return r;
}

const ZETAS = Array.from({ length: 256 }, (_, i) => modpow(ZETA, brv8(i), Q));

// Products stay below q^2 < 2^47, inside the exact range of a double.
const mulmod = (a, b) => (a * b) % Q;

function ntt(a) {
  const w = a.slice();
  let m = 0;
  for (let len = 128; len >= 1; len >>= 1) {
    for (let start = 0; start < N; start += 2 * len) {
      m += 1;
      const z = ZETAS[m];
      for (let j = start; j < start + len; j++) {
        const t = mulmod(z, w[j + len]);
        w[j + len] = (w[j] - t + Q) % Q;
        w[j] = (w[j] + t) % Q;
      }
    }
  }
  return w;
}

function rejNttPoly(seed) {
  let want = 3 * N + 96;
  for (;;) {
    const buf = shake128(seed, { dkLen: want });
    const out = [];
    for (let i = 0; i + 3 <= buf.length && out.length < N; i += 3) {
      const v = buf[i] | (buf[i + 1] << 8) | ((buf[i + 2] & 0x7f) << 16);
      if (v < Q) out.push(v);
    }
    if (out.length === N) return out;
    want *= 2;
  }
}

function expandA(rho) {
  const a = [];
  for (let i = 0; i < K; i++) {
    const row = [];
    for (let j = 0; j < L; j++) {
      const seed = new Uint8Array(34);
      seed.set(rho, 0);
      seed[32] = j;
      seed[33] = i;
      row.push(rejNttPoly(seed));
    }
    a.push(row);
  }
  return a;
}

function pkDecode(pk) {
  if (pk.length !== PK_SIZE) throw new Error(`ML-DSA-44 public key must be ${PK_SIZE} bytes, got ${pk.length}.`);
  const rho = pk.subarray(0, 32);
  const t1 = [];
  for (let r = 0; r < K; r++) {
    const chunk = pk.subarray(32 + r * 320, 32 + (r + 1) * 320);
    const poly = new Array(N);
    // 10-bit little-endian packing: 4 coefficients per 5 bytes.
    for (let g = 0; g < N / 4; g++) {
      const b = chunk.subarray(g * 5, g * 5 + 5);
      poly[4 * g] = (b[0] | (b[1] << 8)) & 0x3ff;
      poly[4 * g + 1] = ((b[1] >> 2) | (b[2] << 6)) & 0x3ff;
      poly[4 * g + 2] = ((b[2] >> 4) | (b[3] << 4)) & 0x3ff;
      poly[4 * g + 3] = ((b[3] >> 6) | (b[4] << 2)) & 0x3ff;
    }
    t1.push(poly);
  }
  return { rho, t1 };
}

function writeCompact32(out, offset, coeffs) {
  // Word w is serialised big-endian; coefficient 8w+s occupies bits 32s..32s+31,
  // so in the 32-byte big-endian word it sits at bytes [28-4s, 32-4s).
  for (let w = 0; w < 32; w++) {
    const base = offset + w * 32;
    for (let s = 0; s < 8; s++) {
      const c = coeffs[8 * w + s];
      const p = base + 28 - 4 * s;
      out[p] = (c >>> 24) & 0xff;
      out[p + 1] = (c >>> 16) & 0xff;
      out[p + 2] = (c >>> 8) & 0xff;
      out[p + 3] = c & 0xff;
    }
  }
  return offset + 1024;
}

export function buildPkBlob(publicKey) {
  const pk = publicKey instanceof Uint8Array ? publicKey : Uint8Array.from(publicKey);
  const { rho, t1 } = pkDecode(pk);
  const aHat = expandA(rho);
  const t1Hat = t1.map((row) => ntt(row.map((c) => mulmod(c, 1 << D))));

  const blob = new Uint8Array(BLOB_SIZE);
  blob[0] = 0x00;
  blob.set(shake256(pk, { dkLen: 64 }), 1);
  let off = 65;
  for (let i = 0; i < K; i++) off = writeCompact32(blob, off, t1Hat[i]);
  for (let i = 0; i < K; i++) for (let j = 0; j < L; j++) off = writeCompact32(blob, off, aHat[i][j]);
  if (off !== BLOB_SIZE) throw new Error(`Blob layout error: wrote ${off} bytes.`);
  return blob;
}
