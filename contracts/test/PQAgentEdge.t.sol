// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Vm} from "forge-std/Test.sol";
import {IEntryPoint} from "@account-abstraction/contracts/interfaces/IEntryPoint.sol";
import {PackedUserOperation} from "@account-abstraction/contracts/interfaces/PackedUserOperation.sol";
import {PQAgentFactory} from "../src/PQAgentFactory.sol";
import {PQAgentAccount} from "../src/PQAgentAccount.sol";
import {PQAgentBase} from "./PQAgentBase.sol";

contract Reverter {
    fallback() external payable {
        revert("nope");
    }
}

/// Input validation, idempotency, address derivation, malformed signatures and failure paths.
contract PQAgentEdgeTest is PQAgentBase {
    bytes32 constant EDGE_SEED = 0x5555555555555555555555555555555555555555555555555555555555555555;

    function _create(bytes memory pk, bytes memory blob, bytes32 salt, string memory name) internal returns (PQAgentAccount) {
        vm.prank(address(entryPoint.senderCreator()));
        return factory.createAccount(pk, blob, salt, name);
    }

    // ------------------------------------------------------------ factory inputs

    function test_factoryRejectsBadInputs() public {
        (bytes memory pk, bytes memory blob) = _keygen(EDGE_SEED);
        address creator = address(entryPoint.senderCreator());

        bytes memory shortPk = new bytes(1311);
        vm.prank(creator);
        vm.expectRevert(PQAgentFactory.BadPublicKey.selector);
        factory.createAccount(shortPk, blob, SALT, "Atlas");

        bytes memory shortBlob = new bytes(20544);
        vm.prank(creator);
        vm.expectRevert(PQAgentFactory.BadBlob.selector);
        factory.createAccount(pk, shortBlob, SALT, "Atlas");

        bytes memory badLead = bytes.concat(blob);
        badLead[0] = 0xef;
        vm.prank(creator);
        vm.expectRevert(PQAgentFactory.BadBlob.selector);
        factory.createAccount(pk, badLead, SALT, "Atlas");

        vm.prank(creator);
        vm.expectRevert(PQAgentFactory.BadName.selector);
        factory.createAccount(pk, blob, SALT, "");

        vm.prank(creator);
        vm.expectRevert(PQAgentFactory.BadName.selector);
        factory.createAccount(pk, blob, SALT, "123456789012345678901234567890123"); // 33 bytes
    }

    function test_createAccountIsIdempotent() public {
        (bytes memory pk, bytes memory blob) = _keygen(EDGE_SEED);
        PQAgentAccount first = _create(pk, blob, SALT, "Atlas");
        vm.recordLogs();
        PQAgentAccount second = _create(pk, blob, SALT, "Renamed");
        assertEq(address(first), address(second));
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i = 0; i < logs.length; i++) {
            assertTrue(logs[i].topics[0] != PQAgentFactory.AgentDeployed.selector, "no second AgentDeployed");
        }
    }

    function test_blobIsSharedAcrossSaltsButAccountsDiffer() public {
        (bytes memory pk, bytes memory blob) = _keygen(EDGE_SEED);
        PQAgentAccount a = _create(pk, blob, bytes32(uint256(1)), "One");
        PQAgentAccount b = _create(pk, blob, bytes32(uint256(2)), "Two");
        assertTrue(address(a) != address(b));
        assertEq(a.pkBlob(), b.pkBlob(), "one blob contract per key");
        assertEq(a.pkBlob().code.length, 20545);
    }

    // --------------------------------------------------------- address derivation

    function testFuzz_getAddressIsCreate2OfAccountInitCode(bytes32 ownerKeyHash, address pkBlob, bytes32 salt) public view {
        bytes memory init = abi.encodePacked(
            type(PQAgentAccount).creationCode, abi.encode(address(entryPoint), address(verifier), ownerKeyHash, pkBlob)
        );
        assertEq(factory.getAddress(ownerKeyHash, pkBlob, salt), vm.computeCreate2Address(salt, keccak256(init), address(factory)));
    }

    function test_blobAddressMatchesJsClient() public {
        (, bytes memory blob) = _keygen(EDGE_SEED);
        string[] memory cmd = new string[](5);
        cmd[0] = "node";
        cmd[1] = "test/ffi/pq.mjs";
        cmd[2] = "blobaddr";
        cmd[3] = vm.toString(EDGE_SEED);
        cmd[4] = vm.toString(address(factory));
        address fromJs = abi.decode(vm.ffi(cmd), (address));
        assertEq(factory.blobAddress(blob), fromJs);
    }

    // ------------------------------------------------- degenerate-key floor (fuzz)

    /// Independent reference: bit-by-bit over the 10-bit little-endian coefficients.
    function _referenceNonDegenerate(bytes memory pk) internal pure returns (bool) {
        uint256 q = 8380417;
        uint256 large;
        for (uint256 i = 0; i < 1024; i++) {
            uint256 v;
            for (uint256 b = 0; b < 10; b++) {
                uint256 bit = 10 * i + b;
                v |= ((uint256(uint8(pk[32 + bit / 8])) >> (bit % 8)) & 1) << b;
            }
            uint256 t = v << 13;
            uint256 lift = t > q / 2 ? q - t : t;
            if (lift > (q - 1) / 88) large++;
        }
        return large >= 512;
    }

    function testFuzz_isNonDegenerateMatchesReference(uint256 seed, uint8 mode) public view {
        bytes memory pk = new bytes(1312);
        for (uint256 i = 0; i < 1312; i += 32) {
            bytes32 r = keccak256(abi.encode(seed, i));
            for (uint256 j = 0; j < 32 && i + j < 1312; j++) {
                uint8 x = uint8(r[j]);
                // Bias toward the floor's threshold: low nibbles give small coefficients.
                pk[i + j] = bytes1(mode % 3 == 0 ? x : mode % 3 == 1 ? x & 0x0f : x | 0xf0);
            }
        }
        assertEq(factory.isNonDegenerate(pk), _referenceNonDegenerate(pk));
    }

    // ------------------------------------------------------- malformed signatures

    function testFuzz_wrongLengthSignatureFailsValidationWithoutReverting(uint16 len) public {
        (PQAgentAccount account,) = _deployAgent(EDGE_SEED);
        vm.assume(len != 1312 + 2420);
        len = uint16(bound(len, 0, 8000));
        PackedUserOperation memory op =
            _op(address(account), 1, "", abi.encodeCall(PQAgentAccount.execute, (recipient, 1, "")));
        op.signature = new bytes(len);
        vm.expectRevert(abi.encodeWithSelector(IEntryPoint.FailedOp.selector, 0, "AA24 signature error"));
        _handle(op);
    }

    function test_revertingFallbackVerifierMeansRejectedNotReverted() public {
        (PQAgentAccount account,) = _deployAgent(EDGE_SEED);
        vm.etch(address(verifier), address(new Reverter()).code);
        PackedUserOperation memory op =
            _op(address(account), 1, "", abi.encodeCall(PQAgentAccount.execute, (recipient, 1, "")));
        op.signature = _sign(EDGE_SEED, entryPoint.getUserOpHash(op));
        vm.expectRevert(abi.encodeWithSelector(IEntryPoint.FailedOp.selector, 0, "AA24 signature error"));
        _handle(op);
    }

    function test_erc1271WrongLengthIsInvalidNotRevert() public {
        (PQAgentAccount account,) = _deployAgent(EDGE_SEED);
        assertEq(account.isValidSignature(bytes32(0), hex"1234"), bytes4(0xffffffff));
    }

    function test_erc1271SignatureDoesNotReplayAcrossAccountsSharingAKey() public {
        (bytes memory pk, bytes memory blob) = _keygen(EDGE_SEED);
        PQAgentAccount a = _create(pk, blob, bytes32(uint256(1)), "One");
        PQAgentAccount b = _create(pk, blob, bytes32(uint256(2)), "Two");
        bytes32 hash = keccak256("statement");
        bytes memory sigForA = _sign(EDGE_SEED, a.erc1271Digest(hash));
        assertEq(a.isValidSignature(hash, sigForA), bytes4(0x1626ba7e));
        assertEq(b.isValidSignature(hash, sigForA), bytes4(0xffffffff));
    }

    // -------------------------------------------------------------- execution

    function test_batchIsAtomicAndAFailedCallFailsTheOpNotTheBundle() public {
        (PQAgentAccount account,) = _deployAgent(EDGE_SEED);
        uint256 before = recipient.balance;
        PQAgentAccount.Call[] memory calls = new PQAgentAccount.Call[](2);
        calls[0] = PQAgentAccount.Call(recipient, 0.001 ether, "");
        calls[1] = PQAgentAccount.Call(address(new Reverter()), 0, hex"01");
        PackedUserOperation memory op =
            _op(address(account), 1, "", abi.encodeCall(PQAgentAccount.executeBatch, (calls)));
        op.signature = _sign(EDGE_SEED, entryPoint.getUserOpHash(op));
        vm.recordLogs();
        _handle(op); // handleOps itself succeeds; the bundler is paid
        assertEq(recipient.balance, before, "first call rolled back with the second");
        assertEq(entryPoint.getNonce(address(account), 0), 2, "nonce still consumed");
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bool sawFailure;
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].topics[0] == IEntryPoint.UserOperationEvent.selector) {
                (, bool success,,) = abi.decode(logs[i].data, (uint256, bool, uint256, uint256));
                assertFalse(success);
                sawFailure = true;
            }
        }
        assertTrue(sawFailure);
    }

    function test_accountAcceptsPlainTransfers() public {
        (PQAgentAccount account,) = _deployAgent(EDGE_SEED);
        uint256 before = address(account).balance;
        (bool ok,) = payable(address(account)).call{value: 1 ether}("");
        assertTrue(ok);
        assertEq(address(account).balance, before + 1 ether);
    }

    // ------------------------------------------------------ full withdrawal (deposit + balance)

    /// Mirrors shared/agent-wallet.js planWithdrawAll.
    function _plan(uint256 balance, uint256 deposit, uint256 prefund)
        internal
        pure
        returns (uint256 fromDeposit, uint256 fromBalance)
    {
        fromDeposit = deposit > prefund ? deposit - prefund : 0;
        uint256 shortfall = prefund > deposit ? prefund - deposit : 0;
        fromBalance = balance > shortfall ? balance - shortfall : 0;
    }

    function _withdrawAll(PQAgentAccount account, address payable to) internal returns (uint256 sent) {
        PackedUserOperation memory op = _op(address(account), entryPoint.getNonce(address(account), 0), "", "");
        uint256 prefund = (2_000_000 + 200_000 + 200_000) * 1 gwei; // _op's limits at 1 gwei
        (uint256 fromDeposit, uint256 fromBalance) =
            _plan(address(account).balance, entryPoint.balanceOf(address(account)), prefund);
        PQAgentAccount.Call[] memory calls = new PQAgentAccount.Call[](fromDeposit > 0 ? 2 : 1);
        uint256 i;
        if (fromDeposit > 0) {
            calls[i++] = PQAgentAccount.Call(
                address(entryPoint), 0, abi.encodeWithSignature("withdrawTo(address,uint256)", to, fromDeposit)
            );
        }
        calls[i] = PQAgentAccount.Call(to, fromBalance, "");
        op.callData = abi.encodeCall(PQAgentAccount.executeBatch, (calls));
        op.signature = _sign(EDGE_SEED, entryPoint.getUserOpHash(op));
        uint256 before = to.balance;
        _handle(op);
        sent = to.balance - before;
        assertEq(sent, fromDeposit + fromBalance, "recipient got exactly the plan");
        assertEq(address(account).balance, 0, "balance fully withdrawn");
        assertLt(entryPoint.balanceOf(address(account)), prefund, "only this op's unused prefund stays");
    }

    function test_withdrawAllDrainsDepositAndBalanceWhenDepositCoversPrefund() public {
        (PQAgentAccount account,) = _deployAgent(EDGE_SEED);
        entryPoint.depositTo{value: 0.5 ether}(address(account));
        address payable to = payable(makeAddr("owner"));
        uint256 sent = _withdrawAll(account, to);
        assertGt(sent, 0.5 ether, "deposit came back");
    }

    function test_withdrawAllUsesBalanceWhenDepositIsShort() public {
        (PQAgentAccount account,) = _deployAgent(EDGE_SEED);
        assertLt(entryPoint.balanceOf(address(account)), (2_000_000 + 200_000 + 200_000) * 1 gwei);
        address payable to = payable(makeAddr("owner"));
        _withdrawAll(account, to);
    }
}
