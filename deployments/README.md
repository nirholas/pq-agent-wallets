# deployments/

One JSON file per network, read by the server at start (`NETWORK=<name>` loads
`deployments/<name>.json`). `scripts/deploy.mjs` writes them.

| File | Tracked | Notes |
|---|---|---|
| `bsc-mainnet.json` | yes, once deployed | Mainnet is not deployed yet, so the server refuses to start with `NETWORK=bsc-mainnet` until this file exists. |
| `bsc-fork.json` | no (gitignored) | Written when you deploy to a local anvil fork; addresses match mainnet because the deploy is deterministic. |

Fields: `chainId`, `chainName`, `explorer`, `rpcUrls`, `entryPoint`, `create2Deployer`, `salt`,
`f1600Helper`, `verifier`, `factory`, `deployBlock`.
