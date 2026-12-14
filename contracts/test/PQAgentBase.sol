// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test, Vm} from "forge-std/Test.sol";
import {EntryPoint} from "@account-abstraction/contracts/core/EntryPoint.sol";
import {IEntryPoint} from "@account-abstraction/contracts/interfaces/IEntryPoint.sol";
import {PackedUserOperation} from "@account-abstraction/contracts/interfaces/PackedUserOperation.sol";
import {MLDSA44Verifier} from "../src/vendor/fireblocks/MLDSA44Verifier.sol";
import {IMLDSAVerifier} from "../src/vendor/fireblocks/IMLDSAVerifier.sol";
import {PQAgentFactory} from "../src/PQAgentFactory.sol";
import {PQAgentAccount} from "../src/PQAgentAccount.sol";

/// Stands in for the BSC PtolemyPQ precompile's calling convention
/// (input = pk || 32-byte message || sig, output = 32-byte 0/1) so the
/// account's path selection can be tested on a chain without BEP-736.
/// The precompile's own verification is covered by the Go test in bsc/.
contract PrecompileShim {
    IMLDSAVerifier immutable verifier;
    address immutable blob;
    bool immutable forceReject;

    constructor(IMLDSAVerifier verifier_, address blob_, bool forceReject_) {
        verifier = verifier_;
        blob = blob_;
        forceReject = forceReject_;
    }

    fallback(bytes calldata input) external returns (bytes memory) {
        if (forceReject || input.length != 1312 + 32 + 2420) return abi.encode(uint256(0));
        bool ok = verifier.verify(blob, input[1312:1344], input[1344:]);
        return abi.encode(ok ? uint256(1) : uint256(0));
    }
}


/// Shared setup and helpers: a fresh EntryPoint v0.8, the real Fireblocks verifier and
/// its Keccak helper, the factory, and FFI signing with the browser's ML-DSA-44 code.
abstract contract PQAgentBase is Test {
    EntryPoint entryPoint;
    MLDSA44Verifier verifier;
    PQAgentFactory factory;
    address payable bundler = payable(makeAddr("bundler"));
    address payable recipient = payable(makeAddr("recipient"));

    bytes32 constant SEED = 0x1111111111111111111111111111111111111111111111111111111111111111;
    bytes32 constant OTHER_SEED = 0x2222222222222222222222222222222222222222222222222222222222222222;
    bytes32 constant SALT = bytes32(uint256(7));

    function setUp() public {
        entryPoint = new EntryPoint();
        address helper = _deployRaw(vm.parseBytes(vm.readFile("helpers/f1600_170.hex")));
        verifier = new MLDSA44Verifier(helper);
        factory = new PQAgentFactory(IEntryPoint(address(entryPoint)), verifier);
    }

    // ---------------------------------------------------------------- helpers

    function _deployRaw(bytes memory code) internal returns (address deployed) {
        bytes memory initCode = abi.encodePacked(hex"61", uint16(code.length), hex"80600a3d393df3", code);
        assembly {
            deployed := create(0, add(initCode, 0x20), mload(initCode))
        }
        require(deployed != address(0) && deployed.code.length == code.length, "raw deploy failed");
    }

    function _ffi(string memory a, bytes32 b, bytes32 c, bool withC) internal returns (bytes memory) {
        string[] memory cmd = new string[](withC ? 5 : 4);
        cmd[0] = "node";
        cmd[1] = "test/ffi/pq.mjs";
        cmd[2] = a;
        cmd[3] = vm.toString(b);
        if (withC) cmd[4] = vm.toString(c);
        return vm.ffi(cmd);
    }

    function _keygen(bytes32 seed) internal returns (bytes memory pk, bytes memory blob) {
        (pk, blob) = abi.decode(_ffi("keygen", seed, 0, false), (bytes, bytes));
    }

    function _sign(bytes32 seed, bytes32 message) internal returns (bytes memory) {
        return abi.decode(_ffi("sign", seed, message, true), (bytes));
    }

    function _op(address sender, uint256 nonce, bytes memory initCode, bytes memory callData)
        internal
        pure
        returns (PackedUserOperation memory op)
    {
        op.sender = sender;
        op.nonce = nonce;
        op.initCode = initCode;
        op.callData = callData;
        op.accountGasLimits = bytes32((uint256(initCode.length == 0 ? 2_000_000 : 8_000_000) << 128) | 200_000);
        op.preVerificationGas = 200_000;
        op.gasFees = bytes32((uint256(1 gwei) << 128) | 1 gwei);
    }

    function _handle(PackedUserOperation memory op) internal {
        PackedUserOperation[] memory ops = new PackedUserOperation[](1);
        ops[0] = op;
        vm.prank(bundler, bundler);
        entryPoint.handleOps(ops, bundler);
    }

    function _deployAgent(bytes32 seed) internal returns (PQAgentAccount account, bytes memory pk) {
        bytes memory blob;
        (pk, blob) = _keygen(seed);
        address sender = factory.getAddress(keccak256(pk), factory.blobAddress(blob), SALT);
        vm.deal(sender, 1 ether);
        bytes memory initCode =
            abi.encodePacked(address(factory), abi.encodeCall(factory.createAccount, (pk, blob, SALT, "Atlas")));
        PackedUserOperation memory op =
            _op(sender, 0, initCode, abi.encodeCall(PQAgentAccount.execute, (recipient, 0.01 ether, "")));
        op.signature = _sign(seed, entryPoint.getUserOpHash(op));
        _handle(op);
        account = PQAgentAccount(payable(sender));
    }

}
