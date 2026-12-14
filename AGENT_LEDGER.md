# pq-agent-wallets — agent ledger
Last run: 2026-12-14 · Status: in progress (server pass done for now)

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
- [docs] e1bfc59: `docs/launch/` launch kit (copy blocks, Show HN, thread, Reddit, LinkedIn, Product Hunt, article outline, video script, newsletter pitches, awesome-account-abstraction entries, checklist); README fork steps use a fresh bundler key because anvil accounts 0/1 carry EIP-7702 sweeper code on BSC mainnet (verified with eth_getCode); docs no longer hard-code test counts.
- [docs] 54e0abe + c08d8b0: `/learn/post-quantum-wallet-bnb-chain/` explainer (TechArticle + Breadcrumb + FAQ JSON-LD), linked from the landing page, sitemap and llms.txt; meta descriptions ≤ 160 chars; landing stat "13/13 tests" replaced with a non-drifting one.
- [docs] 577640f: `README.zh-CN.md` summary with a language switcher (English is authoritative).
- [docs] 051f5a0, df854b9 (12-13): landing page `site/`, JSON-LD, OG card, robots (AI crawlers allowed), sitemap, security.txt, llms.txt + llms-full.txt, AGENTS.md, CLAUDE.md, SECURITY.md, CONTRIBUTING.md, CITATION.cff, `skills/pq-agent-wallet`, README hero + badges; GitHub description + 20 topics.
- [docs] 21f56d5: README rewrite (plain first paragraph, contents, mermaid architecture, honest comparison table, usage, troubleshooting, FAQ, roadmap, status line), CHANGELOG, issue forms, PR template, CODE_OF_CONDUCT, SUPPORT, CI workflow (SHA-pinned actions, `contents: read`), GEMINI.md + Copilot + Cursor pointers to AGENTS.md.
- [docs] Reported `npm test` always failing (test:blob needed an argument) to the contracts session; fixed in 634f873.
- [docs] This commit: CI runs server tests + `npm run test:blob`; Configuration section (all env vars) in README; AGENTS.md layout and commands for server/app.js, test/, deployments/, TRUST_PROXY; CHANGELOG for the server/bundler fixes.
- [server] 95e543d: recon + audit table above (A1–A10).
- [server] 1c2beeb: A4 fixed. `deployments/` tracked (README + test fixture) so `docker build` works from a clean clone; `loadConfig` validates everything up front with fix-it messages; `.env.example`.
- [server] dcfd222: A1 (ops must repay the bundler: preVerificationGas floor + simulated repayment ≥ tx cost), A2 (sender reserved synchronously), A3 (sender released after any receipt outcome), `drain()`. Regression tests.
- [server] 1af80b6: HTTP layer split into `server/app.js`; A5 (TRUST_PROXY-gated client IP, bounded limiter), A6 (CSP, frame-ancestors, XFO, COOP), A7 (healthz rate limit + 5 s cache), A8 (no internal messages to clients), A9 (400 on bad paths, HEAD without body, empty batch refused); SIGTERM/SIGINT graceful drain.
- [server] e35f982: A10 (store views cached until a write); `eth_getUserOperationByHash` input validation.
- [server] f6e88bd: a failed store write after submission no longer errors a submitted op; one-time log warning when proxy headers arrive with TRUST_PROXY unset.
- [server] 5b18381: on start the bundler resumes receipt tracking for ops submitted before a restart, so their outcome and `AgentDeployed` agents still reach `/api/agents` and the world view. Test + server smoke with an existing data dir.
- [server] 05c5546: executor signs locally and the bundler sends raw bytes (tx hash known up front, "already known" = submitted, used nonces skipped, own nonce memory 30 s); dropped txs recorded as dropped; agents whose bundles revert on chain after passing simulation are paused 10 min. 6 tests.

## Verified
- [docs] Static site check (scripts in the session scratchpad): every page has one h1, a title and a description; JSON-LD parses; no missing alt text; 0 broken internal links. Markdown: 0 broken relative links in 14 files, 0 broken README anchors.
- [docs] eth_getCode on BSC mainnet for 0xf39F…2266 and 0x7099…79C8 returns 0xef0100 8a67…408a (7702 delegation).
- [docs] Clean clone quickstart, timed (12 min on a loaded 4-core Cloud Shell, mostly npm ci at 4 min and forge via-IR): `npm ci`, `git submodule update --init`, `forge build`, `forge test` 13/13 pass, `node scripts/check-abi.mjs` OK, `npm run build` OK. Foundry 1.5.1-stable.
- [docs] `npm run test:server`: 31/31 pass. `npm run test:blob` (after 634f873): 10 keys match.
- [docs] Landing page renders with valid JSON-LD on desktop and 390 px mobile (Playwright); built site has robots, sitemap, security.txt, llms.txt, llms-full.txt.
- [server] `npm run test:server` 53/53 after rebasing on main (server tests in test/ plus the shared tests). The A1/A2/A3/drain regression tests fail on the pre-fix bundler (5 failures) and pass after.
- [server] Clean `npm ci` worktree: `forge test` 13/13, `check-abi` OK, `check-blob` 3 keys equal to prepare.py at the pinned Fireblocks commit.
- [server] Docker: image built from `git archive HEAD` (what a fresh clone has), `/` 200, `/api/config` OK, `docker stop` → "drained; bye".
- [server] Local smoke: `/` 200 with the CSP header, malformed path 400, `/healthz` 503 when the chain is unreachable, SIGTERM drains. Built bundle has no eval / `new Function` and only one same-origin module script, so the CSP fits.
- [server] BSC mainnet fork (anvil over publicnode, block 139350734): `deploy.mjs` to the deterministic addresses, fixed server, `scripts/e2e.mjs` end to end. 2 creation ops (6.88M, 6.85M gas) and 2 payments (1.40M each) accepted and mined. Fresh bundler key netted +537,852 wei over the 4 ops: each op repaid at least its transaction cost.
- [server] Re-ran the fork e2e after 05c5546 (raw signing): 4 bundles at bundler nonces 0–3, all mined; bundler net +8,457,296,077 wei. JS tests 60/60.

## Failed
- [server] First fork run used anvil key 1 as the bundler and lost 431,018,927 wei (exactly the 4 tx costs): 0x7099…79C8 carries EIP-7702 sweeper code on BSC mainnet, so EntryPoint's repayments were swept. Fork artifact, not a code bug; README now uses a fresh key (e1bfc59).
- [server] `~/pq-agent-wallets/node_modules` (shared tree) is broken: `viem` symlinks into another session's scratchpad that lacks `abitype`, so forge FFI tests fail there. Left alone; a clean `npm ci` fixes it.

## Skipped
- [docs] CODEOWNERS → single maintainer, adds nothing.
- [docs] FUNDING.yml / sponsors section → owner hasn't said the project accepts support.
- [docs] A2A agent card / MCP for this repo → the project exposes no agent endpoint or MCP server; nothing truthful to describe. (pq-agent-market has the MCP server.)
- [server] JSON logging / metrics endpoint → one small service; timestamped lines + `/healthz` are proportionate (metrics in backlog).
- [server] x402 on this server → EntryPoint already pays the bundler per op; a 402 layer adds nothing (pq-agent-market has x402).
- [server] Contract changes → owned by the contracts session; bytecode fixes the deterministic addresses.

## Awaiting owner
- [docs] Deploy the site (needs the Cloudflare token; the Pages project `pq-agent-wallets` exists, currently 522):
  `node scripts/build-site.mjs /tmp/pqw-site && npx wrangler pages deploy /tmp/pqw-site --project-name pq-agent-wallets --branch main`
  then `gh repo edit nirholas/pq-agent-wallets --homepage https://pq-agent-wallets.pages.dev/`.
- [docs] Upload `site/og.jpg` as the GitHub social preview (Settings → General → Social preview; there is no API for it).
- [docs] Enable GitHub Discussions if you want a Q&A space (Settings → Features). Issue forms point at issues until then.
- [docs] GitHub Actions are billing-locked on this account, so `.github/workflows/ci.yml` won't run until billing is fixed.
- [docs] Post the launch kit in `docs/launch/` and submit the listings it names.
- [server] Mainnet deploy, needs the funded operator key (~/.config/pq-agent-wallets/operator.env, unfunded) and your go-ahead for unaudited verifier code:
  `node scripts/deploy.mjs --network bsc-mainnet --rpc https://bsc-dataseed.bnbchain.org --key-file ~/.config/pq-agent-wallets/operator.env` (dry run prints cost), then add `--yes`, commit `deployments/bsc-mainnet.json`, then `sudo bash /opt/pq-agents/up.sh` on the Oracle VM (already sets TRUST_PROXY=cloudflare).

## Backlog
- [docs] (high/low) Deploy both Pages sites, then set GitHub homepage + social preview (see Awaiting owner).
- [docs] (med/med) More translated READMEs (ja, ko, es) after the zh-CN summary proves useful; keep them summaries so they don't drift.
- [docs] (low/low) Re-render `site/og.jpg` at GitHub's 1280×640 and drop the "13 forge tests" text (there are now 25). It needs a headless browser; /tmp was too full on 12-14. The template is `site/og` HTML in the docs session's scratchpad; regenerate from the landing hero.
- [docs] (low/low) Link checker + markdown lint in CI once Actions billing is fixed.
- [server] (low/low) JSONL compaction for data/; /metrics (submitted, rejected by reason, bundler balance) if you want monitoring.

## Ideas for other repos
- [docs] Same community kit (issue forms, PR template, SUPPORT, CODE_OF_CONDUCT, GEMINI.md + Copilot + Cursor pointers to AGENTS.md, CI with SHA-pinned actions and a read-only token) is reusable as is: see 21f56d5.
- [server] `server/app.js`: TRUST_PROXY-gated client IP, bounded fixed-window limiter, CSP header set. `test/helpers.mjs`: offline fake chain for ERC-4337 bundler tests. Any bundler/relayer: refuse ops whose simulated repayment is below the tx cost. On mainnet forks, check anvil default accounts for 7702 code before using them as payees.

