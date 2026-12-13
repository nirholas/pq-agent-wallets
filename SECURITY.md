# Security

## Status

This is research software. **Nothing here is audited.** The ML-DSA-44 Solidity verifier
(vendored from [fireblocks-labs/evm-ml-dsa-verifier](https://github.com/fireblocks-labs/evm-ml-dsa-verifier))
is unaudited, and so are this repo's account and factory contracts. Keep
wallet and channel balances small.

## Reporting a vulnerability

Please report privately through
[GitHub security advisories](https://github.com/nirholas/pq-agent-wallets/security/advisories/new).
Don't open a public issue for anything that could put funds at risk. Include the affected
file, a description of the issue, and a reproduction (a failing forge test is ideal).

## Scope

In scope: `contracts/src`, `shared/` (signing, blob preparation, UserOperations), `server/`
(bundler, RPC proxy) and the web client's key handling.

Bugs in the vendored verifier itself should also go upstream to Fireblocks Labs. Bugs in the
`0x71` precompile belong to [bnb-chain/bsc](https://github.com/bnb-chain/bsc).

## Design notes

- The account address commits to both the raw key (precompile path) and the key blob
  (Solidity path). The factory refuses degenerate keys and logs the full public key.
- A precompile verdict, once the precompile answers, is final: the account never falls back
  after a rejection.
- ERC-1271 signatures are bound to the account and the chain.
- The read RPC proxy allows read methods only. The proxy and the bundler are rate-limited per IP.
