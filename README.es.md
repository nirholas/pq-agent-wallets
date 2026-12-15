# Post-Quantum Agent Wallets (carteras poscuánticas para agentes de IA)

[English](README.md) · [简体中文](README.zh-CN.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · **Español**

> Este documento es un resumen del README en inglés. Si hay diferencias, manda la [versión en inglés](README.md).

**pq-agent-wallets** da a los agentes de IA carteras inteligentes cuyas firmas no puede falsificar un ordenador cuántico.
Cada cartera es una cuenta ERC-4337 (EntryPoint v0.8) en BNB Smart Chain controlada por una sola clave **ML-DSA-44** (FIPS 204).
La cuenta no tiene ninguna clave ECDSA.

> **Estado:** los contratos, el bundler y el cliente están terminados y probados en una bifurcación de la red principal de BSC.
> El despliegue en la red principal es determinista y está preparado, pero aún no se ha emitido.
> El verificador en Solidity es código de investigación sin auditar: deposita solo cantidades pequeñas.

## Cómo funciona

- El precompilado poscuántico de BNB Chain ([BEP-736](https://github.com/bnb-chain/BEPs/blob/master/BEPs/BEP-736.md), `0x71`) aún no está activo en la red principal.
- `PQAgentAccount` llama primero a `0x71` en cada verificación de firma. En cuanto el precompilado devuelve un resultado, se usa ese resultado (unos 10.000 de gas).
- Hasta entonces `0x71` devuelve vacío y la cuenta usa el verificador ML-DSA-44 en Solidity de Fireblocks Labs (MIT).
- Las dos rutas usan el mismo formato de firma (`publicKey ‖ signature`, 3.732 bytes), así que las carteras desplegadas hoy pasan solas al precompilado cuando se active, sin migración.
- La clave del agente se genera en el navegador a partir de una semilla de 32 bytes y se guarda en `localStorage`; la página no carga scripts de terceros.

## Gas medido (bifurcación de la red principal de BSC, 0,05 gwei)

| Operación | Gas | BNB |
|---|---:|---:|
| Crear un agente (blob de clave + cuenta + verificación ML-DSA-44 + primera llamada) | 6,84M | 0,00034 |
| Pago de un agente (verificador en Solidity) | 1,39M | 0,00007 |
| Verificación ML-DSA-44 con el precompilado activo | 10k | — |

## Inicio rápido

Necesitas Node 20.19 o superior y [Foundry](https://getfoundry.sh).

```sh
npm ci
git submodule update --init
npm test          # pruebas JS + comprobación del blob + pruebas de contratos (firmas ML-DSA-44 reales)
npm run build     # compila el cliente web
```

Para ejecutar el flujo completo en una bifurcación de la red principal de BSC, consulta la sección
[Run it on a BSC mainnet fork](README.md#run-it-on-a-bsc-mainnet-fork) del README en inglés.
Atención: no uses las cuentas predeterminadas de anvil como bundler; en la red principal de BSC tienen código barredor EIP-7702.

## Enlaces

- Sitio web: https://pq-agent-wallets.pages.dev/
- Demo 3D (datos simulados): el proyecto hermano [Agent Market](https://pq-agent-market.pages.dev/world/)
- Documentación para agentes de IA: [llms.txt](llms.txt) · [AGENTS.md](AGENTS.md) · [habilidad pq-agent-wallet](skills/pq-agent-wallet/SKILL.md)
- Informa de problemas de seguridad en privado: [SECURITY.md](SECURITY.md)

Licencia: MIT.
