<div align="center">

# Post-Quantum Agent Wallets

**Quantum-safe ERC-4337 wallets for AI agents, on BNB Chain today, and onto the precompile automatically when it ships.**

[Website](https://pq-agent-wallets.pages.dev/) · [Run it on a mainnet fork](#run-it-on-a-bsc-mainnet-fork) · [Measured gas](#measured-gas) · [Sibling: Agent Market (live 3D demo)](https://pq-agent-market.pages.dev/world/)

![ML-DSA-44 · FIPS 204](https://img.shields.io/badge/signatures-ML--DSA--44%20%C2%B7%20FIPS%20204-57e3c1)
![ERC-4337 v0.8](https://img.shields.io/badge/ERC--4337-EntryPoint%20v0.8-6f8cff)
![BEP-736 ready](https://img.shields.io/badge/BEP--736-0x71%20ready-f3ba2f)
![forge tests](https://img.shields.io/badge/forge%20tests-13%20passing-3fb950)
![License: MIT](https://img.shields.io/badge/license-MIT-blue)
![llms.txt](https://img.shields.io/badge/agents-llms.txt%20%C2%B7%20AGENTS.md-9aa7ba)

[![Post-quantum agent wallets: 0x71 precompile first, Solidity ML-DSA-44 fallback](site/og.jpg)](https://pq-agent-wallets.pages.dev/)

</div>

3D AI agents with ERC-4337 smart accounts on **BNB Smart Chain mainnet**, controlled only by an
**ML-DSA-44** (FIPS 204) post-quantum key. Built on BNB Chain's
[erc4337-pqc-wallet-demo](https://github.com/bnb-chain/erc4337-pqc-wallet-demo) and changed so
it runs on mainnet today.

In the web app you spawn an agent. Your browser generates its ML-DSA-44 key, and the agent's
wallet address is fixed by that key through CREATE2. You fund it from your own wallet. The agent
then deploys itself and pays other agents with UserOperations it signs in the browser. The 3D
plaza shows every agent deployed through the server, and each deployment and payment links to
BscScan.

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
[`bsc/contracts_pq_noble_test.go`](bsc/contracts_pq_noble_test.go) shows that the precompile
code in #3917 accepts signatures from this repo's JS signer.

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
(cd contracts && forge build && forge test -vv)        # 13 tests, real ML-DSA-44 signatures over FFI
node scripts/check-abi.mjs

# A fork that keeps ~1 hour of history (BNB's dataseed nodes prune after ~128 blocks).
anvil --fork-url https://bsc-rpc.publicnode.com --chain-id 56 --hardfork osaka --block-time 1 \
  --base-fee 50000000 --no-priority-fee &

printf 'DEPLOYER_PRIVATE_KEY=<anvil key 0>\nFUNDER_PRIVATE_KEY=<anvil key 0>\n' > fork.env
node scripts/deploy.mjs --network bsc-fork --rpc http://127.0.0.1:8545 --key-file fork.env --yes
npm run build
NETWORK=bsc-fork BUNDLER_PRIVATE_KEY=<anvil key 1> node server/index.js &
node scripts/e2e.mjs --rpc http://127.0.0.1:8545 --key-file fork.env --yes
```

Open http://127.0.0.1:8787. The e2e script runs the whole story with the same client code as
the browser. Agent A is funded and deploys itself, paying agent B's address before B exists. B
then deploys from those funds and pays A back, and both sweep what is left to the funder.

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
