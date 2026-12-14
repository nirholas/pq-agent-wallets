// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Vm} from "forge-std/Test.sol";
import {IEntryPoint} from "@account-abstraction/contracts/interfaces/IEntryPoint.sol";
import {PackedUserOperation} from "@account-abstraction/contracts/interfaces/PackedUserOperation.sol";
import {PQAgentFactory} from "../src/PQAgentFactory.sol";
import {PQAgentAccount} from "../src/PQAgentAccount.sol";
import {PQAgentBase, PrecompileShim} from "./PQAgentBase.sol";

contract PQAgentTest is PQAgentBase {
    // ------------------------------------------------------------------ tests

    function test_creationUserOpDeploysBlobAndAccountAndPays() public {
        vm.recordLogs();
        (PQAgentAccount account, bytes memory pk) = _deployAgent(SEED);

        assertGt(address(account).code.length, 0, "account deployed");
        assertEq(account.ownerKeyHash(), keccak256(pk));
        assertEq(address(account.fallbackVerifier()), address(verifier));
        assertEq(recipient.balance, 0.01 ether, "creation op executed the transfer");
        assertEq(entryPoint.getNonce(address(account), 0), 1);

        (, bytes memory blob) = _keygen(SEED);
        assertEq(account.pkBlob().code, blob, "deployed blob is the client's blob");

        Vm.Log[] memory logs = vm.getRecordedLogs();
        bool found;
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].emitter == address(factory) && logs[i].topics[0] == PQAgentFactory.AgentDeployed.selector) {
                assertEq(address(uint160(uint256(logs[i].topics[1]))), address(account));
                (address pkBlob, string memory name, bytes memory loggedPk) =
                    abi.decode(logs[i].data, (address, string, bytes));
                assertEq(pkBlob, account.pkBlob());
                assertEq(name, "Atlas");
                assertEq(loggedPk, pk);
                found = true;
            }
        }
        assertTrue(found, "AgentDeployed emitted");
    }

    function test_secondUserOpTransfersWithSolidityVerifier() public {
        (PQAgentAccount account,) = _deployAgent(SEED);
        assertFalse(account.precompileLive(), "no BEP-736 precompile on this chain");

        PackedUserOperation memory op =
            _op(address(account), 1, "", abi.encodeCall(PQAgentAccount.execute, (recipient, 0.02 ether, "")));
        op.signature = _sign(SEED, entryPoint.getUserOpHash(op));
        uint256 gasBefore = gasleft();
        _handle(op);
        emit log_named_uint("handleOps gas, transfer via Solidity verifier", gasBefore - gasleft());
        assertEq(recipient.balance, 0.03 ether);
    }

    function test_rejectsSignatureOverAnotherMessage() public {
        (PQAgentAccount account,) = _deployAgent(SEED);
        PackedUserOperation memory op =
            _op(address(account), 1, "", abi.encodeCall(PQAgentAccount.execute, (recipient, 0.5 ether, "")));
        op.signature = _sign(SEED, keccak256("a different message"));
        vm.expectRevert(abi.encodeWithSelector(IEntryPoint.FailedOp.selector, 0, "AA24 signature error"));
        _handle(op);
    }

    function test_rejectsAnotherKey() public {
        (PQAgentAccount account,) = _deployAgent(SEED);
        PackedUserOperation memory op =
            _op(address(account), 1, "", abi.encodeCall(PQAgentAccount.execute, (recipient, 0.5 ether, "")));
        op.signature = _sign(OTHER_SEED, entryPoint.getUserOpHash(op));
        vm.expectRevert(abi.encodeWithSelector(IEntryPoint.FailedOp.selector, 0, "AA24 signature error"));
        _handle(op);
    }

    function test_rejectsTamperedSignature() public {
        (PQAgentAccount account,) = _deployAgent(SEED);
        PackedUserOperation memory op =
            _op(address(account), 1, "", abi.encodeCall(PQAgentAccount.execute, (recipient, 0.5 ether, "")));
        bytes memory sig = _sign(SEED, entryPoint.getUserOpHash(op));
        sig[1312 + 100] ^= 0x01;
        op.signature = sig;
        vm.expectRevert(abi.encodeWithSelector(IEntryPoint.FailedOp.selector, 0, "AA24 signature error"));
        _handle(op);
    }

    function test_precompileVerdictIsUsedWhenLive() public {
        (PQAgentAccount account,) = _deployAgent(SEED);
        vm.etch(address(0x71), address(new PrecompileShim(verifier, account.pkBlob(), false)).code);
        assertTrue(account.precompileLive());

        PackedUserOperation memory op =
            _op(address(account), 1, "", abi.encodeCall(PQAgentAccount.execute, (recipient, 0.02 ether, "")));
        op.signature = _sign(SEED, entryPoint.getUserOpHash(op));
        _handle(op);
        assertEq(recipient.balance, 0.03 ether);
    }

    function test_precompileRejectionIsFinal() public {
        (PQAgentAccount account,) = _deployAgent(SEED);
        vm.etch(address(0x71), address(new PrecompileShim(verifier, account.pkBlob(), true)).code);

        PackedUserOperation memory op =
            _op(address(account), 1, "", abi.encodeCall(PQAgentAccount.execute, (recipient, 0.02 ether, "")));
        op.signature = _sign(SEED, entryPoint.getUserOpHash(op));
        // A valid signature the Solidity verifier would accept is still refused:
        // once 0x71 answers, there is no fallback.
        vm.expectRevert(abi.encodeWithSelector(IEntryPoint.FailedOp.selector, 0, "AA24 signature error"));
        _handle(op);
    }

    function test_erc1271() public {
        (PQAgentAccount account,) = _deployAgent(SEED);
        bytes32 hash = keccak256("agent statement");
        bytes memory sig = _sign(SEED, account.erc1271Digest(hash));
        assertEq(account.isValidSignature(hash, sig), bytes4(0x1626ba7e));
        bytes memory rawSig = _sign(SEED, hash);
        assertEq(account.isValidSignature(hash, rawSig), bytes4(0xffffffff), "digest binds account and chain");
    }

    function test_executeBatch() public {
        (PQAgentAccount account,) = _deployAgent(SEED);
        address payable second = payable(makeAddr("second"));
        PQAgentAccount.Call[] memory calls = new PQAgentAccount.Call[](2);
        calls[0] = PQAgentAccount.Call(recipient, 0.001 ether, "");
        calls[1] = PQAgentAccount.Call(second, 0.002 ether, "");
        PackedUserOperation memory op =
            _op(address(account), 1, "", abi.encodeCall(PQAgentAccount.executeBatch, (calls)));
        op.signature = _sign(SEED, entryPoint.getUserOpHash(op));
        _handle(op);
        assertEq(recipient.balance, 0.011 ether);
        assertEq(second.balance, 0.002 ether);
    }

    function test_factoryRejectsDegenerateKey() public {
        (bytes memory pk, bytes memory blob) = abi.decode(_ffi("degenerate", 0, 0, false), (bytes, bytes));
        assertFalse(factory.isNonDegenerate(pk));
        address sender = factory.getAddress(keccak256(pk), factory.blobAddress(blob), SALT);
        vm.prank(address(entryPoint.senderCreator()));
        vm.expectRevert(PQAgentFactory.DegenerateKey.selector);
        factory.createAccount(pk, blob, SALT, "Evil");
        assertEq(sender.code.length, 0);
    }

    function test_factoryAcceptsGenuineKeyAndMaximalDegenerateIsRefused() public {
        (bytes memory pk,) = _keygen(SEED);
        assertTrue(factory.isNonDegenerate(pk));
        bytes memory allOnes = new bytes(1312);
        for (uint256 i = 32; i < 1312; i++) allOnes[i] = 0xff; // t1 = 1023 everywhere
        assertFalse(factory.isNonDegenerate(allOnes));
    }

    function test_factoryOnlySenderCreator() public {
        (bytes memory pk, bytes memory blob) = _keygen(SEED);
        vm.expectRevert(PQAgentFactory.OnlySenderCreator.selector);
        factory.createAccount(pk, blob, SALT, "Atlas");
    }

    function test_accountOnlyEntryPoint() public {
        (PQAgentAccount account,) = _deployAgent(SEED);
        vm.expectRevert(PQAgentAccount.OnlyEntryPoint.selector);
        account.execute(recipient, 1, "");
    }
}

