// ML-DSA-44 key work off the main thread: KeyGen, the 20 KB verifier blob and signing
// take 8-70 ms each (more on phones), which would stall the 3D view and the UI.
import { agentKeyFromSeed } from "../../shared/pq-signer.js";

const keys = new Map(); // seed -> key; the seed is already the agent's only secret

self.onmessage = ({ data: { id, op, seed, message } }) => {
  try {
    if (op === "close") {
      keys.get(seed)?.close();
      keys.delete(seed);
      self.postMessage({ id, result: true });
      return;
    }
    let key = keys.get(seed);
    if (!key) {
      key = agentKeyFromSeed(seed);
      keys.set(seed, key);
    }
    let result;
    if (op === "derive") result = { publicKey: key.publicKey, ownerKeyHash: key.ownerKeyHash };
    else if (op === "blob") result = key.blob();
    else if (op === "sign") result = key.sign(message);
    else throw new Error(`Unknown operation ${op}.`);
    self.postMessage({ id, result });
  } catch (e) {
    self.postMessage({ id, error: e.message });
  }
};
