# TruthLedger — Phase 7 Initial Blockchain Architecture & Security Audit

**Generated:** 2026-12-13  
**Scope:** End-to-end technical and security audit of TruthLedger's existing smart contract, Hardhat configuration, Express blockchain service/routes, Prisma schema, PDF reporting, frontend displays, and environment configuration prior to Phase 7 hardening.

---

## 1. Existing Functional Baseline (Verified in Repository)

1. **Solidity Smart Contract ([TruthLedgerRegistry.sol](file:///C:/Users/ARYAN%20POTE/OneDrive/Desktop/Activity%201/blockchain/contracts/TruthLedgerRegistry.sol)):**
   - Solidity `0.8.24`, OpenZeppelin v5 (`Ownable`, `Pausable`).
   - Stores only minimal fingerprint tuples (`bytes32 sha256Hash`, `address registrar`, `uint64 timestamp`, `string modality`, `string mediaRefId`, `bool exists`) — never raw media files, EXIF, or GPS coordinates.
   - Prevents `bytes32(0)` (`ZeroHashNotAllowed`), constrains modality string length (`1..16`), reverts duplicates (`FingerprintAlreadyRegistered`), emits `FingerprintRegistered`, and provides `verifyFingerprint`, `compareFingerprint`, `totalRegistered`, `hashAtIndex`, `pause`, `unpause`.
   - Local deployment artifact verified at [localhost.json](file:///C:/Users/ARYAN%20POTE/OneDrive/Desktop/Activity%201/blockchain/deployments/localhost.json): Network `localhost`, Chain ID `31337`, address `0x5FbDB2315678afecb367f032d93F642f64180aa3`, deployer `0xf39Fd6e51aad88F6F4ce6B8827279cffFb92266`, block `1`. Note: local Hardhat is ephemeral dev infrastructure, NOT a public mainnet/testnet.
2. **Hardhat & Environment Config ([hardhat.config.ts](file:///C:/Users/ARYAN%20POTE/OneDrive/Desktop/Activity%201/blockchain/hardhat.config.ts), [.env.example](file:///C:/Users/ARYAN%20POTE/OneDrive/Desktop/Activity%201/.env.example)):**
   - Pre-configured network stubs for `hardhat` (`31337`), `localhost` (`31337`), `polygonAmoy` (`80002`), and `polygon` (`137`). `.env` is verified `.gitignore`-excluded; local `.env` sets `BLOCKCHAIN_ENABLED=true`, `BLOCKCHAIN_NETWORK=hardhat-local`, `BLOCKCHAIN_CHAIN_ID=31337`, `BLOCKCHAIN_RPC_URL=http://127.0.0.1:8545`, `BLOCKCHAIN_SIGNER_PRIVATE_KEY` (set locally), while `CONTRACT_ADDRESS`, `POLYGON_AMOY_RPC_URL`, and `POLYGON_MAINNET_RPC_URL` remain unset.
3. **Express Service, Routes & BullMQ Worker:**
   - Refuses Hardhat's well-known dev private key outside `hardhat-local` development mode (`blockchainService.ts` lines 131-141).
   - `blockchain.ts` enforces ownership + RBAC on `POST /register` and `GET /transaction/:id`, writes `PENDING -> CONFIRMED | FAILED` records in `BlockchainRecord`, logs `BLOCKCHAIN_FINGERPRINT_REGISTERED` in `AuditLog`, and never returns private keys.
   - Existing `workers/index.ts` binds `QUEUE_NAMES.BLOCKCHAIN_REGISTRATION` worker cleanly.
   - `admin.ts` exposes live `getBlockchainHealth()` and DB counts (`totalBlockchainRecords`, `confirmedBlockchainRecords`).
   - Existing Hardhat test suite (`4/4` passing) and Phase 5 tests (`backend` `54/54` including fail-closed & registration tests) pass.

---

## 2. Security Gaps, Bugs & Reliability Deficiencies Identified

| Area | Finding / Defect | Severity | Technical Detail |
|---|---|---|---|
| **Network & Chain Validation** | Missing pre-flight Chain ID & Contract bytecode verification in `registerFingerprintOnChain` / `verifyFingerprintOnChain` | **HIGH** | `blockchainService.ts` submits signed transactions without checking `net.chainId === env.blockchainChainId` or verifying `provider.getCode(contractAddress) !== "0x"`. Wrong RPC or stale `CONTRACT_ADDRESS` fails ambiguously instead of rejecting with `WRONG_NETWORK` / `WRONG_CONTRACT`. |
| **Event & Receipt Verification** | Receipt verification ignores emitted contract logs, `to` target, and gas/block telemetry | **HIGH** | `registerFingerprintOnChain` only checks `receipt.status === 1` without parsing `FingerprintRegistered` from `receipt.logs`, verifying log emitter equals `contractAddress`, confirming emitted `sha256Hash` & `registrar` match, or recording `blockHash`, `gasUsed`, and confirmations. |
| **Concurrency & Idempotency** | Race condition & wallet nonce collision on concurrent `POST /register` | **HIGH** | `blockchain.ts` only checks existing `CONFIRMED` rows. Concurrent requests create multiple `PENDING` rows and race `ethers.Wallet` nonces or revert on duplicate fingerprint instead of coalescing around active `PENDING`/`SUBMITTED`/`CONFIRMING` transactions with serialized signer nonces. |
| **Transaction Lifecycle & DB Schema** | Incomplete lifecycle states & missing on-chain telemetry columns | **MEDIUM** | `BlockchainStatus` lacks `SUBMITTED`, `CONFIRMING`, `REVERTED`, `UNKNOWN`, `REORGED`, plus fields for `blockHash`, `gasUsed`, `effectiveGasPriceWei`, `confirmations`, `eventVerified`, `failureCode`, `reconciledAt`. |
| **Reconciliation & Restart Recovery** | No database-vs-chain reconciliation mechanism | **HIGH** | If backend restarts while a transaction is submitted/confirming or a Hardhat node restarts cleanly (`localhost`), orphan `PENDING` or diverged `CONFIRMED` records remain unchecked. No reconciliation worker/endpoint exists. |
| **Access Control on Smart Contract** | No optional registrar allowlist & unbounded `mediaRefId` string | **MEDIUM** | `TruthLedgerRegistry.sol` allows unbounded/empty `mediaRefId` strings and lacks owner-managed `authorizedRegistrars` + `openRegistration` toggle (`setAuthorizedRegistrar`) and explicit zero-address checks. |
| **Verify Route Privacy Leak** | `GET /api/v1/blockchain/verify/:hash` returns raw `databaseRecord` cross-user | **MEDIUM** | `verify/:hash` fetches `prisma.blockchainRecord.findFirst({ where: { sha256Hash: hash } })` without redacting non-owned `userId`/`mediaId` references for standard users. |
| **Provider Reuse & Timeouts** | Unbounded `JsonRpcProvider` instantiation per call & no RPC timeouts | **MEDIUM** | New provider constructed on every `getBlockchainHealth`, `registerFingerprintOnChain`, and `verifyFingerprintOnChain` call without connection reuse, timeouts, or explicit `estimateGas` validation. |
| **Task I API Coverage** | Missing standardized blockchain routes | **LOW** | Existing routes only cover `/status`, `/records`, `/register`, `/verify/:hash`, `/transaction/:id`. Missing `/records/:evidenceId`, `POST /verify`, `/transactions/:txHash`, `/history/:evidenceId`, `/network`, `POST /reconcile`. |
| **Frontend & Admin UX** | Missing detailed lifecycle states, network classification warnings, & reconciliation controls | **MEDIUM** | `AnalysisWorkspace.tsx`, `UserDashboardPages.tsx`, and `AdminPages.tsx` lack local-vs-public network badges, pending/reverted/confirming states, gas/blockHash/tx inspect details, failed/pending counts, and admin reconciliation trigger. |
| **PDF Report Wording** | Section 8 omits required event verification status, confirmation count, and standardized status phrases | **LOW** | `reportService.ts` should explicitly distinguish `"Not registered on the configured blockchain network."`, `"Blockchain verification could not be completed."`, `"Blockchain registration is pending confirmation."`, and the required media-truth disclaimer. |

---

## 3. Corrective Implementation Plan (Preserving All Phase 1–6 Functionality)

1. **Smart Contract Hardening (`blockchain/`):** Update `TruthLedgerRegistry.sol` preserving exact `FingerprintRegistered`, `verifyFingerprint`, `compareFingerprint`, `totalRegistered` ABI while adding OZ `ReentrancyGuard`, `InvalidMediaRefId` bounds (`1..128`), `ZeroAddressNotAllowed`, owner-managed `authorizedRegistrars` + `openRegistration` flag (`setAuthorizedRegistrar`, `setOpenRegistration`, `isAuthorizedRegistrar`), compile & expand contract tests cleanly, and redeploy cleanly to local Hardhat when verifying live.
2. **Additive Prisma Schema Enhancement (`backend/prisma/`):** Non-destructive additive migration adding enum values (`SUBMITTED`, `CONFIRMING`, `REVERTED`, `UNKNOWN`, `REORGED`) to `BlockchainStatus` and optional audit/receipt telemetry fields (`blockHash`, `gasUsed`, `effectiveGasPriceWei`, `confirmations`, `eventVerified`, `failureCode`, `submittedAt`, `lastVerifiedAt`, `reconciledAt`) on `BlockchainRecord` — zero existing rows altered or deleted.
3. **Production-Hardened `blockchainService.ts` + Signer Abstraction + `blockchainReconciliation.ts`:**
   - Reuse cached `JsonRpcProvider` keyed by RPC URL, add explicit RPC timeouts (`BLOCKCHAIN_RPC_TIMEOUT_MS`), fail closed on wrong `chainId` (`WRONG_NETWORK`) or missing contract bytecode (`WRONG_CONTRACT`).
   - Add `BlockchainSignerProvider` abstraction cleanly separating local env key signing (`LocalEnvSignerProvider` restricted solely to `hardhat-local` or explicit configured testnets with secret-leak guards) from future HSM/KMS integration.
   - Implement gas estimation (`estimateGas`), process-wide serialized nonce lock, `BLOCKCHAIN_CONFIRMATIONS` wait, strict `FingerprintRegistered` receipt log parsing & verification, complete verification classifications (`REGISTERED_AND_VERIFIED`, `NOT_REGISTERED`, `FINGERPRINT_MISMATCH`, `WRONG_NETWORK`, `WRONG_CONTRACT`, `TRANSACTION_FAILED`, `TRANSACTION_PENDING`, `EVENT_MISMATCH`, `RPC_UNAVAILABLE`, `VERIFICATION_UNCERTAIN`), and repeatable idempotent reconciliation service (also exposed via BullMQ `QUEUE_NAMES.BLOCKCHAIN_REGISTRATION` cleanly).
4. **Express API & Security (`blockchain.ts`, `admin.ts`):** Harden existing routes (ownership filter on `verify/:hash`, atomic duplicate/concurrent registration coalescing, audit logs) and add all Task I routes (`/records/:evidenceId`, `POST /verify`, `/transactions/:txHash`, `/history/:evidenceId`, `/network`, `POST /reconcile`) plus admin pending/failed/reconciled telemetry.
5. **12-Section PDF & Frontend UI (`reportService.ts`, `AnalysisWorkspace.tsx`, `UserDashboardPages.tsx`, `AdminPages.tsx`):** Surface accurate lifecycle states, verification outcome enums, local Hardhat vs public blockchain disclosures, reconciliation trigger for `ADMIN`, and exact Task K report wording.
6. **Verify Everything & Document:** Run Hardhat tests, backend unit/integration/security tests, frontend tests/build, Python/RAG/MCP regressions, live 9-service E2E (`tests/e2e_phase7_blockchain.py`), and publish all 8 required Phase 7 documents.

**Files Explicitly Kept Unchanged (Outside Phase 7 Scope):** Python AI detectors (`ai-service/pipelines/analyzers.py`), Phase 6 deep forensics modules (`ai-service/pipelines/forensic_*.py`), RAG engine (`rag-service/`), PostgreSQL user/media/analysis/forensic tables.
