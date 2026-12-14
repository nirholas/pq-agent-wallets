# Changelog

All notable changes to this project are listed here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions will follow
[Semantic Versioning](https://semver.org/) once the first release is tagged.

## [Unreleased]

### Added
- Website, SEO and agent discovery: landing page (`site/`), `llms.txt`, `llms-full.txt`,
  `AGENTS.md`, the `pq-agent-wallet` agent skill, `CITATION.cff`, `SECURITY.md`, `CONTRIBUTING.md`.
- Community files: issue forms, PR template, `CODE_OF_CONDUCT.md`, `SUPPORT.md`, and a CI
  workflow that runs the forge tests, the blob and ABI checks and the web build.
- Agent pointers to `AGENTS.md` for Gemini CLI (`GEMINI.md`), GitHub Copilot and Cursor.
- Hosting for the Oracle VM (`deploy/oracle/up.sh`, `Dockerfile`) and an ABI check (`scripts/check-abi.mjs`).

### Changed
- The Docker base image moved to `node:26-slim`.

### Fixed
- Removed a nested OpenZeppelin 3.4.2 from the dependency tree.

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
