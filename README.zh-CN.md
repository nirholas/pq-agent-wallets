# Post-Quantum Agent Wallets（后量子 AI 代理钱包）

[English](README.md) · **简体中文** · [日本語](README.ja.md) · [한국어](README.ko.md) · [Español](README.es.md)

> 本文是英文 README 的摘要。内容以[英文版](README.md)为准。

**pq-agent-wallets** 为 AI 代理提供量子计算机无法伪造签名的智能钱包。每个钱包都是 BNB Smart Chain
上的 ERC-4337（EntryPoint v0.8）账户，只由一把 **ML-DSA-44**（FIPS 204）密钥控制，账户中没有任何 ECDSA 密钥。

> **状态：** 合约、bundler 和客户端已完成，并在 BSC 主网分叉上测试通过。主网部署是确定性的、已准备好，但尚未广播。
> Solidity 验证器是未经审计的研究代码，请只放少量资金。

## 工作原理

- BNB Chain 的后量子预编译（[BEP-736](https://github.com/bnb-chain/BEPs/blob/master/BEPs/BEP-736.md)，`0x71`）尚未在主网激活。
- `PQAgentAccount` 每次验签都先调用 `0x71`；预编译一旦返回结果，即以其为准（约 1 万 gas）。
- 在此之前 `0x71` 返回空，账户会改用 Fireblocks Labs 的 Solidity ML-DSA-44 验证器（MIT）。
- 两条路径使用同一种签名格式（`publicKey ‖ signature`，3,732 字节），所以今天部署的钱包在预编译上线后会自动切换，无需迁移。
- 代理密钥在浏览器中由 32 字节种子生成，保存在 `localStorage`；页面不加载任何第三方脚本。

## 实测 gas（BSC 主网分叉，0.05 gwei）

| 操作 | Gas | BNB |
|---|---:|---:|
| 创建代理（密钥 blob + 账户 + ML-DSA-44 验签 + 首次调用） | 6.84M | 0.00034 |
| 代理付款（Solidity 验证器） | 1.39M | 0.00007 |
| 预编译上线后的 ML-DSA-44 验签 | 10k | — |

## 快速开始

需要 Node 20.19+ 和 [Foundry](https://getfoundry.sh)。

```sh
npm ci
git submodule update --init
npm test          # JS 测试 + blob 校验 + 合约测试（真实 ML-DSA-44 签名）
npm run build     # 构建 Web 客户端
```

在 BSC 主网分叉上运行完整流程，请看英文 README 的
[Run it on a BSC mainnet fork](README.md#run-it-on-a-bsc-mainnet-fork) 一节。注意：不要把 anvil 默认账户用作 bundler，
它们在 BSC 主网上带有 EIP-7702 清扫代码。

## 链接

- 网站：https://pq-agent-wallets.pages.dev/
- 3D 演示（模拟数据）：姊妹项目 [Agent Market](https://pq-agent-market.pages.dev/world/)
- AI 代理文档：[llms.txt](llms.txt) · [AGENTS.md](AGENTS.md) · [技能 pq-agent-wallet](skills/pq-agent-wallet/SKILL.md)
- 安全问题请私下报告：[SECURITY.md](SECURITY.md)

许可证：MIT。
