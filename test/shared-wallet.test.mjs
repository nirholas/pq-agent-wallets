// shared/agent-wallet.js: address math, call encoding, JSON-RPC errors and the send() flow.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import {
  concat, decodeFunctionData, getContractAddress, keccak256, numberToHex, parseEther, toHex, zeroHash,
} from "viem";
import { toPackedUserOperation } from "viem/account-abstraction";
import { accountAbi, factoryAbi } from "../shared/abi.js";
import { blobAddressOf, encodeCalls, jsonRpc, openAgentWallet, saltFor } from "../shared/agent-wallet.js";
import { agentKeyFromSeed } from "../shared/pq-signer.js";

const FACTORY = "0xfABc8883383D596a33bE14e5E5259CE15c83365A";
const ENTRY_POINT = "0x4337084D9E255Ff0702461CF8895CE9E3b5Ff108";
const SEED = `0x${"44".repeat(32)}`;
const A = "0x1111111111111111111111111111111111111111";
const B = "0x2222222222222222222222222222222222222222";

test("blobAddressOf is CREATE2(factory, 0, keccak(PUSH2 len ... || blob))", () => {
  const blob = agentKeyFromSeed(SEED).blob();
  const initCode = concat(["0x61", "0x5041", "0x80600a3d393df3", blob]); // 0x5041 = 20545
  const expected = getContractAddress({ opcode: "CREATE2", from: FACTORY, salt: zeroHash, bytecodeHash: keccak256(initCode) });
  assert.equal(blobAddressOf(FACTORY, blob), expected);
});

test("saltFor is deterministic and separates names and seeds", () => {
  const s = saltFor("Atlas", SEED);
  assert.equal(s, saltFor("Atlas", SEED));
  assert.notEqual(s, saltFor("Nova", SEED));
  assert.notEqual(s, saltFor("Atlas", `0x${"45".repeat(32)}`));
  assert.equal(s, keccak256(concat([toHex("pq-agent-wallets/salt/v1:"), toHex("Atlas"), SEED])));
});

test("encodeCalls: one call -> execute, several -> executeBatch, defaults fill in", () => {
  const one = decodeFunctionData({ abi: accountAbi, data: encodeCalls([{ to: A, value: 5n }]) });
  assert.equal(one.functionName, "execute");
  assert.deepEqual(one.args, [A, 5n, "0x"]);
  const many = decodeFunctionData({ abi: accountAbi, data: encodeCalls([{ to: A }, { to: B, value: 2n, data: "0xabcd" }]) });
  assert.equal(many.functionName, "executeBatch");
  assert.deepEqual(many.args[0], [
    { target: A, value: 0n, data: "0x" },
    { target: B, value: 2n, data: "0xabcd" },
  ]);
});

async function withServer(handler, fn) {
  const server = createServer(handler);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  try {
    return await fn(`http://127.0.0.1:${server.address().port}`);
  } finally {
    server.close();
  }
}

test("jsonRpc returns results and surfaces JSON-RPC errors with code and data", async () => {
  await withServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const msg = JSON.parse(body);
      res.setHeader("content-type", "application/json");
      if (msg.method === "ok") return res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: msg.params }));
      if (msg.method === "fail") return res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code: -32521, message: "AA24 signature error", data: { x: 1 } } }));
      res.statusCode = 502;
      res.end("bad gateway");
    });
  }, async (url) => {
    const rpc = jsonRpc(url);
    assert.deepEqual(await rpc("ok", [1, 2]), [1, 2]);
    await assert.rejects(rpc("fail"), (e) => e.message === "AA24 signature error" && e.code === -32521 && e.data.x === 1);
    await assert.rejects(rpc("down"), /down: HTTP 502/);
  });
});

/// In-memory chain and bundler that check what the client actually sends.
function harness({ balance, deployed = false }) {
  const calls = [];
  const hashOf = (op) => keccak256(toHex(JSON.stringify(op, (_, v) => (typeof v === "bigint" ? v.toString() : v))));
  const client = {
    async readContract({ functionName, args }) {
      calls.push(functionName);
      if (functionName === "getAddress") return A;
      if (functionName === "getNonce") return 0n;
      if (functionName === "balanceOf") return 0n;
      if (functionName === "getUserOpHash") return hashOf(args[0]);
      throw new Error(`unexpected ${functionName}`);
    },
    getCode: async () => (deployed ? "0x60" : "0x"),
    getBalance: async () => balance,
    getGasPrice: async () => 50_000_000n,
  };
  return { client, calls, hashOf };
}

test("send(): refuses an underfunded wallet before it signs or calls the bundler", async () => {
  const key = agentKeyFromSeed(SEED);
  const { client } = harness({ balance: parseEther("0.0001") });
  let bundlerCalled = false;
  const wallet = await openAgentWallet({
    client, bundler: async () => ((bundlerCalled = true), null),
    deployment: { entryPoint: ENTRY_POINT, factory: FACTORY }, key, salt: saltFor("Atlas", SEED), name: "Atlas",
  });
  await assert.rejects(wallet.send([{ to: B, value: parseEther("0.001") }]), (e) => e.code === "INSUFFICIENT_FUNDS" && e.need > e.have);
  assert.equal(bundlerCalled, false);
});

test("send(): creation op carries createAccount, re-signs with the bundler's gas, returns the receipt", async () => {
  const key = agentKeyFromSeed(SEED);
  const { client } = harness({ balance: parseEther("0.01") });
  const seen = [];
  const steps = [];
  const bundler = async (method, params) => {
    seen.push(method);
    if (method === "eth_estimateUserOperationGas") {
      const [op, ep] = params;
      assert.equal(ep, ENTRY_POINT);
      assert.equal(op.factory, FACTORY);
      const created = decodeFunctionData({ abi: factoryAbi, data: op.factoryData });
      assert.equal(created.functionName, "createAccount");
      assert.equal(created.args[0], key.publicKey);
      assert.equal(created.args[3], "Atlas");
      return { preVerificationGas: "0x1", verificationGasLimit: "0x2", callGasLimit: "0x3" };
    }
    if (method === "eth_sendUserOperation") {
      const [op] = params;
      assert.equal(op.verificationGasLimit, "0x2", "final op uses the estimate");
      assert.equal(op.callGasLimit, "0x3");
      assert.equal(op.preVerificationGas, "0x1");
      // The signature must cover exactly this op as the EntryPoint would hash it.
      const unsigned = {
        sender: op.sender, nonce: BigInt(op.nonce), factory: op.factory, factoryData: op.factoryData,
        callData: op.callData, callGasLimit: BigInt(op.callGasLimit), verificationGasLimit: BigInt(op.verificationGasLimit),
        preVerificationGas: BigInt(op.preVerificationGas), maxFeePerGas: BigInt(op.maxFeePerGas),
        maxPriorityFeePerGas: BigInt(op.maxPriorityFeePerGas),
      };
      const hash = await client.readContract({ functionName: "getUserOpHash", args: [toPackedUserOperation(unsigned)] });
      assert.ok(key.verify(hash, op.signature), "ML-DSA-44 signature over the userOpHash");
      return hash;
    }
    if (method === "eth_getUserOperationReceipt") {
      return { success: true, actualGasUsed: "0x10", actualGasCost: "0x20", receipt: { transactionHash: `0x${"ab".repeat(32)}` } };
    }
    throw new Error(`unexpected ${method}`);
  };
  const wallet = await openAgentWallet({
    client, bundler, deployment: { entryPoint: ENTRY_POINT, factory: FACTORY }, key, salt: saltFor("Atlas", SEED), name: "Atlas",
  });
  const result = await wallet.send([{ to: B, value: 1n }], { onStep: (s) => steps.push(s) });
  assert.deepEqual(seen, ["eth_estimateUserOperationGas", "eth_sendUserOperation", "eth_getUserOperationReceipt"]);
  assert.deepEqual(steps, ["sign-draft", "estimate", "sign", "submit", "mined"]);
  assert.equal(result.signatureBytes, 3732);
});

test("send(): a deployed wallet sends no factory data; a mismatched hash from the bundler is refused", async () => {
  const key = agentKeyFromSeed(SEED);
  const { client } = harness({ balance: parseEther("0.01"), deployed: true });
  const wallet = await openAgentWallet({
    client, deployment: { entryPoint: ENTRY_POINT, factory: FACTORY }, key, salt: saltFor("Atlas", SEED), name: "Atlas",
    bundler: async (method, params) => {
      if (method === "eth_estimateUserOperationGas") {
        assert.equal(params[0].factory, undefined);
        assert.equal(params[0].factoryData, undefined);
        return { preVerificationGas: "0x1", verificationGasLimit: "0x2", callGasLimit: "0x3" };
      }
      if (method === "eth_sendUserOperation") return `0x${"de".repeat(32)}`;
      throw new Error(`unexpected ${method}`);
    },
  });
  await assert.rejects(wallet.send([{ to: B }]), /unexpected UserOperation hash/);
});

test("planWithdrawAll: deposit above the prefund comes back; a short deposit is topped up from the balance", async () => {
  const { planWithdrawAll } = await import("../shared/agent-wallet.js");
  assert.deepEqual(planWithdrawAll({ balance: 100n, deposit: 50n, prefund: 20n }), { fromDeposit: 30n, fromBalance: 100n, total: 130n });
  assert.deepEqual(planWithdrawAll({ balance: 100n, deposit: 5n, prefund: 20n }), { fromDeposit: 0n, fromBalance: 85n, total: 85n });
  assert.deepEqual(planWithdrawAll({ balance: 10n, deposit: 0n, prefund: 20n }), { fromDeposit: 0n, fromBalance: 0n, total: 0n });
  assert.deepEqual(planWithdrawAll({ balance: 7n, deposit: 20n, prefund: 20n }), { fromDeposit: 0n, fromBalance: 7n, total: 7n });
});

test("withdrawAll(): calls are re-sized with the final prefund and include EntryPoint.withdrawTo", async () => {
  const key = agentKeyFromSeed(SEED);
  const deposit = parseEther("0.01");
  const balance = parseEther("0.02");
  const client = {
    async readContract({ functionName, args }) {
      if (functionName === "getAddress") return A;
      if (functionName === "getNonce") return 3n;
      if (functionName === "balanceOf") return deposit;
      if (functionName === "getUserOpHash") return keccak256(toHex(JSON.stringify(args[0], (_, v) => (typeof v === "bigint" ? v.toString() : v))));
      throw new Error(`unexpected ${functionName}`);
    },
    getCode: async () => "0x60",
    getBalance: async () => balance,
    getGasPrice: async () => 1n,
  };
  const sent = [];
  const wallet = await openAgentWallet({
    client, deployment: { entryPoint: ENTRY_POINT, factory: FACTORY }, key, salt: saltFor("Atlas", SEED), name: "Atlas",
    bundler: async (method, params) => {
      if (method === "eth_estimateUserOperationGas") {
        sent.push(params[0].callData);
        return { preVerificationGas: "0x64", verificationGasLimit: "0x3e8", callGasLimit: "0xc8" }; // 100 + 1000 + 200
      }
      if (method === "eth_sendUserOperation") {
        sent.push(params[0].callData);
        throw new Error("stop after inspecting the final op");
      }
      throw new Error(`unexpected ${method}`);
    },
  });
  await assert.rejects(wallet.withdrawAll(B), /stop after inspecting/);
  const [draft, final] = sent.map((d) => decodeFunctionData({ abi: accountAbi, data: d }).args[0]);
  assert.equal(final[0].target, ENTRY_POINT);
  const withdraw = decodeFunctionData({ abi: [{ type: "function", name: "withdrawTo", inputs: [{ type: "address" }, { type: "uint256" }], outputs: [] }], data: final[0].data });
  assert.equal(withdraw.args[1], deposit - 1300n, "deposit minus the final prefund (1300 gas at 1 wei)");
  assert.equal(final[1].value, balance, "deposit covers the prefund, so the whole balance goes");
  const draftWithdraw = decodeFunctionData({ abi: [{ type: "function", name: "withdrawTo", inputs: [{ type: "address" }, { type: "uint256" }], outputs: [] }], data: draft[0].data });
  assert.ok(draftWithdraw.args[1] < withdraw.args[1], "the draft used the larger draft prefund");
});

test("withdrawAll(): draft and final keep one shape, and preVerificationGas grows with the final calldata", async () => {
  const key = agentKeyFromSeed(SEED);
  // Deposit below the draft prefund but above the final one: the draft withdraws 0 from
  // the deposit, the final op a non-zero amount.
  const deposit = 5000n;
  const client = {
    async readContract({ functionName, args }) {
      if (functionName === "getAddress") return A;
      if (functionName === "getNonce") return 1n;
      if (functionName === "balanceOf") return deposit;
      if (functionName === "getUserOpHash") return keccak256(toHex(JSON.stringify(args[0], (_, v) => (typeof v === "bigint" ? v.toString() : v))));
      throw new Error(`unexpected ${functionName}`);
    },
    getCode: async () => "0x60",
    getBalance: async () => parseEther("0.01"),
    getGasPrice: async () => 1n,
  };
  const ops = [];
  const wallet = await openAgentWallet({
    client, deployment: { entryPoint: ENTRY_POINT, factory: FACTORY }, key, salt: saltFor("Atlas", SEED), name: "Atlas",
    bundler: async (method, params) => {
      ops.push(params[0]);
      if (method === "eth_estimateUserOperationGas") return { preVerificationGas: "0x64", verificationGasLimit: "0x3e8", callGasLimit: "0xc8" };
      throw new Error("stop");
    },
  });
  await assert.rejects(wallet.withdrawAll(B), /stop/);
  const [draft, final] = ops.map((op) => decodeFunctionData({ abi: accountAbi, data: op.callData }).args[0]);
  assert.equal(draft.length, 2);
  assert.equal(final.length, 2, "same shape as the measured draft");
  const gas = (hex) => [...Buffer.from(hex.slice(2), "hex")].reduce((g, b) => g + (b === 0 ? 4n : 16n), 0n);
  const grew = gas(ops[1].callData) - gas(ops[0].callData);
  assert.equal(BigInt(ops[1].preVerificationGas), 100n + (grew > 0n ? grew : 0n), "calldata growth is added to the measured preVerificationGas");
  assert.notEqual(final[0].data, draft[0].data, "the deposit withdrawal was re-sized");
});
