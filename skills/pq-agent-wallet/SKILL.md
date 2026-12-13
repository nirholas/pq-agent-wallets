---
name: pq-agent-wallet
description: Create, fund and transact with a post-quantum (ML-DSA-44, FIPS 204) ERC-4337 agent wallet on BNB Smart Chain using pq-agent-wallets' JS client. Use when giving an AI agent its own quantum-safe wallet, building or signing PQ UserOperations, predicting a PQ wallet address, or debugging AA2x errors from PQAgentAccount.
---

# PQ agent wallet

The client is [shared/agent-wallet.js](../../shared/agent-wallet.js) with
[shared/pq-signer.js](../../shared/pq-signer.js). It runs unchanged in the browser and in Node.
[scripts/e2e.mjs](../../scripts/e2e.mjs) is a complete worked example.

## Steps

```js
import { agentKeyFromSeed, newAgentSeed } from "./shared/pq-signer.js";
import { jsonRpc, openAgentWallet, saltFor } from "./shared/agent-wallet.js";

const seed = newAgentSeed();                 // keep this secret; it IS the wallet
const key = agentKeyFromSeed(seed);
const wallet = await openAgentWallet({
  client,                                    // viem public client for the chain
  bundler: jsonRpc(`${app}/bundler`),        // this repo's server, or any v0.8 bundler that accepts it
  deployment,                                // deployments/<network>.json
  key, salt: saltFor(name, seed), name,
});
// 1. Fund wallet.address with BNB (it can receive before it is deployed).
// 2. The first send deploys the key blob and the account, then makes the calls.
const r = await wallet.send([{ to, value }]);   // more calls in the array = executeBatch
```

## Rules

- Store the 32-byte seed securely. Losing it loses the wallet, and anyone holding it controls
  the wallet. Never log it or commit it.
- Fund the wallet before the first send: the creation UserOperation costs about 6.84M gas and a
  later one about 1.39M (Solidity path).
- Signatures are `publicKey || signature` (3,732 bytes), pure ML-DSA-44 over a 32-byte message.
  Don't hand-roll them: use `key.sign` from `pq-signer.js`.
- Errors: AA21/AA23 means not enough BNB for the prefund, AA24 means the ML-DSA-44 signature
  was rejected, AA25 means a nonce conflict (retry).
- Mainnet moves real money and the verifier is unaudited. Keep balances small, and only touch
  mainnet when the user asked for it.
