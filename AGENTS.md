# AGENTS.md

Guidance for AI coding agents (Claude Code, Codex, Cursor, Gemini CLI, Copilot and others)
working in this repository. Humans: start with [README.md](README.md).

## What this is

ERC-4337 (EntryPoint v0.8) smart wallets for AI agents on BNB Smart Chain, controlled only by
an ML-DSA-44 (FIPS 204) key. `PQAgentAccount` verifies through the PtolemyPQ precompile at
`0x71` when it answers, and through the vendored Fireblocks Solidity verifier otherwise. The
server is a small bundler plus a read-only RPC proxy and the static three.js app.

## Layout

| Path | What |
|---|---|
| `contracts/src/PQAgentAccount.sol` | the account: precompile first, Solidity fallback, `execute`, `executeBatch`, ERC-1271 |
| `contracts/src/PQAgentFactory.sol` | key blob + account in the creation UserOperation; degenerate-key floor |
| `contracts/src/vendor/fireblocks` | vendored verifier pinned to `UPSTREAM_COMMIT` (do not edit) |
| `contracts/helpers` | the Keccak-f[1600] helper runtime the verifier checks by `EXTCODEHASH` |
| `contracts/test` | forge tests (`PQAgentBase.sol` shared setup, `PQAgent.t.sol`, `PQAgentEdge.t.sol` with fuzz and cross-language checks); `test/ffi/pq.mjs` signs and derives blob addresses with the same JS code as the browser |
| `shared/` | `pq-signer.js`, `mldsa-blob.js`, `agent-wallet.js`, `abi.js` (browser and Node) |
| `server/` | `app.js` (HTTP layer: RPC proxy, API, `/healthz`, `/metrics`, static, CSP), `bundler.js`, `config.js` (env, fails fast), `store.js` (JSONL, compacts on start), `metrics.js` (Prometheus registry), `index.js` (entry) |
| `test/` | offline JS tests (`node:test`): app, bundler, config, signer + blob (incl. a degenerate-key property test), wallet client |
| `deployments/` | `<network>.json` deployment records; `test-fixture.json` for tests; see its README |
| `web/` | three.js client, built with Vite |
| `scripts/` | `deploy.mjs`, `e2e.mjs`, `check-blob.mjs`, `check-abi.mjs`, `precompile-vector.mjs`, `precompile-account-vector.mjs`, `build-site.mjs`, `check-links.mjs` |
| `bsc/` | Go tests for bsc#3917: the `0x71` precompile accepts our signatures (`contracts_pq_noble_test.go`), and the compiled account validates through it in BSC's EVM (`account_precompile_test.go`, vector from `scripts/precompile-account-vector.mjs`) |
| `site/` | public landing page and discovery files (`node scripts/build-site.mjs`) |

## Commands

```bash
npm ci && git submodule update --init
npm run test:server                               # offline JS tests (node:test): server, bundler, signer, blob, wallet client
(cd contracts && forge build && forge test -vv)   # contract + edge/fuzz tests (PQAgent.t.sol, PQAgentEdge.t.sol), real ML-DSA-44 over FFI
npm test                                          # JS tests + blob check + contract tests
npm run test:blob                                 # blob builder == vendored prepare.py on 10 keys (python3, no network)
node scripts/check-abi.mjs                        # shared/abi.js matches the compiled contracts
npm run check:links                               # relative links + #anchors in tracked Markdown (--external also fetches URLs)
npm run build                                     # web client -> web/dist
cp .env.example .env   # then set BUNDLER_PRIVATE_KEY; all settings are documented there
NETWORK=bsc-fork BUNDLER_PRIVATE_KEY=0x… node server/index.js
node scripts/build-site.mjs /tmp/site             # static public site
```

The README's "Run it on a BSC mainnet fork" section has the full anvil + deploy + e2e sequence.
Needs Node 20.19+ and Foundry.

## Rules

- **Never commit keys.** `.env`, `*.env`, `keys/` and `data/` are gitignored. Scripts read keys
  from `--key-file`, never from arguments.
- **Mainnet spends real money.** `scripts/deploy.mjs` and `scripts/e2e.mjs` only broadcast with
  `--yes`. Don't run them against mainnet unless the user asked for that exact step.
- **`deploy/oracle/route.mjs` changes live DNS and the tunnel.** It is a dry run unless given `--yes`;
  only pass `--yes` when the user asked for that exact step.
- **Addresses are deterministic.** Don't change `contracts/foundry.toml` compiler settings
  (solc 0.8.30, via-IR, osaka, `bytecode_hash = "none"`), the salt or contract bytecode unless
  the task is to change the deployed addresses.
- **`shared/mldsa-blob.js` must stay byte-for-byte equal to `prepare.py`**, and `shared/abi.js`
  must match the compiled ABI. Run both checks after touching either.
- **One signature format for both paths:** `publicKey || signature`, pure ML-DSA-44, empty
  context, 32-byte message. Don't change it without changing both verifier paths and the tests.
- **The verifier is unaudited.** Never describe it as audited or production-grade.
- Behind a proxy, set `TRUST_PROXY` (`cloudflare` or `xff`) only when that proxy sets the client-IP
  header; otherwise the rate limits use the socket address. Never trust those headers by default.
- The client loads no third-party scripts. Keep it that way: agent keys live in its localStorage.

## Style

Plain ES modules, no TypeScript. Two-space indent and double quotes in JS. Exact-pinned
dependencies. Comments explain why.
