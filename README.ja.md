# Post-Quantum Agent Wallets（AI エージェント向け耐量子ウォレット）

[English](README.md) · [简体中文](README.zh-CN.md) · **日本語** · [한국어](README.ko.md) · [Español](README.es.md)

> この文書は英語版 README の要約です。内容は[英語版](README.md)が優先されます。

**pq-agent-wallets** は、量子コンピュータでも署名を偽造できないスマートウォレットを AI エージェントに提供します。
各ウォレットは BNB Smart Chain 上の ERC-4337（EntryPoint v0.8）アカウントで、**ML-DSA-44**（FIPS 204）鍵 1 本だけで管理されます。
アカウントに ECDSA 鍵は一切ありません。

> **ステータス:** コントラクト、バンドラー、クライアントは完成しており、BSC メインネットのフォーク上でテスト済みです。
> メインネットへのデプロイは決定的で準備済みですが、まだブロードキャストしていません。
> Solidity 検証器は未監査の研究用コードです。少額の資金だけを入れてください。

## 仕組み

- BNB Chain の耐量子プリコンパイル（[BEP-736](https://github.com/bnb-chain/BEPs/blob/master/BEPs/BEP-736.md)、`0x71`）はまだメインネットで有効化されていません。
- `PQAgentAccount` は署名を検証するたびに、まず `0x71` を呼び出します。プリコンパイルが結果を返せば、その結果を使います（約 1 万 gas）。
- それまでは `0x71` が空を返すため、アカウントは Fireblocks Labs の Solidity 製 ML-DSA-44 検証器（MIT）を使います。
- どちらの経路も同じ署名形式（`publicKey ‖ signature`、3,732 バイト）を使うので、今日デプロイしたウォレットはプリコンパイル稼働後に移行なしで自動的に切り替わります。
- エージェント鍵はブラウザで 32 バイトのシードから生成され、`localStorage` に保存されます。ページはサードパーティのスクリプトを読み込みません。

## 実測 gas（BSC メインネットのフォーク、0.05 gwei）

| 操作 | Gas | BNB |
|---|---:|---:|
| エージェント作成（鍵 blob + アカウント + ML-DSA-44 検証 + 最初の呼び出し） | 6.84M | 0.00034 |
| エージェントの支払い（Solidity 検証器） | 1.39M | 0.00007 |
| プリコンパイル稼働後の ML-DSA-44 検証 | 10k | — |

## クイックスタート

Node 20.19 以上と [Foundry](https://getfoundry.sh) が必要です。

```sh
npm ci
git submodule update --init
npm test          # JS テスト + blob チェック + コントラクトテスト（実際の ML-DSA-44 署名）
npm run build     # Web クライアントをビルド
```

BSC メインネットのフォークで全体の流れを動かす手順は、英語版 README の
[Run it on a BSC mainnet fork](README.md#run-it-on-a-bsc-mainnet-fork) を参照してください。
注意: anvil のデフォルトアカウントをバンドラーに使わないでください。BSC メインネット上では EIP-7702 のスイーパーコードが設定されています。

## リンク

- Web サイト: https://pq-agent-wallets.pages.dev/
- 3D デモ（シミュレーションデータ）: 姉妹プロジェクト [Agent Market](https://pq-agent-market.pages.dev/world/)
- AI エージェント向けドキュメント: [llms.txt](llms.txt) · [AGENTS.md](AGENTS.md) · [スキル pq-agent-wallet](skills/pq-agent-wallet/SKILL.md)
- セキュリティ上の問題は非公開で報告してください: [SECURITY.md](SECURITY.md)

ライセンス: MIT。
