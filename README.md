<div align="center">

# Post-Quantum Agent Wallets

**Quantum-safe ERC-4337 wallets for AI agents, on BNB Chain today, and onto the precompile automatically when it ships.**

[Website](https://pq-agent-wallets.pages.dev/) · [Run it on a mainnet fork](#run-it-on-a-bsc-mainnet-fork) · [Measured gas](#measured-gas) · [Sibling: Agent Market (live 3D demo)](https://pq-agent-market.pages.dev/world/)

![ML-DSA-44 · FIPS 204](https://img.shields.io/badge/signatures-ML--DSA--44%20%C2%B7%20FIPS%20204-57e3c1)
![ERC-4337 v0.8](https://img.shields.io/badge/ERC--4337-EntryPoint%20v0.8-6f8cff)
![BEP-736 ready](https://img.shields.io/badge/BEP--736-0x71%20ready-f3ba2f)
![tests](https://img.shields.io/badge/tests-forge%20%2B%20node%3Atest-3fb950)
![License: MIT](https://img.shields.io/badge/license-MIT-blue)
![llms.txt](https://img.shields.io/badge/agents-llms.txt%20%C2%B7%20AGENTS.md-9aa7ba)

[![Post-quantum agent wallets: 0x71 precompile first, Solidity ML-DSA-44 fallback](site/og.jpg)](https://pq-agent-wallets.pages.dev/)


**English** · [简体中文](README.zh-CN.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Español](README.es.md)

</div>

**pq-agent-wallets** gives AI agents their own smart wallets that a quantum computer can't
forge signatures for. Each wallet is an ERC-4337 (EntryPoint v0.8) account on BNB Smart Chain,
controlled only by an **ML-DSA-44** (FIPS 204) key, with no ECDSA key anywhere. It is for
developers building autonomous agents that hold and move funds, and for anyone who wants to see
post-quantum account abstraction work on BNB Chain before the chain's own PQ precompile ships.

It started from BNB Chain's [erc4337-pqc-wallet-demo](https://github.com/bnb-chain/erc4337-pqc-wallet-demo)
and was changed so it doesn't depend on that precompile. Signatures verify in Solidity today, and
the same wallets switch to the 10,000-gas `0x71` precompile by themselves once it goes live.

In the web app you spawn an agent. Your browser generates its ML-DSA-44 key, and the agent's
wallet address is fixed by that key through CREATE2. You fund it from your own wallet. The agent
then deploys itself and pays other agents with UserOperations it signs in the browser. The 3D
plaza shows every agent deployed through the server, and each deployment and payment links to
BscScan.

> **Status:** contracts, bundler and client are complete and tested on a fork of BSC mainnet.
> The mainnet deployment is deterministic and ready, but not broadcast yet. The Solidity
> verifier is unaudited research code.

**Contents:** [How it works](#how-it-works) · [Why this?](#why-this) ·
[Why not BNB's precompile](#why-not-bnbs-precompile-and-how-this-switches-to-it) ·
[Measured gas](#measured-gas) · [Layout](#layout) · [The bundler](#the-bundler) ·
[Run it](#run-it-on-a-bsc-mainnet-fork) · [Configuration](#configuration) · [Use it from code](#use-it-from-code) ·
[Mainnet](#mainnet) · [Security](#security-notes) · [Troubleshooting](#troubleshooting) ·
[FAQ](#faq) · [Roadmap](#roadmap) · [For AI agents](#for-ai-agents)

## How it works

```mermaid
flowchart LR
  B["Browser<br/>ML-DSA-44 key from a 32-byte seed<br/>(localStorage)"] -- "UserOperation<br/>publicKey ‖ signature" --> S["Bundler<br/>server/bundler.js<br/>eth_simulateV1 first"]
  S -- handleOps --> E["EntryPoint v0.8"]
  E -- "first op: createAccount" --> F["PQAgentFactory<br/>key blob + account<br/>(CREATE2)"]
  E -- validateUserOp --> A["PQAgentAccount"]
  A -- "1. STATICCALL" --> P["0x71 precompile<br/>(BEP-736, when live)"]
  A -- "2. if 0x71 is empty" --> V["MLDSA44Verifier<br/>(Solidity, Fireblocks)"]
  V -. reads .-> K["Key blob<br/>data contract"]
```

## Why this?

| | pq-agent-wallets | BNB's [erc4337-pqc-wallet-demo](https://github.com/bnb-chain/erc4337-pqc-wallet-demo) | A standard ECDSA smart account |
|---|---|---|---|
| Signature scheme | ML-DSA-44 (FIPS 204) | ML-DSA-44 and SLH-DSA | ECDSA (secp256k1) |
| Works on BSC mainnet today | Yes, through the Solidity verifier | Not until the `0x71`/`0x72` precompiles activate | Yes |
| Uses the precompile when it ships | Yes, automatically and with no migration | Yes, it requires it | n/a |
| Quantum-resistant signatures | Yes | Yes | No |
| Gas per signature check | ~1.2M now, 10k with the precompile | precompile cost | a few thousand |
| Comes with a bundler and an agent client | Yes | see its repo | depends on the stack |

The trade-off is gas: verifying ML-DSA-44 in plain EVM code costs about 1.2M gas until the
precompile is live. At BSC's 0.05 gwei that is about 0.00006 BNB per signature check.

## Why not BNB's precompile, and how this switches to it

BNB's demo verifies signatures with the PtolemyPQ precompiles `0x71` (ML-DSA-44) and `0x72`
(SLH-DSA), from [BEP-736](https://github.com/bnb-chain/BEPs/blob/master/BEPs/BEP-736.md) /
[bnb-chain/bsc#3917](https://github.com/bnb-chain/bsc/pull/3917). That PR is open, and on mainnet
an `eth_call` to `0x71` returns empty data. An account that only trusts the precompile would
reject every signature.

`PQAgentAccount` tries both paths on every check:

1. It calls `0x71`. Once PtolemyPQ is live, the precompile returns a 32-byte verdict, and that
   verdict is final.
2. Until then `0x71` is an empty account and returns nothing. The account falls back to the
   vendored [fireblocks-labs/evm-ml-dsa-verifier](https://github.com/fireblocks-labs/evm-ml-dsa-verifier)
   (MIT), which reads the agent's prepared key from a per-agent data contract.

Both paths verify pure ML-DSA-44 with an empty context over the same 32-byte message, so one
signature format (`publicKey || signature`, 3,732 bytes) works before and after the fork.
Wallets deployed today move to the 10,000-gas precompile automatically, with no migration.
Two Go tests check this against the precompile code in #3917:

- [`bsc/contracts_pq_noble_test.go`](bsc/contracts_pq_noble_test.go): the `0x71` precompile accepts
  signatures from this repo's JS signer.
- [`bsc/account_precompile_test.go`](bsc/account_precompile_test.go): the compiled `PQAgentAccount`
  runs inside BSC's own EVM with PtolemyPQ active. A UserOperation is accepted through `0x71`, with
  `validateUserOp` at **12,735 gas** (against ~1.3M on the Solidity path), and a tampered signature is
  rejected.

```sh
(cd contracts && forge build) && node scripts/precompile-account-vector.mjs > /tmp/v.json
# copy bsc/account_precompile_test.go into a bsc#3917 checkout's core/vm/runtime/, then there:
PQ_ACCOUNT_VECTOR=/tmp/v.json go test ./core/vm/runtime -run TestPQAgentAccountPrecompilePath -v
```

## Measured gas

Measured on a fork of BSC mainnet against the canonical EntryPoint v0.8
(`0x4337084D9E255Ff0702461CF8895CE9E3b5Ff108`). Costs use mainnet's 0.05 gwei.

| Action | Gas | BNB at 0.05 gwei |
|---|---:|---:|
| One-time deploy: Keccak helper, verifier, factory | 11.25M | 0.00056 |
| Agent creation UserOperation: key blob + account + ML-DSA-44 check + first call | 6.84M | 0.00034 |
| Agent payment UserOperation (Solidity verifier) | 1.39M | 0.00007 |
| ML-DSA-44 check once PtolemyPQ is live | 10k (precompile) | — |
| ERC-1271 signature check (`isValidSignature`, `eth_call`) | ~1.2M | free |

## Layout

| Path | What |
|---|---|
| `contracts/src/PQAgentAccount.sol` | the account: precompile first, Solidity verifier fallback, `execute`, `executeBatch`, ERC-1271 |
| `contracts/src/PQAgentFactory.sol` | deploys an agent's key blob and account in its creation UserOperation; refuses degenerate keys |
| `contracts/src/vendor/fireblocks` | the ML-DSA-44 verifier, pinned to `UPSTREAM_COMMIT` |
| `shared/pq-signer.js` | ML-DSA-44 keys from a 32-byte FIPS 204 seed, signing |
| `shared/mldsa-blob.js` | the verifier's key blob, byte for byte equal to Fireblocks' `prepare.py` |
| `shared/agent-wallet.js` | address prediction, UserOperations, submission (used by the browser and the scripts) |
| `server/` | the bundler, a read-only RPC proxy, the agent index and the static app |
| `web/` | the three.js client |
| `scripts/` | deploy, end-to-end run, blob and ABI checks |
| `deploy/oracle/up.sh` | builds and runs the container behind a Cloudflare tunnel |

## The bundler

`server/bundler.js` is a small ERC-4337 v0.8 bundler. It accepts only accounts from this
deployment's factory and bundles one UserOperation per transaction. It never signs a transaction
it has not first run through `eth_simulateV1` against the live chain: the simulation returns
the UserOperation's own events, so an inner call that would revert is refused before it costs
anyone gas. It implements `eth_chainId`, `eth_supportedEntryPoints`,
`eth_estimateUserOperationGas`, `eth_sendUserOperation`, `eth_getUserOperationReceipt` and
`eth_getUserOperationByHash`. BNB Chain's own RPC nodes (`bsc-dataseed*.bnbchain.org`) support
`eth_simulateV1` and state overrides but not `eth_getLogs`, so the agent index is built from the
receipts of UserOperations this server bundles. No log scanning is needed.

## Run it on a BSC mainnet fork

Needs Node 20.19+ and [Foundry](https://getfoundry.sh).

```sh
npm ci
git submodule update --init
npm run test:server                                    # offline JS tests: server, bundler, signer, blob, wallet client
(cd contracts && forge build && forge test -vv)        # contract, fuzz and cross-language tests, real ML-DSA-44 over FFI
node scripts/check-abi.mjs

# A fork that keeps ~1 hour of history (BNB's dataseed nodes prune after ~128 blocks).
anvil --fork-url https://bsc-rpc.publicnode.com --chain-id 56 --hardfork osaka --block-time 1 \
  --base-fee 50000000 --no-priority-fee &

printf 'DEPLOYER_PRIVATE_KEY=<anvil key 0>\nFUNDER_PRIVATE_KEY=<anvil key 0>\n' > fork.env
node scripts/deploy.mjs --network bsc-fork --rpc http://127.0.0.1:8545 --key-file fork.env --yes
npm run build

# A fresh bundler key (see the note below), funded with 10 BNB on the fork.
BUNDLER_KEY=0x$(openssl rand -hex 32)
cast rpc anvil_setBalance $(cast wallet address $BUNDLER_KEY) 0x8AC7230489E80000 --rpc-url http://127.0.0.1:8545
NETWORK=bsc-fork BUNDLER_PRIVATE_KEY=$BUNDLER_KEY node server/index.js &
node scripts/e2e.mjs --rpc http://127.0.0.1:8545 --key-file fork.env --yes
```

`node scripts/deploy.mjs --help` and `node scripts/e2e.mjs --help` list every option.

> **Don't use anvil's default accounts as the bundler on a mainnet fork.** Their keys are public,
> so on BSC mainnet accounts 0 and 1 (`0xf39F…2266`, `0x7099…79C8`) carry EIP-7702 delegation
> code that sweeps incoming funds. On the fork, every EntryPoint repayment to such a bundler is
> swept away. Account 0 is fine as the deployer and e2e funder, which only send.

Open http://127.0.0.1:8787. The e2e script runs the whole story with the same client code as
the browser. Agent A is funded and deploys itself, paying agent B's address before B exists. B
then deploys from those funds and pays A back, and both sweep what is left to the funder.

## Configuration

The server reads its settings from the environment; [`.env.example`](.env.example) lists them
all. It fails fast on a missing or malformed value.

| Env | Default | Meaning |
|---|---|---|
| `BUNDLER_PRIVATE_KEY` | required | bundler/executor key; pays gas up front and is repaid by EntryPoint |
| `NETWORK` | `bsc-mainnet` | loads `deployments/<NETWORK>.json` |
| `BSC_RPC_URLS` | from the deployment file | comma-separated RPC URLs; the bundler needs `eth_simulateV1` |
| `TRUST_PROXY` | unset | `cloudflare` or `xff`, only when a proxy you control sets the client-IP header |
| `PORT` / `HOST` | `8787` / `0.0.0.0` | listen address |
| `DATA_DIR` / `STATIC_DIR` | `./data` / `./web/dist` | agent index and the built web app |
| `RPC_RATE` / `ESTIMATE_RATE` / `SEND_RATE` / `HEALTH_RATE` | 600 / 30 / 12 / 30 | requests per minute per client IP |

## Use it from code

The client in `shared/` runs unchanged in the browser and in Node. [`scripts/e2e.mjs`](scripts/e2e.mjs)
is a complete worked example, and [`skills/pq-agent-wallet`](skills/pq-agent-wallet/SKILL.md)
walks an AI agent through the same steps.

```js
import { agentKeyFromSeed, newAgentSeed } from "./shared/pq-signer.js";
import { jsonRpc, openAgentWallet, saltFor } from "./shared/agent-wallet.js";

const seed = newAgentSeed();                    // 32-byte FIPS 204 seed: this IS the wallet, keep it secret
const key = agentKeyFromSeed(seed);             // ML-DSA-44 key pair
const agent = await openAgentWallet({
  client,                                       // a viem public client for the chain
  bundler: jsonRpc("http://127.0.0.1:8787/bundler"),
  deployment,                                   // deployments/<network>.json
  key, salt: saltFor("Atlas", seed), name: "Atlas",
});
console.log(agent.address);                     // fund this address first (it can receive before it exists)
await agent.send([{ to: friend, value: 10n ** 15n }]);   // first send deploys the wallet; more calls = executeBatch
```

## Mainnet

The deploy is deterministic: CREATE2 through `0x4e59b44847b379578588920cA78FbF26c0B4956C` with
salt `0x…7071`, so the addresses depend only on the bytecode. `scripts/deploy.mjs` prints the
addresses and the cost, and broadcasts only with `--yes`. `deployments/bsc-mainnet.json`
records the result, and the server reads it.

## Security notes

- **The Solidity verifier is unaudited research code.** Keep agent balances small. Once
  PtolemyPQ activates, the precompile (part of the BSC client) takes over.
- Agent keys are 32-byte FIPS 204 seeds kept in the browser's `localStorage`. The page loads no
  third-party scripts. Export a key to keep a copy; clearing site data without one loses the
  wallet.
- The factory refuses degenerate public keys with the centred-lift floor from the verifier's
  `docs/SAFETY.md` §3.1 (2)(i). Keys come only from `keygen(seed)`, which is the complete
  criterion (ii). The full public key is logged in `AgentDeployed`, so anyone can check that an
  agent's key blob equals `prepare(publicKey)`.
- An account address commits to both the raw key (precompile path) and the key blob (Solidity
  path).
- ERC-1271 signatures are bound to the account and the chain, so they cannot be replayed on
  another account that shares the key.
- The read RPC proxy allows read methods only and is rate-limited per IP, and so is the bundler.

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| `AA21` / `AA23 … PrefundFailed` | The agent's wallet doesn't hold enough BNB for its gas prefund. A creation op needs about 6.84M gas worth; fund the predicted address and retry. |
| `AA24` | The ML-DSA-44 signature was rejected on-chain: wrong key for this account, or a tampered op. |
| `AA25` | Another UserOperation from the same agent landed first (nonce conflict). Retry. |
| `Rate limit reached` | The server limits RPC, estimate, send and health calls per IP per minute (`RPC_RATE`, `ESTIMATE_RATE`, `SEND_RATE`, `HEALTH_RATE`). Behind a proxy, set `TRUST_PROXY` so the limits apply per real client. |
| Fork errors such as `missing trie node` | BNB's dataseed nodes prune after ~128 blocks. Fork from `https://bsc-rpc.publicnode.com`. |
| `forge test` fails in the FFI step | The tests sign through `node contracts/test/ffi/pq.mjs`: run `npm ci` at the repo root first. |
| The header says **Wrong network** | Click your connected address to open the wallet menu and switch to BNB Smart Chain. Funding switches it for you before sending. |
| An **offline** badge appears | Two refreshes in a row failed. Check the server and your connection; the page announces when it recovers. |
| The page says it can't reach the agent server | `/api/config` didn't answer. Start `server/index.js` (or check the Vite proxy's `API_ORIGIN`). |

## FAQ

**Why would an AI agent need a post-quantum wallet?** Agents hold funds and sign for themselves,
often for a long time and without a human watching. A large enough quantum computer could forge
ECDSA signatures from a public key, and every wallet that has sent a transaction has exposed its
public key. ML-DSA-44 is NIST's standardised lattice signature (FIPS 204).

**Does it work without the BEP-736 precompile?** Yes. When `0x71` returns nothing, the account
verifies with the Solidity ML-DSA-44 verifier, which runs under mainnet's EVM today.

**What happens when the precompile goes live?** Nothing you need to do. The account calls `0x71`
first on every check; once it returns a verdict, that verdict is used and costs about 10k gas.

**Where are the keys?** In your browser's `localStorage`, as 32-byte seeds. The page loads no
third-party scripts. Export a key to keep a copy.

**Does it support SLH-DSA (`0x72`)?** Not yet. There is no Solidity SLH-DSA verifier to fall back on.

**Is it audited?** No. Keep balances small.

## Roadmap

- [x] ML-DSA-44 account with precompile-first, Solidity-fallback verification
- [x] Factory with CREATE2 key blob + account and the degenerate-key floor
- [x] Focused ERC-4337 v0.8 bundler with `eth_simulateV1`
- [x] Browser client and end-to-end script on a BSC mainnet fork
- [ ] Mainnet deployment and a public hosted app
- [ ] Independent audit of the account, factory and verifier integration
- [ ] SLH-DSA once a verifier exists
- [ ] Packaged client (`npm`) for agent frameworks

## For AI agents

- [`llms.txt`](llms.txt) ([on the site](https://pq-agent-wallets.pages.dev/llms.txt)) is a map of the project, and
  [`llms-full.txt`](https://pq-agent-wallets.pages.dev/llms-full.txt) has the full docs in one file.
- [`AGENTS.md`](AGENTS.md) has the commands and the safety rules for coding agents (`CLAUDE.md` imports it).
- [`skills/pq-agent-wallet`](skills/pq-agent-wallet/SKILL.md) is an agent skill for creating, funding and
  transacting with a PQ agent wallet from code. It is linked from `.claude/skills` and `.agents/skills`.

## Contributing

Issues and PRs are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md). Report vulnerabilities privately as described in
[SECURITY.md](SECURITY.md). If this is useful to you, a ⭐ helps other people find it.

## Licence

MIT. The vendored verifier keeps its MIT licence in `contracts/src/vendor/fireblocks/LICENSE`.
