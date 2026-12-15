# pq-agent-wallets — agent ledger
Last run: 2026-12-15 · Status: done for now (remaining items await the owner: funding, mainnet deploy, hosting, listings)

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
- [docs] 12-14 (after the owner said "complete everything"): Discussions enabled on both repos, and the issue forms and SUPPORT point there (61ca9fc). Social card re-rendered at 1280×640 without the stale test count. Live check of every page, discovery file and the 404 on pq-agent-wallets.pages.dev: all as expected.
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
- [code] 634f873: `npm test` failed on every clean clone (`check-blob.mjs` required a path). It now defaults to `FIREBLOCKS_DIR`, then to `prepare.py` vendored at the pinned Fireblocks commit (cca262b, MIT, stdlib only), and checks fixed seeds, random keys and both degenerate t1 extremes. Every vendored `.sol` and the Keccak helper were compared byte for byte with upstream at that commit: identical. `up.sh` passes `TRUST_PROXY=cloudflare`.
- [code] 677185b: `test/shared-crypto.test.mjs` + `test/shared-wallet.test.mjs` (17 tests): blob layout/tr, signer determinism and format, tamper rejection, `close()` wipes the key, a 300-key property test of the degenerate floor against an independent BigInt reference, CREATE2 blob address, salt, call encoding, JSON-RPC errors over HTTP, and `send()` (underfunded refused before signing; the final signature covers the exact packed UserOperation; a mismatched hash from the bundler is refused). `__pycache__` untracked and ignored, prepare.py runs with `-B`.
- [code] 44cce0f: contract tests 13 -> 25. `PQAgentBase.sol` (shared setup), `PQAgentEdge.t.sol`: factory input validation, idempotent creation, one blob per key, fuzz CREATE2 parity, fuzz degenerate floor vs a bit-by-bit reference, `blobAddress` == JS `blobAddressOf` over FFI, wrong-length signatures fail as AA24 instead of reverting, a reverting verifier means rejected, ERC-1271 no replay across accounts sharing a key, batch atomicity (failed call fails the op, bundler still paid, nonce consumed), plain transfers.
- [code] 8a4cdf0: client wrong-network handling (switch before funding, `chainChanged`, "Wrong network" header, wallet menu with Switch network/Disconnect; add-chain only for 56), import validation, offline badge after two failed refreshes, cross-tab sync, loading state in the fund dialog, Withdraw connects on demand, mainnet risk note, 3D labels without innerHTML, theme-color + noscript.
- [code] 65032f1: `--help` for `deploy.mjs` and `e2e.mjs`.
- [code] c8778c3: mobile layout (activity rows, header, no-WebGL notice) at 390 px.
- [code] c13a0fd: three.js split into its own chunk via dynamic import; main bundle 833 KB -> 255 KB; a failed chunk load falls back to the no-WebGL view.
- [code] 99ce96b: import is all-or-nothing; keys of agents another tab forgot are zeroed.

- [docs] 12-15: README summaries in Japanese, Korean and Spanish (same scope as zh-CN; every language
  links to the others). `scripts/check-links.mjs` (`npm run check:links`): relative links and GitHub
  heading anchors in tracked Markdown, `--external` fetches URLs; currently 0 broken across 20 files and
  23 URLs. Backlog pruned of items already done (sites, Withdraw deposit 12b16bc, Web Worker 3c5185e).

- [server] 12-15 (lane handed over by the owner session): `GET /metrics` (Prometheus text) with
  JSON-RPC calls by method and result, UserOperations submitted and rejected by error code, 429s by
  bucket, bundler balance, block, chain up, in-flight ops, agents and stored ops by state. It shares
  /healthz's rate limit and 5 s chain cache. JSONL store compacts on start when a log has >= 2 lines
  per record and >= 1,000 lines (temp file + fsync + rename). 65/65 JS tests; live smoke with an
  unreachable RPC: /metrics 200, chain_up 0.
- [code] 12b16bc: Withdraw returns the EntryPoint deposit too. Unused prefund is refunded to the deposit, which Withdraw never returned (~0.0001 BNB per agent at 0.05 gwei). `withdrawAll(to)` sends balance + deposit in one op (`EntryPoint.withdrawTo` from `executeBatch`); `send()` accepts `({ balance, deposit, prefund }) => calls`, re-sized with the final prefund, and carries calldata growth into preVerificationGas; `planWithdrawAll` is pure and tested.
- [code] 3c5185e: ML-DSA-44 KeyGen, blob and signing run in a Web Worker (`web/src/pq-worker.js`, `pq-client.js`), with a main-thread fallback; the wallet client awaits `blob()`/`sign()`, so Node scripts keep synchronous keys.
- [code] bf68ebe: `deploy/oracle/route.mjs` adds a hostname to an existing remotely managed Cloudflare tunnel (one ingress rule before the catch-all, every other rule kept) and upserts a proxied CNAME; dry run unless `--yes`.
- [code] This commit: `bsc/account_precompile_test.go` + `scripts/precompile-account-vector.mjs` run the compiled `PQAgentAccount` inside BSC's own EVM (`core/vm/runtime` from bsc#3917, BSC mainnet config + PtolemyPQ after Jenner) and call `validateUserOp` as EntryPoint would, with a signature from the repo's signer. The fallback verifier has no code, so acceptance can only come from 0x71.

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
- [code] `forge test` in a clean clone: 25/25 (13 + 12 edge/fuzz, 32 fuzz runs each). `npm run test:server` 60/60, `npm run test:blob` 10 keys equal, `check-abi` OK, `vite build` OK (all on main at 99ce96b's parent + rebase).
- [code] Slither 0.11 on `src/` (vendor, lib and tests filtered, informational/optimization excluded): 4 results, all by design. arbitrary-send-eth and calls-loop in `_call`/`executeBatch` (EntryPoint-only, ML-DSA signed); uninitialized-local `large` (starts at 0 on purpose; not touched because bytecode fixes the addresses); missing-zero-check on `pkBlob` (only the factory creates accounts, with the blob it just deployed).
- [code] BSC mainnet fork (publicnode, fresh keys funded with anvil_setBalance because anvil defaults carry 7702 code on BSC), server from main with the hardened bundler: `scripts/e2e.mjs` end to end (creation 6.88M/6.85M gas, payments 1.39M). Playwright with the real CSP active (wallet RPC via exposeFunction): malformed import refused, spawn, fund (wallet moved from chain 0x1 to 0x38 first), deploy, pay (payer excluded from recipients), ERC-1271 sign-and-verify returns Valid, disconnect. Export -> forget -> mixed file refused -> re-import restores the same address. Mobile 390x844: no horizontal overflow. Split bundle: scene chunk loads, agents render, no console errors.
- [code] (12-15) Account in BSC's EVM with PtolemyPQ active: valid ML-DSA-44 signature accepted through 0x71, `validateUserOp` 12,735 gas (vs ~1.3M on the Solidity path), tampered signature rejected, `precompileLive()` true. Before activation: `precompileLive()` false and the signature is refused (the code-less fallback makes `validateUserOp` revert, i.e. AA23; with a real verifier it is AA24).
- [code] (12-15) withdrawAll: 2 forge tests against EntryPoint v0.8 (deposit above and below the prefund: recipient gets exactly the plan, balance 0, only this op's unused prefund stays), 3 JS tests. Fork e2e: both agents end at 0 BNB with only the last op's unused prefund in the deposit. Playwright with the CSP on: the key worker loads, an ERC-1271 signature made in it verifies on-chain, Withdraw everything leaves the agent at 0 wei, no console errors.
- [code] (12-15) route.mjs dry run, read-only, against the live account: tunnel three-ws-origin would get `pq.three.ws -> http://pq-agents:8787` as rule 5 of 5 (catch-all last) and a proxied CNAME in zone three.ws. Nothing applied.

## Failed
- [server] First fork run used anvil key 1 as the bundler and lost 431,018,927 wei (exactly the 4 tx costs): 0x7099…79C8 carries EIP-7702 sweeper code on BSC mainnet, so EntryPoint's repayments were swept. Fork artifact, not a code bug; README now uses a fresh key (e1bfc59).
- [server] `~/pq-agent-wallets/node_modules` (shared tree) is broken: `viem` symlinks into another session's scratchpad that lacks `abitype`, so forge FFI tests fail there. Left alone; a clean `npm ci` fixes it.
- [code] Two Playwright screenshots timed out at 120 s while the machine sat at load 37-70 (other sessions' builds); the flows themselves passed, and screenshots were made non-fatal in the test harness.
- [code] (12-15) First run of the account-in-EVM test expected the pre-fork case to return 1; with no code at the fallback verifier Solidity reverts in the caller while decoding the empty return, which try/catch cannot catch. The op is refused either way; the test now asserts 'not accepted'. On a real deployment the verifier always has code.
- [code] (12-15) This Cloud Shell rebooted twice during the run and wiped /tmp, losing uncommitted work once; files are now pushed before long jobs.

## Skipped
- [docs] CODEOWNERS → single maintainer, adds nothing.
- [docs] FUNDING.yml / sponsors section → owner hasn't said the project accepts support.
- [docs] A2A agent card / MCP for this repo → the project exposes no agent endpoint or MCP server; nothing truthful to describe. (pq-agent-market has the MCP server.)
- [server] JSON logging / metrics endpoint → one small service; timestamped lines + `/healthz` are proportionate (metrics in backlog).
- [server] x402 on this server → EntryPoint already pays the bundler per op; a 402 layer adds nothing (pq-agent-market has x402).
- [server] Contract changes → owned by the contracts session; bytecode fixes the deterministic addresses.
- [code] Invariant test suite for the contracts → no mutable protocol state beyond EntryPoint's nonce/deposit; fuzz + edge tests cover the account and factory.
- [code] Initialising `large = 0` and a `pkBlob` zero-check (Slither) → would change bytecode and every deterministic address for no behaviour change.
- [code] PWA manifest → visitors don't install a funding demo; low value.

## Awaiting owner
- [docs] DONE 12-14 by the server session: site deployed and homepage set. Redeploy after site changes:
  `node scripts/build-site.mjs /tmp/pqw-site && npx wrangler pages deploy /tmp/pqw-site --project-name pq-agent-wallets --branch main`
  then `gh repo edit nirholas/pq-agent-wallets --homepage https://pq-agent-wallets.pages.dev/`.
- [docs] Upload `site/og.jpg` (now 1280×640) as the GitHub social preview (Settings → General → Social preview; there is no API for it).
- [docs] GitHub Actions are billing-locked on this account, so `.github/workflows/ci.yml` won't run until billing is fixed.
- [docs] Post the launch kit in `docs/launch/` and submit the listings it names.
- [server] Mainnet deploy, needs the funded operator key (~/.config/pq-agent-wallets/operator.env, unfunded) and your go-ahead for unaudited verifier code:
  `node scripts/deploy.mjs --network bsc-mainnet --rpc https://bsc-dataseed.bnbchain.org --key-file ~/.config/pq-agent-wallets/operator.env` (dry run prints cost), then add `--yes`, commit `deployments/bsc-mainnet.json`, then `sudo bash /opt/pq-agents/up.sh` on the Oracle VM (already sets TRUST_PROXY=cloudflare).
- [code] After the mainnet deploy, verify the three contracts on BscScan (needs an Etherscan v2 API key): `cd contracts && forge verify-contract <address> src/PQAgentFactory.sol:PQAgentFactory --chain bsc --constructor-args $(cast abi-encode 'c(address,address)' 0x4337084D9E255Ff0702461CF8895CE9E3b5Ff108 0xa3a6EA96DbD656DA696fb3cE5554066C76Cec4d0) --etherscan-api-key $ETHERSCAN_API_KEY`, and the same for `src/vendor/fireblocks/MLDSA44Verifier.sol:MLDSA44Verifier` (constructor arg: helper 0xCE015dF0E796D07A550a7d9049C1E8ACEcc4C64F). The helper is raw code and can't be source-verified; its EXTCODEHASH is pinned in the verifier.
- [code] Hosting after the mainnet deploy: on the Oracle VM `sudo bash /opt/pq-agents/up.sh`, then from a machine with the Cloudflare token: `CF_API_TOKEN=… CF_ACCOUNT_ID=… node deploy/oracle/route.mjs --tunnel three-ws-origin --hostname pq.three.ws` (dry run shows the plan), then add `--yes`. Pick another hostname if you prefer.

## Backlog
- [docs] (low/low) Run `npm run check:links` in CI once Actions billing is fixed (the script exists; markdown lint still to add).
- [code] (med/high) A live single-validator Parlia devnet from bsc#3917 for the full bundler -> EntryPoint -> 0x71 flow. The account's precompile path itself is now proven in BSC's EVM (`bsc/account_precompile_test.go`); what remains is network plumbing (system-contract genesis, validator keys), so value is lower.
- [code] (med/high) A v2 factory that skips the 4.1M-gas key blob when `0x71` is live (creation ~2.8M gas). Changes bytecode, so new addresses: only worth it after PtolemyPQ activates.
- [code] (low/med) SLH-DSA (`0x72`) once a Solidity verifier exists.

## Ideas for other repos
- [docs] Same community kit (issue forms, PR template, SUPPORT, CODE_OF_CONDUCT, GEMINI.md + Copilot + Cursor pointers to AGENTS.md, CI with SHA-pinned actions and a read-only token) is reusable as is: see 21f56d5.
- [server] `server/app.js`: TRUST_PROXY-gated client IP, bounded fixed-window limiter, CSP header set. `test/helpers.mjs`: offline fake chain for ERC-4337 bundler tests. Any bundler/relayer: refuse ops whose simulated repayment is below the tx cost. On mainnet forks, check anvil default accounts for 7702 code before using them as payees.
- [code] `test/shared-crypto.test.mjs` pattern: check a packed-bit validator against an independent BigInt reference with a seeded PRNG and threshold-biased inputs. `contracts/test/PQAgentEdge.t.sol`: cross-language parity over FFI (Solidity CREATE2 vs the JS client). Playwright wallet harness that keeps CSP on by routing EIP-1193 calls through `page.exposeFunction`.