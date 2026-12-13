// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/**
 * @title TruthLedgerRegistry
 * @notice Tamper-evident registry of SHA-256 media fingerprints.
 *         Stores ONLY cryptographic digests, modality labels, opaque reference IDs,
 *         registrant addresses, and block timestamps — never raw media, EXIF, or GPS.
 *         On-chain registration demonstrates when a digest was anchored; it does NOT
 *         prove that the underlying media is genuine or free from manipulation.
 */
contract TruthLedgerRegistry is Ownable, Pausable, ReentrancyGuard {
    struct FingerprintRecord {
        bytes32 sha256Hash;
        address registrar;
        uint64 timestamp;
        string modality;
        string mediaRefId;
        bool exists;
    }

    mapping(bytes32 => FingerprintRecord) private _records;
    bytes32[] private _registeredHashes;
    mapping(address => bool) private _authorizedRegistrars;
    bool public openRegistration;

    error ZeroHashNotAllowed();
    error ZeroAddressNotAllowed();
    error InvalidModality();
    error InvalidMediaRefId();
    error FingerprintAlreadyRegistered(bytes32 sha256Hash);
    error UnauthorizedRegistrar(address account);

    event FingerprintRegistered(
        bytes32 indexed sha256Hash,
        address indexed registrar,
        uint64 timestamp,
        string modality,
        string mediaRefId
    );
    event RegistrarAuthorizationUpdated(address indexed account, bool allowed);
    event OpenRegistrationUpdated(bool enabled);

    constructor(address initialOwner) Ownable(initialOwner) {
        if (initialOwner == address(0)) revert ZeroAddressNotAllowed();
        _authorizedRegistrars[initialOwner] = true;
        openRegistration = true;
        emit RegistrarAuthorizationUpdated(initialOwner, true);
        emit OpenRegistrationUpdated(true);
    }

    function registerFingerprint(
        bytes32 sha256Hash,
        string calldata modality,
        string calldata mediaRefId
    ) external whenNotPaused nonReentrant returns (uint64 registeredAt) {
        if (!openRegistration && !_authorizedRegistrars[msg.sender]) {
            revert UnauthorizedRegistrar(msg.sender);
        }
        if (sha256Hash == bytes32(0)) revert ZeroHashNotAllowed();
        if (bytes(modality).length == 0 || bytes(modality).length > 16) revert InvalidModality();
        if (bytes(mediaRefId).length == 0 || bytes(mediaRefId).length > 128) revert InvalidMediaRefId();
        if (_records[sha256Hash].exists) revert FingerprintAlreadyRegistered(sha256Hash);

        uint64 ts = uint64(block.timestamp);
        _records[sha256Hash] = FingerprintRecord({
            sha256Hash: sha256Hash,
            registrar: msg.sender,
            timestamp: ts,
            modality: modality,
            mediaRefId: mediaRefId,
            exists: true
        });
        _registeredHashes.push(sha256Hash);

        emit FingerprintRegistered(sha256Hash, msg.sender, ts, modality, mediaRefId);
        return ts;
    }

    function verifyFingerprint(bytes32 sha256Hash)
        external
        view
        returns (
            bool exists,
            address registrar,
            uint64 timestamp,
            string memory modality,
            string memory mediaRefId
        )
    {
        FingerprintRecord storage rec = _records[sha256Hash];
        return (rec.exists, rec.registrar, rec.timestamp, rec.modality, rec.mediaRefId);
    }

    function compareFingerprint(bytes32 submittedHash, bytes32 expectedHash)
        external
        view
        returns (
            bool hashesMatch,
            bool submittedRegistered,
            bool expectedRegistered
        )
    {
        return (
            submittedHash != bytes32(0) && submittedHash == expectedHash,
            _records[submittedHash].exists,
            _records[expectedHash].exists
        );
    }

    function isAuthorizedRegistrar(address account) external view returns (bool) {
        return openRegistration || _authorizedRegistrars[account];
    }

    function setAuthorizedRegistrar(address account, bool allowed) external onlyOwner {
        if (account == address(0)) revert ZeroAddressNotAllowed();
        _authorizedRegistrars[account] = allowed;
        emit RegistrarAuthorizationUpdated(account, allowed);
    }

    function setOpenRegistration(bool enabled) external onlyOwner {
        openRegistration = enabled;
        emit OpenRegistrationUpdated(enabled);
    }

    function totalRegistered() external view returns (uint256) {
        return _registeredHashes.length;
    }

    function hashAtIndex(uint256 index) external view returns (bytes32) {
        return _registeredHashes[index];
    }

    function pause() external onlyOwner {
        _pause();
    }

    function unpause() external onlyOwner {
        _unpause();
    }
}
