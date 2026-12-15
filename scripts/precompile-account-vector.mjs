// Inputs for bsc/account_precompile_test.go: the compiled PQAgentAccount init code and
// validateUserOp calldata signed by shared/pq-signer.js, so the account's precompile path
// can run inside BSC's own EVM (core/vm/runtime from bnb-chain/bsc#3917).
//
//   node scripts/precompile-account-vector.mjs [forge out dir] > vector.json
//
// The fallback verifier is an address with no code on purpose: a call to it reverts and
// the account treats that as "rejected", so acceptance can only come from 0x71.
import { readFileSync } from "node:fs";
import { encodeAbiParameters, encodeFunctionData, concat, keccak256, toHex, getAddress } from "viem";
import { agentKeyFromSeed } from "../shared/pq-signer.js";

const out = process.argv[2] ?? new URL("../contracts/out", import.meta.url).pathname;
const artifact = JSON.parse(readFileSync(`${out}/PQAgentAccount.sol/PQAgentAccount.json`, "utf8"));
const ENTRY_POINT = getAddress("0x4337084D9E255Ff0702461CF8895CE9E3b5Ff108");
const EMPTY_VERIFIER = getAddress("0x00000000000000000000000000000000000Faced");
const PK_BLOB = getAddress("0x00000000000000000000000000000000000B10b5");

const key = agentKeyFromSeed(`0x${"77".repeat(32)}`);
const initCode = concat([
  artifact.bytecode.object,
  encodeAbiParameters(
    [{ type: "address" }, { type: "address" }, { type: "bytes32" }, { type: "address" }],
    [ENTRY_POINT, EMPTY_VERIFIER, key.ownerKeyHash, PK_BLOB],
  ),
]);

// EntryPoint passes its own userOpHash; the account only checks the signature over it.
const userOpHash = keccak256(toHex("pq-agent-wallets precompile path"));
const signature = key.sign(userOpHash);
const tampered = `${signature.slice(0, -2)}${signature.slice(-2) === "00" ? "01" : "00"}`;
const abi = artifact.abi;
const validate = (sig) => encodeFunctionData({
  abi, functionName: "validateUserOp",
  args: [{
    sender: "0x0000000000000000000000000000000000000000", nonce: 0n, initCode: "0x", callData: "0x",
    accountGasLimits: `0x${"00".repeat(32)}`, preVerificationGas: 0n, gasFees: `0x${"00".repeat(32)}`,
    paymasterAndData: "0x", signature: sig,
  }, userOpHash, 0n],
});

process.stdout.write(JSON.stringify({
  entryPoint: ENTRY_POINT,
  initCode,
  validCalldata: validate(signature),
  tamperedCalldata: validate(tampered),
  precompileLiveCalldata: encodeFunctionData({ abi, functionName: "precompileLive" }),
}));
