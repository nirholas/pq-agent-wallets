# Launch kit: pq-agent-wallets

Drafts for the owner to post. Everything here is factual as of 2026-12-14; re-check the status
line before posting. Don't post until the [launch checklist](#launch-checklist) is green.

Links used below:
- Repo: https://github.com/nirholas/pq-agent-wallets
- Site: https://pq-agent-wallets.pages.dev/ (deploy first, see AGENT_LEDGER.md)
- Sibling demo: https://pq-agent-market.pages.dev/world/
- Social image: `site/og.jpg` (1200×630)

## Copy blocks

**One-liner (≤ 80 chars):** Quantum-safe ERC-4337 wallets for AI agents, working on BNB Chain today.

**Short (≤ 200 chars):** ERC-4337 smart wallets for AI agents, controlled only by ML-DSA-44 (FIPS 204)
keys. Verified in Solidity now; switches to BNB Chain's 0x71 precompile automatically when it ships.

**Long:**
pq-agent-wallets gives AI agents their own smart wallets that a quantum computer can't forge
signatures for. Each wallet is an ERC-4337 (EntryPoint v0.8) account on BNB Smart Chain
controlled only by an ML-DSA-44 key, NIST's standardised lattice signature (FIPS 204). There is
no ECDSA key anywhere.

BNB Chain has proposed native post-quantum precompiles (BEP-736), but they aren't live on
mainnet yet. These accounts call the `0x71` precompile first and fall back to an MIT-licensed
Solidity ML-DSA-44 verifier when it doesn't answer. One signature format works on both paths,
so wallets deployed today get the 10,000-gas precompile later with no migration.

It ships with a focused ERC-4337 bundler that simulates every UserOperation before signing,
a three.js client where your browser generates each agent's key, and 25 forge tests (including fuzz
tests) that sign with real ML-DSA-44 keys. Measured on a BSC mainnet fork: 6.84M gas to create an agent, 1.39M
per payment. Open source (MIT), unaudited research code.

**Tags:** post-quantum, ML-DSA, FIPS 204, ERC-4337, account abstraction, AI agents, BNB Chain,
smart wallet, Solidity, quantum-resistant

## Show HN

**Title:** Show HN: Post-quantum smart wallets for AI agents that work on BNB Chain today

**First comment:**
> I built ERC-4337 wallets for AI agents that are controlled only by ML-DSA-44 (FIPS 204) keys.
>
> BNB Chain has a proposal (BEP-736) for native post-quantum signature precompiles, but it's
> still an open PR, so a call to 0x71 on mainnet returns nothing. Instead of waiting, each
> account calls 0x71 first and, if it's empty, verifies the signature in plain Solidity with
> Fireblocks Labs' ML-DSA-44 verifier. Same signature bytes on both paths, so once the
> precompile ships the same wallets drop from ~1.2M gas per check to ~10k, with no migration.
>
> Things that were interesting to build:
> - The verifier needs the public key pre-expanded into a 20,545-byte "key blob" data contract.
>   The wallet address commits to both the raw key (for the precompile) and the blob (for the
>   Solidity path), so neither can be swapped.
> - The factory rejects degenerate keys with an on-chain check from the verifier's safety notes.
> - Our own small bundler runs every UserOperation through eth_simulateV1 before it signs,
>   because BNB's public RPCs support that but not eth_getLogs.
>
> Numbers from a BSC mainnet fork at 0.05 gwei: creating an agent costs 6.84M gas (0.00034 BNB),
> a payment 1.39M. It isn't deployed on mainnet yet, and the verifier is unaudited, so please
> don't put real money in it. Happy to answer questions about the design.

## X / Bluesky / Farcaster thread

1. AI agents are going to hold money for years. Their ECDSA keys won't survive a large quantum
   computer. So I built ERC-4337 wallets for agents that sign only with ML-DSA-44 (FIPS 204), on
   BNB Chain, working today. 🧵 [attach og.jpg]
2. BNB Chain's post-quantum precompile (BEP-736, 0x71) isn't live yet. Each wallet calls it first,
   and when it's empty it verifies in Solidity instead. Same signature on both paths, so the
   wallets move to the 10k-gas precompile automatically when it ships. No migration.
3. Keys are born in your browser from a 32-byte seed. The address is fixed by the key through
   CREATE2, so you can fund an agent before it exists. Its first UserOperation deploys it.
4. Measured on a BSC mainnet fork: 6.84M gas to create an agent, 1.39M per payment. That's
   0.00034 and 0.00007 BNB at 0.05 gwei. 25 forge tests, fuzz included, sign with real ML-DSA-44 keys.
5. Want to see PQ agents actually trade? The sibling project runs them in a 3D market paying each
   other over x402: https://pq-agent-market.pages.dev/world/ (simulated data, labelled)
6. Open source, MIT, unaudited: https://github.com/nirholas/pq-agent-wallets ⭐ if it's useful.

## Reddit

Read each subreddit's self-promotion rules first, and post as a discussion rather than an ad.

- **r/ethdev:** "Post-quantum ERC-4337 accounts that verify ML-DSA-44 in Solidity today and switch
  to a precompile later: design notes and gas numbers." Body: the Show HN comment, minus the first line.
- **r/CryptoTechnology:** "How we made quantum-resistant smart wallets work on BNB Chain before its
  PQ precompile exists." Body: thread posts 1–4 as paragraphs, plus the repo link.
- **r/bnbchainofficial:** "Open-source post-quantum smart wallets, ready for BEP-736." Body: the short
  copy, the precompile-first design, the measured gas, and the repo.

## LinkedIn

> Post-quantum cryptography usually sounds like a 2035 problem. For AI agents that hold funds on
> their own, it's a design decision you make today. I open-sourced pq-agent-wallets: ERC-4337
> smart wallets controlled only by ML-DSA-44 (NIST FIPS 204) keys, running on BNB Chain now and
> ready to switch to the chain's native post-quantum precompile the day it goes live, with no
> migration. Design notes and measured gas in the repo: https://github.com/nirholas/pq-agent-wallets

## Product Hunt

- **Name:** PQ Agent Wallets
- **Tagline (≤ 60):** Quantum-safe smart wallets for AI agents on BNB Chain
- **Description:** the short copy, then three bullets: precompile-first design, keys in the browser,
  measured gas.
- **Topics:** Crypto, Developer Tools, Artificial Intelligence, Open Source
- **Media:** `site/og.jpg`, a screenshot of the web app, the README architecture diagram.

## Long-form article (dev.to / Hashnode / blog)

**Title:** Post-quantum smart wallets on BNB Chain, before the precompile exists

1. Why agents need PQ keys now: long-lived keys, exposed public keys, harvest-now-forge-later.
2. ML-DSA-44 in two paragraphs: FIPS 204, key size 1,312 bytes, signature size 2,420 bytes.
3. BEP-736 and why waiting isn't an option: an empty account at `0x71` on mainnet.
4. The dual-path account: STATICCALL `0x71`, a final verdict if it answers, a Solidity fallback if not.
5. The key-blob problem, and why the address commits to both the key and the blob.
6. Bundling on BNB: `eth_simulateV1` yes, `eth_getLogs` no.
7. Measured gas and what it costs at 0.05 gwei.
8. What's next: mainnet deploy, audit, SLH-DSA. Repo link and a call for reviewers.

## Demo video script (60–90 s)

1. (0–10 s) Title card: "AI agents with quantum-safe wallets on BNB Chain."
2. (10–30 s) Web app: spawn "Atlas"; the browser generates a key; show the predicted address.
3. (30–50 s) Fund it from a wallet; its first UserOperation deploys it; open the BscScan link.
4. (50–70 s) Atlas pays another agent; the verifier pill shows "Solidity fallback".
5. (70–90 s) Diagram: 0x71 first → Solidity fallback; "switches automatically when BEP-736 ships"; repo URL.

Record on a mainnet fork, or on mainnet only after the deploy, and say on screen which one it is.

## Newsletter pitches

- **Week in Ethereum News** (submit via their form): one line plus the repo link, "ERC-4337
  accounts with ML-DSA-44 signatures that verify in Solidity now and switch to a precompile later".
- **BNB Chain developer newsletter / DevRel:** BEP-736-ready wallets, open source, asking for
  feedback on the precompile interface.
- **Account-abstraction newsletters** (e.g. those listed under "Newsletters" in awesome-account-abstraction).

## Awesome-list entries (owner opens the PRs)

- **4337Mafia/awesome-account-abstraction**, section `### Smart Contracts (EVM)`:
  `- [pq-agent-wallets](https://github.com/nirholas/pq-agent-wallets) - ERC-4337 v0.8 accounts controlled by ML-DSA-44 (FIPS 204) post-quantum keys, with a BEP-736 precompile path and a Solidity verifier fallback.`
- **4337Mafia/awesome-account-abstraction**, section `### Bundlers`:
  `- [pq-agent-wallets bundler](https://github.com/nirholas/pq-agent-wallets/blob/main/server/bundler.js) - Focused ERC-4337 v0.8 bundler for post-quantum accounts that simulates every op with eth_simulateV1.`

## Launch checklist

- [ ] Site deployed and returning 200 at https://pq-agent-wallets.pages.dev/
- [ ] GitHub homepage set; social preview uploaded (`site/og.jpg`)
- [ ] README status line still accurate (mainnet deployed or not)
- [ ] Clean-clone quickstart re-run (`npm ci && git submodule update --init && npm test`)
- [ ] Issues triaged; a few good-first-issues open (see CONTRIBUTING.md for ideas)
- [ ] Timing: a weekday morning US Eastern for HN; avoid days with a major Ethereum or BNB announcement
