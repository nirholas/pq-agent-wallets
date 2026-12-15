// Append-only JSONL persistence for agents and UserOperations the bundler has
// seen. Small enough to keep fully in memory; replayed on start.
//
// Each UserOperation is written two or three times (submitted, mined, outcome), so the logs
// grow faster than the state they hold. On open, a log with at least COMPACT_RATIO lines
// per record (and COMPACT_MIN_LINES lines in all) is rewritten with one merged line per
// record. The rewrite goes to a temp file that is fsynced and renamed over the log, so a
// crash leaves either the old log or the new one, never a mix.

import { appendFileSync, closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeSync } from "node:fs";
import { join } from "node:path";
import { getAddress } from "viem";

const COMPACT_RATIO = 2;
const COMPACT_MIN_LINES = 1000;

function rewrite(file, records) {
  const tmp = `${file}.compact`;
  const fd = openSync(tmp, "w", 0o600);
  try {
    writeSync(fd, records.map((r) => JSON.stringify(r) + "\n").join(""));
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, file);
}

export function openStore(dir, { compactMinLines = COMPACT_MIN_LINES } = {}) {
  mkdirSync(dir, { recursive: true });
  const agentsFile = join(dir, "agents.jsonl");
  const opsFile = join(dir, "userops.jsonl");
  const agents = new Map();
  const ops = new Map();

  /** Replays a log; returns how many lines it had (so the caller can decide to compact). */
  const replay = (file, fn) => {
    if (!existsSync(file)) return 0;
    let lines = 0;
    for (const line of readFileSync(file, "utf8").split("\n")) {
      if (!line.trim()) continue;
      lines += 1;
      try {
        fn(JSON.parse(line));
      } catch {
        // A torn last line from a crash is skipped; every complete line is kept.
      }
    }
    return lines;
  };
  // Sorted views are rebuilt only after a write, not on every API request.
  let agentsView = null;
  let opsView = null;
  const putAgent = (a) => {
    const account = getAddress(a.account);
    agents.set(account, { ...agents.get(account), ...a, account });
    agentsView = null;
  };
  const putOp = (o) => {
    const key = o.userOpHash.toLowerCase();
    ops.set(key, { ...ops.get(key), ...o });
    opsView = null;
  };
  const compacted = {};
  const maybeCompact = (file, lines, map, name) => {
    if (lines < compactMinLines || lines < COMPACT_RATIO * map.size) return;
    rewrite(file, [...map.values()]);
    compacted[name] = { before: lines, after: map.size };
  };
  maybeCompact(agentsFile, replay(agentsFile, putAgent), agents, "agents");
  maybeCompact(opsFile, replay(opsFile, putOp), ops, "userOps");

  return {
    /** What opening the store compacted, e.g. { userOps: { before: 3000, after: 1000 } }. */
    compacted,
    recordAgent(a) {
      putAgent(a);
      appendFileSync(agentsFile, JSON.stringify(a) + "\n");
    },
    recordUserOp(o) {
      putOp(o);
      appendFileSync(opsFile, JSON.stringify(o) + "\n");
    },
    agent: (address) => agents.get(getAddress(address)),
    agents: () => (agentsView ??= [...agents.values()].sort((a, b) => (b.blockNumber ?? 0) - (a.blockNumber ?? 0))),
    userOp: (hash) => ops.get(String(hash).toLowerCase()),
    /** Ops that were submitted but whose outcome was never recorded (e.g. the server restarted). */
    counts: () => {
      let mined = 0;
      let failed = 0;
      let pending = 0;
      for (const o of ops.values()) {
        if (o.blockNumber !== undefined && o.success === true) mined += 1;
        else if (o.failed || o.success === false) failed += 1;
        else if (o.txHash) pending += 1;
      }
      return { agents: agents.size, userOps: ops.size, mined, failed, pending };
    },
    unsettledUserOps: () => [...ops.values()].filter((o) => o.txHash && o.blockNumber === undefined && !o.failed),
    recentUserOps: (limit = 50) =>
      (opsView ??= [...ops.values()]
        .filter((o) => o.blockNumber && o.success !== undefined)
        .sort((a, b) => b.blockNumber - a.blockNumber)).slice(0, limit),
  };
}
