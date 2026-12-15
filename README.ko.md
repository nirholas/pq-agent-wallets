# Post-Quantum Agent Wallets (AI 에이전트용 양자 내성 지갑)

[English](README.md) · [简体中文](README.zh-CN.md) · [日本語](README.ja.md) · **한국어** · [Español](README.es.md)

> 이 문서는 영어 README의 요약입니다. 내용이 다를 경우 [영어판](README.md)이 기준입니다.

**pq-agent-wallets**는 양자 컴퓨터로도 서명을 위조할 수 없는 스마트 지갑을 AI 에이전트에게 제공합니다.
각 지갑은 BNB Smart Chain의 ERC-4337(EntryPoint v0.8) 계정이며, **ML-DSA-44**(FIPS 204) 키 하나로만 제어됩니다.
계정에는 ECDSA 키가 전혀 없습니다.

> **상태:** 컨트랙트, 번들러, 클라이언트는 완성되었고 BSC 메인넷 포크에서 테스트를 마쳤습니다.
> 메인넷 배포는 결정적이며 준비되어 있지만 아직 브로드캐스트하지 않았습니다.
> Solidity 검증기는 감사를 받지 않은 연구용 코드이므로 소액만 넣으세요.

## 작동 방식

- BNB Chain의 양자 내성 프리컴파일([BEP-736](https://github.com/bnb-chain/BEPs/blob/master/BEPs/BEP-736.md), `0x71`)은 아직 메인넷에서 활성화되지 않았습니다.
- `PQAgentAccount`는 서명을 검증할 때마다 먼저 `0x71`을 호출합니다. 프리컴파일이 결과를 반환하면 그 결과를 사용합니다(약 1만 gas).
- 그전까지는 `0x71`이 빈 값을 반환하므로, 계정은 Fireblocks Labs의 Solidity ML-DSA-44 검증기(MIT)를 사용합니다.
- 두 경로 모두 같은 서명 형식(`publicKey ‖ signature`, 3,732바이트)을 쓰므로, 오늘 배포한 지갑은 프리컴파일이 활성화되면 마이그레이션 없이 자동으로 전환됩니다.
- 에이전트 키는 브라우저에서 32바이트 시드로 생성되어 `localStorage`에 저장됩니다. 페이지는 서드파티 스크립트를 불러오지 않습니다.

## 실측 gas (BSC 메인넷 포크, 0.05 gwei)

| 작업 | Gas | BNB |
|---|---:|---:|
| 에이전트 생성(키 blob + 계정 + ML-DSA-44 검증 + 첫 호출) | 6.84M | 0.00034 |
| 에이전트 결제(Solidity 검증기) | 1.39M | 0.00007 |
| 프리컴파일 활성화 후 ML-DSA-44 검증 | 10k | — |

## 빠른 시작

Node 20.19 이상과 [Foundry](https://getfoundry.sh)가 필요합니다.

```sh
npm ci
git submodule update --init
npm test          # JS 테스트 + blob 검사 + 컨트랙트 테스트(실제 ML-DSA-44 서명)
npm run build     # 웹 클라이언트 빌드
```

BSC 메인넷 포크에서 전체 흐름을 실행하려면 영어 README의
[Run it on a BSC mainnet fork](README.md#run-it-on-a-bsc-mainnet-fork) 절을 참고하세요.
주의: anvil 기본 계정을 번들러로 쓰지 마세요. BSC 메인넷에서는 이 계정들에 EIP-7702 스위퍼 코드가 설정되어 있습니다.

## 링크

- 웹사이트: https://pq-agent-wallets.pages.dev/
- 3D 데모(시뮬레이션 데이터): 자매 프로젝트 [Agent Market](https://pq-agent-market.pages.dev/world/)
- AI 에이전트용 문서: [llms.txt](llms.txt) · [AGENTS.md](AGENTS.md) · [스킬 pq-agent-wallet](skills/pq-agent-wallet/SKILL.md)
- 보안 문제는 비공개로 보고해 주세요: [SECURITY.md](SECURITY.md)

라이선스: MIT.
