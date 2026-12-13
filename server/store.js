// Append-only JSONL persistence for agents and UserOperations the bundler has
// seen. Small enough to keep fully in memory; replayed on start.

import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { getAddress } from "viem";

export function openStore(dir) {
  mkdirSync(dir, { recursive: true });
  const agentsFile = join(dir, "agents.jsonl");
  const opsFile = join(dir, "userops.jsonl");
  const agents = new Map();
  const ops = new Map();

  const replay = (file, fn) => {
    if (!existsSync(file)) return;
    for (const line of readFileSync(file, "utf8").split("\n")) {
      if (!line.trim()) continue;
      try {
        fn(JSON.parse(line));
      } catch {
        // A torn last line from a crash is skipped; every complete line is kept.
      }
    }
  };
  const putAgent = (a) => agents.set(getAddress(a.account), { ...agents.get(getAddress(a.account)), ...a, account: getAddress(a.account) });
  const putOp = (o) => ops.set(o.userOpHash.toLowerCase(), { ...ops.get(o.userOpHash.toLowerCase()), ...o });
  replay(agentsFile, putAgent);
  replay(opsFile, putOp);

  return {
    recordAgent(a) {
      putAgent(a);
      appendFileSync(agentsFile, JSON.stringify(a) + "\n");
    },
    recordUserOp(o) {
      putOp(o);
      appendFileSync(opsFile, JSON.stringify(o) + "\n");
    },
    agent: (address) => agents.get(getAddress(address)),
    agents: () => [...agents.values()].sort((a, b) => (b.blockNumber ?? 0) - (a.blockNumber ?? 0)),
    userOp: (hash) => ops.get(String(hash).toLowerCase()),
    recentUserOps: (limit = 50) =>
      [...ops.values()]
        .filter((o) => o.blockNumber && o.success !== undefined)
        .sort((a, b) => b.blockNumber - a.blockNumber)
        .slice(0, limit),
  };
}
