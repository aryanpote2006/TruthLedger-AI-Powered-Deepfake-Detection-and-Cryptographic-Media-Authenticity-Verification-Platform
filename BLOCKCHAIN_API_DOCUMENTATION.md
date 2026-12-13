# TruthLedger — Blockchain API Documentation

**Base URL Prefix:** `/api/v1/blockchain`  
**Router Source:** [blockchain.ts](file:///C:/Users/ARYAN%20POTE/OneDrive/Desktop/Activity%201/backend/src/routes/blockchain.ts)  
**Authentication:** Every route requires `Authorization: Bearer <accessToken>` (`requireAuth`).

---

## 1. Standardized Verification Outcomes

Every verification endpoint returns one of these authoritative `VerificationOutcome` enum values:
- `REGISTERED_AND_VERIFIED` — On-chain storage AND emitted `FingerprintRegistered` event match contract address, chain ID, and SHA-256 digest.
- `NOT_REGISTERED` — Digest or transaction hash does not exist on the configured chain/contract.
- `FINGERPRINT_MISMATCH` — Submitted digest disagrees with expected DB/contract record.
- `WRONG_NETWORK` — Connected RPC `chainId` does not match `BLOCKCHAIN_CHAIN_ID` (or configured network policy).
- `WRONG_CONTRACT` — Target contract address is unconfigured or contains zero bytecode (`0x`).
- `TRANSACTION_FAILED` — Transaction reverted or receipt `status !== 1`.
- `TRANSACTION_PENDING` — Transaction broadcast (`txHash` exists) but not yet mined/confirmed.
- `EVENT_MISMATCH` — Transaction succeeded on-chain but lacks a matching `FingerprintRegistered` event from the expected contract/digest.
- `RPC_UNAVAILABLE` — RPC connection refused or request timed out.
- `VERIFICATION_UNCERTAIN` — Transient or partial RPC failure preventing definitive proof.

---

## 2. Endpoints

### `GET /api/v1/blockchain/status`
Returns live RPC health, network classification (`isLocalDevelopmentChain`, `isPublicBlockchain`, `networkEnvironmentLabel`), deployed `contractAddress`, active `blockNumber`, `totalRegistered`, `contractPaused`, or structured error code if RPC/contract is down.

### `GET /api/v1/blockchain/network`
Returns `getBlockchainHealth()` combined with PostgreSQL `BlockchainRecord` counts grouped by `status` (`countsByStatus`).

### `GET /api/v1/blockchain/records`
Lists recent up to 100 `BlockchainRecord` rows with linked media metadata. Filtered to `req.user.id` for `USER`/`RESEARCHER`, or all records for `ADMIN`/`INVESTIGATOR`.

### `GET /api/v1/blockchain/records/:evidenceId`
Resolves either a `Media.id` or `Evidence.id`, enforces ownership (`403` for non-owners unless `ADMIN`/`INVESTIGATOR`), and returns `{ mediaId, sha256Hash, latestRecord, records, networkInfo }`.

### `GET /api/v1/blockchain/history/:evidenceId`
Returns chronological `BlockchainRecord` history matching `mediaId` or `sha256Hash` for an authorized evidence item (`403` otherwise).

### `POST /api/v1/blockchain/register`
Registers an uploaded media item's authoritative PostgreSQL SHA-256 hash on-chain.
- **Request Body:** `{ "mediaId": "<cuid>", "async": false }` (`async` optional, defaults synchronous with pre-flight gas check + event confirmation wait).
- **Idempotency & Concurrency:**
  - If an active `CONFIRMED` record exists for that SHA-256 digest, returns `200` with `{ alreadyRegistered: true, record }`.
  - If `PENDING` / `SUBMITTED` / `CONFIRMING`, returns `202` with `{ alreadyPending: true, record }`.
  - If `async: true`, enqueues job `blockchain-reg-<sha256>` on BullMQ queue `blockchain-registration` and returns `202`.
- **Synchronous Success (`201 Created`):** Returns `{ record, networkInfo }` after `wait(confirmations)` succeeds and `FingerprintRegistered` is verified.
- **Pending Timeout (`202 Accepted`):** Returns `{ record, pendingConfirmation: true }` if broadcast succeeded but confirmation wait timed out.
- **Permanent/RPC Failures (`4xx` / `502` / `503`):** Persists `FAILED` or `REVERTED` status, logs `BLOCKCHAIN_FINGERPRINT_FAILED`, and never returns synthetic hashes.

### `POST /api/v1/blockchain/verify`
Performs authoritative on-chain lookup and optional transaction event verification.
- **Request Body:** At least one of `{ "mediaId"?: string, "sha256Hash"?: string, "transactionHash"?: string }`. When `mediaId` is provided, enforces ownership and uses the stored DB `Media.sha256Hash` as authoritative reference.
- **Response (`200 OK`):** `{ outcome, sha256Hash, onChain, transactionInspection, databaseRecord, mismatchDetected, note }` where `note` states blockchain proves timestamped hash existence rather than media truthfulness.

### `GET /api/v1/blockchain/verify/:hash`
Verifies any valid 64-char hex digest against `TruthLedgerRegistry.verifyFingerprint()` and returns owned `databaseRecord` (if confirmed for the caller, or all for `ADMIN`/`INVESTIGATOR`), setting `mismatchDetected: true` when DB shows `CONFIRMED` while chain reports `NOT_REGISTERED`.

### `GET /api/v1/blockchain/transactions/:txHash`
Inspects a `0x`-prefixed 64-byte transaction hash via `verifyTransactionByHash()`, enforcing record ownership (`403`/`404`) and returning `emittedDigest`, `registrar`, `blockNumber`, `confirmations`, `gasUsed`, and `outcome`.

### `GET /api/v1/blockchain/transaction/:id`
Fetches a specific `BlockchainRecord` by DB `id` or `transactionHash` (`403` if unowned) and refreshes live `onChainVerification`.

### `POST /api/v1/blockchain/reconcile`
**Roles:** `ADMIN`, `INVESTIGATOR` (`403` for `USER`/`RESEARCHER`).  
Runs `reconcileBlockchainRecords(req.user.id)` to audit unsettled (`PENDING`, `SUBMITTED`, `CONFIRMING`, `UNKNOWN`) and up to 25 recent `CONFIRMED` records against live RPC state, returning `{ summary }`.
