// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IEntryPoint} from "@account-abstraction/contracts/interfaces/IEntryPoint.sol";
import {Create2} from "@openzeppelin/contracts/utils/Create2.sol";
import {IMLDSAVerifier} from "./vendor/fireblocks/IMLDSAVerifier.sol";
import {PQAgentAccount} from "./PQAgentAccount.sol";

/// @title PQAgentFactory
/// @notice Deploys an agent's prepared ML-DSA-44 key blob and its PQAgentAccount
///         in one ERC-4337 creation UserOperation.
///
/// The account address is CREATE2(keccak256(publicKey), blob address, salt), and
/// the blob address is CREATE2 of the blob bytes, so an address commits to both
/// the raw key (precompile path) and the prepared key (Solidity path). The client
/// derives the blob from the key (shared/mldsa-blob.js); the full public key is
/// logged in AgentDeployed so anyone can re-derive the blob and compare.
///
/// Before deploying, the factory refuses degenerate keys with the centred-lift
/// floor from the verifier's SAFETY.md section 3.1 (2)(i): a genuine key has
/// about 97% of its t1 coefficients with |lift| > gamma2; the floor is 50%.
contract PQAgentFactory {
    uint256 public constant PUBLIC_KEY_LENGTH = 1312;
    uint256 public constant BLOB_LENGTH = 20545;
    uint256 public constant MAX_NAME_LENGTH = 32;

    uint256 private constant Q = 8380417;
    uint256 private constant GAMMA2 = (Q - 1) / 88;
    uint256 private constant MIN_LARGE_COEFFICIENTS = 512;

    IEntryPoint public immutable entryPoint;
    address public immutable senderCreator;
    IMLDSAVerifier public immutable verifier;

    event AgentDeployed(
        address indexed account, bytes32 indexed ownerKeyHash, address pkBlob, string name, bytes publicKey
    );

    error OnlySenderCreator();
    error BadPublicKey();
    error DegenerateKey();
    error BadBlob();
    error BadName();
    error BlobDeployFailed();

    constructor(IEntryPoint entryPoint_, IMLDSAVerifier verifier_) {
        entryPoint = entryPoint_;
        senderCreator = address(entryPoint_.senderCreator());
        verifier = verifier_;
    }

    function blobAddress(bytes calldata blob) public view returns (address) {
        return Create2.computeAddress(bytes32(0), keccak256(_blobInitCode(blob)));
    }

    function getAddress(bytes32 ownerKeyHash, address pkBlob, bytes32 salt) public view returns (address) {
        bytes32 initCodeHash = keccak256(
            abi.encodePacked(type(PQAgentAccount).creationCode, abi.encode(entryPoint, verifier, ownerKeyHash, pkBlob))
        );
        return Create2.computeAddress(salt, initCodeHash);
    }

    function createAccount(bytes calldata publicKey, bytes calldata blob, bytes32 salt, string calldata name)
        external
        returns (PQAgentAccount account)
    {
        if (msg.sender != senderCreator) revert OnlySenderCreator();
        if (publicKey.length != PUBLIC_KEY_LENGTH) revert BadPublicKey();
        if (blob.length != BLOB_LENGTH || blob[0] != 0x00) revert BadBlob();
        if (bytes(name).length == 0 || bytes(name).length > MAX_NAME_LENGTH) revert BadName();
        if (!isNonDegenerate(publicKey)) revert DegenerateKey();

        bytes32 ownerKeyHash = keccak256(publicKey);
        address pkBlob = _deployBlob(blob);
        address predicted = getAddress(ownerKeyHash, pkBlob, salt);
        if (predicted.code.length != 0) return PQAgentAccount(payable(predicted));

        account = new PQAgentAccount{salt: salt}(entryPoint, verifier, ownerKeyHash, pkBlob);
        emit AgentDeployed(address(account), ownerKeyHash, pkBlob, name, publicKey);
    }

    /// @notice Centred-lift floor on t1 (SAFETY.md 3.1 (2)(i)). t1 is 1024
    ///         ten-bit little-endian coefficients after the 32-byte rho.
    function isNonDegenerate(bytes calldata publicKey) public pure returns (bool) {
        if (publicKey.length != PUBLIC_KEY_LENGTH) return false;
        uint256 large;
        unchecked {
            // 5 bytes hold 4 coefficients; 256 groups.
            for (uint256 g = 0; g < 256; g++) {
                uint256 o = 32 + g * 5;
                uint256 packed = uint256(uint8(publicKey[o])) | (uint256(uint8(publicKey[o + 1])) << 8)
                    | (uint256(uint8(publicKey[o + 2])) << 16) | (uint256(uint8(publicKey[o + 3])) << 24)
                    | (uint256(uint8(publicKey[o + 4])) << 32);
                for (uint256 s = 0; s < 4; s++) {
                    uint256 t = ((packed >> (10 * s)) & 0x3ff) << 13; // v * 2^13 <= q - 1, no reduction needed
                    uint256 magnitude = t > Q / 2 ? Q - t : t;
                    if (magnitude > GAMMA2) large++;
                }
            }
        }
        return large >= MIN_LARGE_COEFFICIENTS;
    }

    function _deployBlob(bytes calldata blob) private returns (address pkBlob) {
        pkBlob = blobAddress(blob);
        if (pkBlob.code.length != 0) return pkBlob;
        bytes memory initCode = _blobInitCode(blob);
        address deployed;
        assembly ("memory-safe") {
            deployed := create2(0, add(initCode, 0x20), mload(initCode), 0)
        }
        if (deployed != pkBlob || deployed.code.length != BLOB_LENGTH) revert BlobDeployFailed();
    }

    /// @dev PUSH2 len, DUP1, PUSH1 0x0a, RETURNDATASIZE, CODECOPY, RETURNDATASIZE, RETURN, then the blob.
    function _blobInitCode(bytes calldata blob) private pure returns (bytes memory) {
        return abi.encodePacked(hex"61", uint16(blob.length), hex"80600a3d393df3", blob);
    }
}
