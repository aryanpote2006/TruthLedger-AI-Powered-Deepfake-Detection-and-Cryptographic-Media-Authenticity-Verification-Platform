# TruthLedger Blockchain Documentation

## Smart Contract Specification
- **Contract:** `TruthLedgerRegistry` (`blockchain/contracts/TruthLedgerRegistry.sol`)
- **Compiler:** Solidity `0.8.24` (with optimizer `runs: 200`)
- **Standards:** OpenZeppelin `@openzeppelin/contracts` (`Ownable`, `Pausable`)

### Key Functions
- `registerFingerprint(bytes32 sha256Hash, string modality, string mediaRefId)`: Registers a non-zero 32-byte SHA-256 digest once (`FingerprintAlreadyRegistered` prevents overwrite), emits `FingerprintRegistered`, and stores `registrar`, `block.timestamp`, `modality`, and opaque `mediaRefId`.
- `verifyFingerprint(bytes32 sha256Hash)`: View function returning `(exists, registrar, timestamp, modality, mediaRefId)`.
- `compareFingerprint(bytes32 submittedHash, bytes32 expectedHash)`: View helper returning `(hashesMatch, submittedRegistered, expectedRegistered)`.
- `pause()` / `unpause()`: Owner-controlled emergency pause.

## Network Configurations (`blockchain/hardhat.config.ts`)
- **Local Development:** `hardhat` & `localhost` (`http://127.0.0.1:8545`, Chain ID `31337`).
- **Polygon Amoy Testnet:** `polygonAmoy` (`Chain ID 80002`, `POLYGON_AMOY_RPC_URL`).
- **Polygon Mainnet:** `polygon` (`Chain ID 137`, `POLYGON_MAINNET_RPC_URL`).

## Truthfulness & Verification Rules
- A transaction is recorded as `CONFIRMED` in PostgreSQL **only** after `tx.wait()` yields a mined receipt with `status === 1`.
- TruthLedger never fabricates transaction hashes or simulates on-chain confirmations.
- Blockchain registration anchors a timestamped fingerprint record; it does not prove that the original media file is truthful or unmanipulated.
