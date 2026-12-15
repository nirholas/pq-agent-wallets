# Changelog

All notable changes to this project are listed here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions will follow
[Semantic Versioning](https://semver.org/) once the first release is tagged.

## [Unreleased]

### Added
- `bsc/account_precompile_test.go` and `scripts/precompile-account-vector.mjs`: the compiled account
  validates through the `0x71` precompile in BSC's EVM from bsc#3917 (12,735 gas for `validateUserOp`)
  and rejects a tampered signature.
- `deploy/oracle/route.mjs`: puts a hostname on the existing Cloudflare tunnel (dry run by default).
- Withdraw also returns the agent's EntryPoint deposit (`withdrawAll`); ML-DSA work runs in a Web Worker.
- Site: Global Privacy Control support (`/.well-known/gpc.json` and an opt-out notice); social card at 1280×640.
- Website, SEO and agent discovery: landing page (`site/`), `llms.txt`, `llms-full.txt`,
  `AGENTS.md`, the `pq-agent-wallet` agent skill, `CITATION.cff`, `SECURITY.md`, `CONTRIBUTING.md`.
- Community files: issue forms, PR template, `CODE_OF_CONDUCT.md`, `SUPPORT.md`, and a CI
  workflow that runs the forge tests, the blob and ABI checks and the web build.
- Agent pointers to `AGENTS.md` for Gemini CLI (`GEMINI.md`), GitHub Copilot and Cursor.
- Hosting for the Oracle VM (`deploy/oracle/up.sh`, `Dockerfile`) and an ABI check (`scripts/check-abi.mjs`).
- Offline JS tests (`npm run test:server`): server, bundler, config, signer, key blob (including a
  300-key property test of the degenerate-key floor) and the wallet client. Plus `.env.example`
  and `deployments/README.md`.
- `docs/launch/`: launch kit with copy, posts, listings and a checklist.
- Contract tests grew from 13 to 25: edge cases, fuzz tests (CREATE2 address parity, the
  degenerate-key floor against an independent reference, wrong-length signatures) and a
  cross-language check that `factory.blobAddress` equals the JS `blobAddressOf`.
- `--help` for `scripts/deploy.mjs` and `scripts/e2e.mjs`.
- Web client: a wallet menu (switch network, disconnect), a "Wrong network" header, an offline
  badge, agents synced across tabs, and a risk note in the fund dialog.
- `npm run test:blob` checks the blob builder against a vendored `prepare.py` on 10 keys, offline.
- `GET /metrics` (Prometheus text): JSON-RPC calls by method and result, UserOperations submitted
  and rejected by error code, 429s by bucket, bundler balance, chain block, in-flight operations,
  agents and stored operations by state. Shares `/healthz`'s rate limit and 5-second chain cache.
- README summaries in Japanese, Korean and Spanish, and `npm run check:links`.


### Changed
- The JSONL store compacts itself on start once a log holds at least twice as many lines as
  records (and 1,000 lines): one merged line per record, written to a temp file, fsynced and
  renamed over the log.
- The Docker base image moved to `node:26-slim`.

### Security
- The bundler refuses UserOperations that wouldn't repay it (for example `preVerificationGas: 0`).
- One in-flight UserOperation per agent, reserved before any await, and released after the
  receipt or a timeout. Concurrent sends no longer make the bundler pay for a reverted second
  op, and an agent is no longer stuck after a receipt timeout.
- Client IPs come from proxy headers only when `TRUST_PROXY` says a trusted proxy sets them.
  The rate limiter is bounded, `/healthz` is cached and rate-limited, and the app is served
  with a Content-Security-Policy and `frame-ancestors 'none'`.
- Errors no longer return internal messages to clients.
- The bundler signs locally with nonce recovery, records dropped transactions, and pauses an
  agent for 10 minutes if its bundle passed simulation but reverted on-chain.
- Imported agent files are validated before any key is derived; 3D labels no longer use innerHTML.

### Fixed
- Removed a nested OpenZeppelin 3.4.2 from the dependency tree.
- `deployments/` is tracked, so `docker build` works from a clean clone.
- Config fails fast on missing or malformed values. Graceful shutdown.
- `npm test` runs with no arguments and leaves the tree clean (no committed `__pycache__`).
- The README's fork instructions use a fresh bundler key: anvil's default accounts carry EIP-7702
  sweeper code on BSC mainnet, so a fork bundler using them lost its repayments.

## 2026-12-13: initial build (untagged)


### Added
- `PQAgentAccount`: an ERC-4337 v0.8 account owned by one ML-DSA-44 key. It verifies through
  the BEP-736 `0x71` precompile when that answers, and through the vendored Fireblocks
  Solidity verifier otherwise. Includes `execute`, `executeBatch` and ERC-1271.
- `PQAgentFactory`: deploys the key blob and the account in the creation UserOperation and
  refuses degenerate keys.
- JS signer and key-blob builder (byte-for-byte equal to Fireblocks' `prepare.py`), and 13
  forge tests that sign with real ML-DSA-44 keys over FFI.
- Bundler server with `eth_simulateV1` pre-checks, a read-only RPC proxy and an agent index.
- Deterministic CREATE2 deploy script, an end-to-end script and the three.js web client.
