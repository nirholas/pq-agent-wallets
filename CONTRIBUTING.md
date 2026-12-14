# Contributing

Issues and pull requests are welcome.

1. Read [AGENTS.md](AGENTS.md) for the layout, commands and rules. They keep keys safe and
   addresses deterministic, and they apply to human contributors too.
2. Run `npm test` (server + contract tests), `npm run test:blob` and `node scripts/check-abi.mjs`
   before you open a PR.
3. Keep PRs focused, and update the README when behaviour or gas numbers change.
4. Security issues go through [SECURITY.md](SECURITY.md), not public issues.

Good first contributions: a client in another language that builds and signs PQ UserOperations,
SLH-DSA (`0x72`) support once a Solidity verifier exists, or gas work on the creation path.
