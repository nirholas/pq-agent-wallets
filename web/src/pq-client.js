// Agent keys backed by a Web Worker (pq-worker.js), with the same shape as
// shared/pq-signer.js agentKeyFromSeed except that blob() and sign() return promises.
// If the browser cannot start a module worker, keys are derived on the main thread.
import { agentKeyFromSeed } from "../../shared/pq-signer.js";

let worker = null;
let workerFailed = false;
let nextId = 0;
const pending = new Map();

function getWorker() {
  if (worker || workerFailed) return worker;
  try {
    worker = new Worker(new URL("./pq-worker.js", import.meta.url), { type: "module" });
    worker.onmessage = ({ data: { id, result, error } }) => {
      const p = pending.get(id);
      if (!p) return;
      pending.delete(id);
      error ? p.reject(new Error(error)) : p.resolve(result);
    };
    worker.onerror = (e) => {
      // A worker that fails to load or crashes rejects everything in flight; later
      // calls fall back to the main thread.
      workerFailed = true;
      worker = null;
      for (const p of pending.values()) p.reject(new Error(e.message || "The key worker stopped."));
      pending.clear();
    };
  } catch {
    workerFailed = true;
    worker = null;
  }
  return worker;
}

function call(op, seed, message) {
  const w = getWorker();
  if (!w) return null;
  const id = ++nextId;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    w.postMessage({ id, op, seed, message });
  });
}

/** Resolves to { publicKey, ownerKeyHash, blob(), sign(message), close() }. */
export async function agentKey(seed) {
  const derived = await call("derive", seed)?.catch(() => null);
  if (!derived) {
    const key = agentKeyFromSeed(seed);
    return { ...key, blob: async () => key.blob(), sign: async (m) => key.sign(m), close: () => key.close() };
  }
  let blob;
  return {
    publicKey: derived.publicKey,
    ownerKeyHash: derived.ownerKeyHash,
    blob: async () => (blob ??= await call("blob", seed)),
    sign: async (message) => call("sign", seed, message),
    close: () => void call("close", seed)?.catch(() => {}),
  };
}
