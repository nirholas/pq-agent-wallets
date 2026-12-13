// Emits a BEP-736 0x71 precompile input (pk || 32-byte message || sig) signed by
// shared/pq-signer.js, so the BSC precompile can be checked against our signer.
// Usage: node scripts/precompile-vector.mjs <seed> <message>   (both 0x-hex, 32 bytes)
import { agentKeyFromSeed } from "../shared/pq-signer.js";
const [seed, message] = process.argv.slice(2);
const data = agentKeyFromSeed(seed).sign(message);
process.stdout.write("0x" + data.slice(2, 2 + 1312 * 2) + message.slice(2) + data.slice(2 + 1312 * 2));
