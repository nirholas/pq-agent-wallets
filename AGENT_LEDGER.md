# pq-agent-wallets — agent ledger
Last run: 2026-12-14 · Status: in progress

## Project
ERC-4337 (EntryPoint v0.8) smart wallets for AI agents on BNB Smart Chain, owned by one
ML-DSA-44 (FIPS 204) key. Solidity 0.8.30 contracts (Foundry, via-IR, osaka): `PQAgentAccount`
verifies through the BEP-736 `0x71` precompile when it answers and through the vendored,
unaudited Fireblocks `MLDSA44Verifier` otherwise; `PQAgentFactory` deploys the key blob and the
account in the creation UserOperation. A small Node server (`server/`) serves a focused
bundler, a read-only RPC proxy, a JSON API and the three.js client (`web/`, Vite).
Build: `npm ci && git submodule update --init && npm run build`. Test: `npm test` (forge tests
with real ML-DSA-44 over FFI + blob check). Run: `NETWORK=bsc-fork BUNDLER_PRIVATE_KEY=0x…
node server/index.js`. Node 20.19+, Foundry. Not deployed to mainnet (dry run only).

## Audit findings (2026-12-14), severity order

| # | Sev | Where | Finding |
|---|---|---|---|
| A1 | High | server/bundler.js:201-229 | `eth_sendUserOperation` never checks that the op pays the bundler back. A caller can sign an op with `preVerificationGas: 0`; the bundler then pays the 21k intrinsic + calldata (~60k gas, ~330k for a creation op with the 20 KB blob) unreimbursed, 12 times a minute per IP. |
| A2 | High | server/bundler.js:207-231 | Double-submit race: the one-op-per-sender check runs before the awaits, but the sender is added to `inflight` only after the tx is sent. Two concurrent sends for one sender both pass; the second `handleOps` reverts on the used nonce and the bundler pays for it. |
| A3 | High | server/bundler.js:267-271 | If `waitForTransactionReceipt` times out (180 s) or throws, the `inflight` entry is never removed: that agent is refused ("already in flight") until the server restarts. |
| A4 | High | Dockerfile:19, .gitignore | `deployments/` has no tracked file, so a fresh clone (what `deploy/oracle/up.sh` builds) has no `deployments/` and `docker build` fails at `COPY deployments`. |
| A5 | Med | server/index.js:62 | `clientIp` trusts `cf-connecting-ip` / `x-forwarded-for` from anyone. With the port reachable directly, every rate limit is bypassed by rotating the header, and the limiter map grows without bound. |
| A6 | Med | server/index.js:127 | The app keeps agent secret seeds in localStorage but is served without a Content-Security-Policy or frame-ancestors, so it can be framed and has no script-source restriction. |
| A7 | Med | server/index.js:168 | `/healthz` is unauthenticated and unrate-limited and makes two upstream RPC calls per hit. |
| A8 | Low | server/index.js:84,102 | Non-RpcError exceptions return `err.message` to clients (can carry upstream URLs or internals). |
| A9 | Low | server/index.js:120 | A malformed `%` escape in the path throws in `decodeURIComponent` → logged 500 instead of 400; HEAD streams the body. |
| A10 | Low | server/store.js:260-266 | `/api/agents` and `/api/activity` sort every record on every request; memory grows with every op. Fine at demo scale. |

Contracts: no findings beyond the documented trust model (unaudited verifier; blob bound to the
key by CREATE2 address and the `AgentDeployed` public-key log; client derives the blob). Checked:
validateUserOp returns SIG_VALIDATION_FAILED rather than reverting, ERC-1271 digest binds chain
and account, factory callable only via SenderCreator, no upgrade path, no owner bypass.

## Done
- [docs] 051f5a0, df854b9 (12-13): landing page `site/`, JSON-LD, OG card, robots (AI crawlers allowed), sitemap, security.txt, llms.txt + llms-full.txt, AGENTS.md, CLAUDE.md, SECURITY.md, CONTRIBUTING.md, CITATION.cff, `skills/pq-agent-wallet`, README hero + badges; GitHub description + 20 topics.
- [docs] 21f56d5: README rewrite (plain first paragraph, contents, mermaid architecture, honest comparison table, usage, troubleshooting, FAQ, roadmap, status line), CHANGELOG, issue forms, PR template, CODE_OF_CONDUCT, SUPPORT, CI workflow (SHA-pinned actions, `contents: read`), GEMINI.md + Copilot + Cursor pointers to AGENTS.md.
- [docs] Reported `npm test` always failing (test:blob needed an argument) to the contracts session; fixed in 634f873.
- [docs] This commit: CI runs server tests + `npm run test:blob`; Configuration section (all env vars) in README; AGENTS.md layout and commands for server/app.js, test/, deployments/, TRUST_PROXY; CHANGELOG for the server/bundler fixes.

## Verified
- [docs] Clean clone quickstart, timed (12 min on a loaded 4-core Cloud Shell, mostly npm ci at 4 min and forge via-IR): `npm ci`, `git submodule update --init`, `forge build`, `forge test` 13/13 pass, `node scripts/check-abi.mjs` OK, `npm run build` OK. Foundry 1.5.1-stable.
- [docs] `npm run test:server`: 31/31 pass. `npm run test:blob` (after 634f873): 10 keys match.
- [docs] Landing page renders with valid JSON-LD on desktop and 390 px mobile (Playwright); built site has robots, sitemap, security.txt, llms.txt, llms-full.txt.

## Failed

## Skipped
- [docs] CODEOWNERS → single maintainer, adds nothing.
- [docs] FUNDING.yml / sponsors section → owner hasn't said the project accepts support.
- [docs] Translated READMEs → deferred to backlog; English README still changing today.
- [docs] A2A agent card / MCP for this repo → the project exposes no agent endpoint or MCP server; nothing truthful to describe. (pq-agent-market has the MCP server.)

## Awaiting owner
- [docs] Deploy the site (needs the Cloudflare token; the Pages project `pq-agent-wallets` exists, currently 522):
  `node scripts/build-site.mjs /tmp/pqw-site && npx wrangler pages deploy /tmp/pqw-site --project-name pq-agent-wallets --branch main`
  then `gh repo edit nirholas/pq-agent-wallets --homepage https://pq-agent-wallets.pages.dev/`.
- [docs] Upload `site/og.jpg` as the GitHub social preview (Settings → General → Social preview; there is no API for it).
- [docs] Enable GitHub Discussions if you want a Q&A space (Settings → Features). Issue forms point at issues until then.
- [docs] GitHub Actions are billing-locked on this account, so `.github/workflows/ci.yml` won't run until billing is fixed.
- [docs] Post the launch kit in `docs/launch/` and submit the listings it names.

## Backlog
- [docs] (high/low) Deploy both Pages sites, then set GitHub homepage + social preview (see Awaiting owner).
- [docs] (med/med) Translated READMEs (zh-CN first: BNB Chain's audience) once the English README settles.
- [docs] (med/low) An HTML explainer page per repo for search ("post-quantum wallet on BNB Chain").
- [docs] (low/low) Link checker + markdown lint in CI once Actions billing is fixed.

## Ideas for other repos
- [docs] Same community kit (issue forms, PR template, SUPPORT, CODE_OF_CONDUCT, GEMINI.md + Copilot + Cursor pointers to AGENTS.md, CI with SHA-pinned actions and a read-only token) is reusable as is: see 21f56d5.
