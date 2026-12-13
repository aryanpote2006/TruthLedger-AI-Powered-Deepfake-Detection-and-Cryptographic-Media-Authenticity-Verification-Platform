# TruthLedger — Blockchain Architecture

**Phase:** 7 of 10  
**Contract:** `TruthLedgerRegistry` (Solidity `0.8.24`, EVM target `paris`)  
**Local Dev Deployment:** `localhost` (`chainId 31337`, address `0x5FbDB2315678afecb367f032d93F642f64180aa3`)

---

## 1. Architectural Principles

1. **Privacy-Preserving Minimalism:** Only cryptographic SHA-256 digests (`bytes32`), modality strings (`1..16` bytes), opaque internal `mediaRefId` strings (`1..128` bytes), registrant addresses, and block timestamps leave PostgreSQL for the blockchain. Raw media, filenames, EXIF metadata, GPS coordinates, and user PII never touch the chain.
2. **Gateway Authority:** Only the Express backend (and its authorized BullMQ `blockchain-registration` worker) holds signing capability via `BlockchainSignerProvider`. Neither the React frontend nor Python AI/RAG services ever possess blockchain private keys.
3. **Fail-Closed Verification:** HTTP APIs, PDF reports, and reconciliation jobs never trust transaction hashes alone or frontend claims. Every verification fetches the live transaction receipt, validates `chainId`, verifies smart contract bytecode, parses `FingerprintRegistered` logs emitted specifically by `contractAddress`, and compares the emitted `bytes32` digest against authoritative PostgreSQL `Media.sha256Hash`.
4. **Honest Network Classification:** `getNetworkClassification` explicitly labels Chain ID `31337` (`hardhat-local` / `localhost`) as `isLocalDevelopmentChain: true`, `isPublicBlockchain: false`, and `"Local Hardhat Development Network (Not Public Blockchain)"`.

---

## 2. Component Diagram

```mermaid
flowchart LR
  UI["React Frontend<br/>(AnalysisWorkspace / VerificationHistory / Admin)"] -->|"JWT + REST /api/v1/blockchain/*"| API["Express API Gateway<br/>(blockchain.ts)"]
  API -->|"Idempotent Pending/Submit State"| PG[("PostgreSQL 18<br/>(Prisma BlockchainRecord)")]
  API -->|"Optional async=true Job"| Q["BullMQ Queue<br/>(blockchain-registration)"]
  Q --> W["Worker Process<br/>(workers/index.ts)"]
  API --> BS["blockchainService.ts<br/>(Signer Mutex + Digest Coalescer)"]
  W --> BS
  BS -->|"LocalEnvSignerProvider / Future HSM"| SIG["blockchainSigner.ts"]
  BS -->|"JSON-RPC + Timeouts"| RPC["Hardhat Local (31337) /<br/>Polygon Amoy (80002) / Polygon (137)"]
  RPC -->|"FingerprintRegistered Events"| CTR["TruthLedgerRegistry.sol<br/>(Ownable + Pausable + ReentrancyGuard)"]
  REC["blockchainReconciliation.ts"] --> BS
  REC --> PG
  PDF["reportService.ts<br/>(Section 8)"] --> PG
```

---

## 3. Smart Contract Design ([TruthLedgerRegistry.sol](file:///C:/Users/ARYAN%20POTE/OneDrive/Desktop/Activity%201/blockchain/contracts/TruthLedgerRegistry.sol))

- **Inheritance:** `Ownable`, `Pausable`, `ReentrancyGuard` (OpenZeppelin Contracts v5).
- **State Layout:**
  - `_records`: `mapping(bytes32 => FingerprintRecord)` keyed by 32-byte SHA-256 digest.
  - `_registeredHashes`: append-only `bytes32[]` enumerable index.
  - `_authorizedRegistrars`: `mapping(address => bool)` allowlist seeded with `initialOwner`.
  - `openRegistration`: `bool` (`true` on deployment for dev convenience; owner may toggle off to restrict writes strictly to allowlisted accounts via `setAuthorizedRegistrar`).
- **Custom Errors:** `ZeroHashNotAllowed()`, `ZeroAddressNotAllowed()`, `InvalidModality()`, `InvalidMediaRefId()`, `FingerprintAlreadyRegistered(bytes32 sha256Hash)`, `UnauthorizedRegistrar(address account)`.
- **Events:**
  - `FingerprintRegistered(bytes32 indexed sha256Hash, address indexed registrar, uint64 timestamp, string modality, string mediaRefId)`
  - `RegistrarAuthorizationUpdated(address indexed account, bool allowed)`
  - `OpenRegistrationUpdated(bool enabled)`

---

## 4. Database Lifecycle & State Machine ([schema.prisma](file:///C:/Users/ARYAN%20POTE/OneDrive/Desktop/Activity%201/backend/prisma/schema.prisma))

`BlockchainStatus` enum states persisted in PostgreSQL table `"BlockchainRecord"`:
- `PENDING` — Database row inserted prior to RPC broadcast or queued into BullMQ.
- `SUBMITTED` — Signed transaction broadcast (`tx.hash` and `submittedAt` persisted before mining completes).
- `CONFIRMING` — Transaction mining / awaiting `BLOCKCHAIN_CONFIRMATIONS` depth.
- `CONFIRMED` — Receipt `status === 1`, target `contractAddress` verified, `FingerprintRegistered` event parsed & matched (`eventVerified = true`).
- `REVERTED` — Pre-flight gas estimation reverted or mined receipt had `status !== 1`.
- `FAILED` — Configuration error, RPC rejection prior to broadcast, or permanent operational error.
- `MISMATCH` — On-chain digest/event disagrees with database expectation.
- `UNKNOWN` — RPC connectivity lost or confirmation timed out without final proof.
- `REORGED` — Previously confirmed transaction disappeared (e.g., local Hardhat restart) or `blockHash` changed between reconciliations.

Telemetry columns on `BlockchainRecord`: `transactionHash` (`@unique`), `blockNumber`, `blockHash`, `blockTimestamp`, `gasUsed`, `effectiveGasPrice`, `confirmations`, `eventVerified`, `verificationStatus`, `failureCode`, `errorMessage`, `submittedAt`, `verifiedOnChainAt`, `lastVerifiedAt`, `reconciledAt`.

---

## 5. Concurrency, Serialization & Provider Caching

- `providerCache` (`Map<string, ethers.JsonRpcProvider>`) reuses persistent RPC clients per endpoint instead of recreating TCP connections on every call.
- `signerMutexChain` serializes wallet signing & nonce consumption process-wide when concurrent HTTP or worker calls register different files simultaneously.
- `inFlightRegistrations` (`Map<string, Promise<RegistrationResult>>`) deduplicates simultaneous calls targeting the exact same `(network, bytes32)` tuple, while `blockchain.ts` also checks DB active/confirmed rows before creating a new `BlockchainRecord`.
