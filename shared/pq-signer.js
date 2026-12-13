// ML-DSA-44 agent keys. An agent is stored as its 32-byte FIPS 204 KeyGen seed
// (xi) and nothing else: the key pair, key hash and verifier blob are all
// re-derived from it. Keeping xi is what lets the client prove a key is genuine
// rather than degenerate (verifier SAFETY.md 3.1 (2)(ii)).

import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { bytesToHex, concat, hexToBytes, keccak256 } from "viem";
import { buildPkBlob } from "./mldsa-blob.js";

export const PUBLIC_KEY_LENGTH = 1312;
export const SIGNATURE_LENGTH = 2420;
export const SIGNATURE_DATA_LENGTH = PUBLIC_KEY_LENGTH + SIGNATURE_LENGTH;

const Q = 8380417;
const GAMMA2 = (Q - 1) / 88;

export function newAgentSeed() {
  const seed = new Uint8Array(32);
  globalThis.crypto.getRandomValues(seed);
  return bytesToHex(seed);
}

/// Mirrors PQAgentFactory.isNonDegenerate (SAFETY.md 3.1 (2)(i) floor).
export function isNonDegenerate(publicKey) {
  if (publicKey.length !== PUBLIC_KEY_LENGTH) return false;
  let large = 0;
  for (let g = 0; g < 256; g++) {
    const o = 32 + g * 5;
    const b = publicKey;
    const coeffs = [
      (b[o] | (b[o + 1] << 8)) & 0x3ff,
      ((b[o + 1] >> 2) | (b[o + 2] << 6)) & 0x3ff,
      ((b[o + 2] >> 4) | (b[o + 3] << 4)) & 0x3ff,
      ((b[o + 3] >> 6) | (b[o + 4] << 2)) & 0x3ff,
    ];
    for (const v of coeffs) {
      const t = v * 8192;
      const magnitude = t > (Q - 1) / 2 ? Q - t : t;
      if (magnitude > GAMMA2) large++;
    }
  }
  return large >= 512;
}

export function agentKeyFromSeed(seedHex) {
  const seed = hexToBytes(seedHex);
  if (seed.length !== 32) throw new Error("An agent seed is 32 bytes.");
  const { publicKey, secretKey } = ml_dsa44.keygen(seed);
  if (!isNonDegenerate(publicKey)) throw new Error("Derived key failed the degenerate-key check.");
  const publicKeyHex = bytesToHex(publicKey);
  let blob;
  return {
    publicKey: publicKeyHex,
    ownerKeyHash: keccak256(publicKeyHex),
    /// Prepared key for the Solidity verifier; derived on first use (~50 ms).
    blob() {
      blob ??= bytesToHex(buildPkBlob(publicKey));
      return blob;
    },
    /// UserOperation / ERC-1271 signature field: publicKey || ML-DSA-44(message).
    sign(messageHex) {
      const signature = ml_dsa44.sign(hexToBytes(messageHex), secretKey);
      return concat([publicKeyHex, bytesToHex(signature)]);
    },
    verify(messageHex, signatureDataHex) {
      const data = hexToBytes(signatureDataHex);
      if (data.length !== SIGNATURE_DATA_LENGTH) return false;
      return ml_dsa44.verify(data.subarray(PUBLIC_KEY_LENGTH), hexToBytes(messageHex), publicKey);
    },
    close() {
      secretKey.fill(0);
      seed.fill(0);
    },
  };
}
