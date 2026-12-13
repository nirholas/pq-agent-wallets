// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IAccount} from "@account-abstraction/contracts/interfaces/IAccount.sol";
import {IEntryPoint} from "@account-abstraction/contracts/interfaces/IEntryPoint.sol";
import {PackedUserOperation} from "@account-abstraction/contracts/interfaces/PackedUserOperation.sol";
import {IMLDSAVerifier} from "./vendor/fireblocks/IMLDSAVerifier.sol";

/// @title PQAgentAccount
/// @notice ERC-4337 account for an AI agent, owned by one ML-DSA-44 (FIPS 204) key.
///
/// Signature verification has two paths and picks one per call:
///   1. The BSC PtolemyPQ precompile at 0x71 (BEP-736). Once that fork is live,
///      a STATICCALL to 0x71 returns a 32-byte verdict and that verdict is final.
///   2. Until then 0x71 is an empty account: the call succeeds with no return
///      data, and the account falls back to the Solidity MLDSA44Verifier, which
///      reads this account's prepared key from the `pkBlob` data contract.
/// Both paths verify pure ML-DSA-44 with an empty context over the same 32-byte
/// message, so one signature format works before and after the fork.
///
/// `signature` = publicKey (1312 bytes) || ML-DSA-44 signature (2420 bytes).
/// The public key is bound by `ownerKeyHash = keccak256(publicKey)`.
contract PQAgentAccount is IAccount {
    uint256 internal constant SIG_VALIDATION_FAILED = 1;
    address internal constant ML_DSA_44_PRECOMPILE = address(0x71);
    uint256 internal constant PUBLIC_KEY_LENGTH = 1312;
    uint256 internal constant SIGNATURE_LENGTH = 2420;
    bytes4 internal constant ERC1271_MAGIC_VALUE = 0x1626ba7e;
    bytes4 internal constant ERC1271_INVALID = 0xffffffff;

    IEntryPoint public immutable entryPoint;
    IMLDSAVerifier public immutable fallbackVerifier;
    bytes32 public immutable ownerKeyHash;
    address public immutable pkBlob;

    struct Call {
        address target;
        uint256 value;
        bytes data;
    }

    error OnlyEntryPoint();
    error PrefundFailed();
    error CallFailed(uint256 index, bytes reason);

    constructor(IEntryPoint entryPoint_, IMLDSAVerifier fallbackVerifier_, bytes32 ownerKeyHash_, address pkBlob_) {
        entryPoint = entryPoint_;
        fallbackVerifier = fallbackVerifier_;
        ownerKeyHash = ownerKeyHash_;
        pkBlob = pkBlob_;
    }

    modifier onlyEntryPoint() {
        if (msg.sender != address(entryPoint)) revert OnlyEntryPoint();
        _;
    }

    receive() external payable {}

    function validateUserOp(PackedUserOperation calldata userOp, bytes32 userOpHash, uint256 missingAccountFunds)
        external
        override
        onlyEntryPoint
        returns (uint256 validationData)
    {
        validationData = _verify(userOp.signature, userOpHash) ? 0 : SIG_VALIDATION_FAILED;
        if (missingAccountFunds != 0) {
            (bool paid,) = payable(msg.sender).call{value: missingAccountFunds}("");
            if (!paid) revert PrefundFailed();
        }
    }

    function execute(address target, uint256 value, bytes calldata data) external onlyEntryPoint {
        _call(0, target, value, data);
    }

    function executeBatch(Call[] calldata calls) external onlyEntryPoint {
        for (uint256 i = 0; i < calls.length; i++) {
            _call(i, calls[i].target, calls[i].value, calls[i].data);
        }
    }

    /// @notice ERC-1271. The agent signs `erc1271Digest(hash)`, which binds the
    ///         signature to this account and chain so it cannot be replayed on
    ///         another account that shares the key.
    function isValidSignature(bytes32 hash, bytes calldata signature) external view returns (bytes4) {
        return _verify(signature, erc1271Digest(hash)) ? ERC1271_MAGIC_VALUE : ERC1271_INVALID;
    }

    function erc1271Digest(bytes32 hash) public view returns (bytes32) {
        return keccak256(abi.encodePacked("\x19PQAgentAccount", block.chainid, address(this), hash));
    }

    /// @notice True once the chain serves the ML-DSA-44 precompile (BSC PtolemyPQ).
    function precompileLive() public view returns (bool) {
        (bool ok, bytes memory result) = ML_DSA_44_PRECOMPILE.staticcall("");
        return ok && result.length == 32;
    }

    function _call(uint256 index, address target, uint256 value, bytes calldata data) private {
        (bool ok, bytes memory reason) = target.call{value: value}(data);
        if (!ok) revert CallFailed(index, reason);
    }

    function _verify(bytes calldata signatureData, bytes32 message) private view returns (bool) {
        if (signatureData.length != PUBLIC_KEY_LENGTH + SIGNATURE_LENGTH) return false;
        bytes calldata publicKey = signatureData[:PUBLIC_KEY_LENGTH];
        if (keccak256(publicKey) != ownerKeyHash) return false;
        bytes calldata signature = signatureData[PUBLIC_KEY_LENGTH:];

        (bool ok, bytes memory result) =
            ML_DSA_44_PRECOMPILE.staticcall(abi.encodePacked(publicKey, message, signature));
        if (ok && result.length == 32) return abi.decode(result, (uint256)) == 1;

        try fallbackVerifier.verify(pkBlob, abi.encodePacked(message), signature) returns (bool accepted) {
            return accepted;
        } catch {
            return false;
        }
    }
}
