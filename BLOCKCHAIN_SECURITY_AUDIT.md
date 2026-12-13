# TruthLedger — Blockchain Security Audit

**Audit Date:** 2026-12-13  
**Scope:** Solidity Smart Contract, Key Management, API Authorization, Privacy, Event Verification, & Host Hygiene

---

## 1. Smart Contract Security Assessment

Audited [TruthLedgerRegistry.sol](file:///C:/Users/ARYAN%20POTE/OneDrive/Desktop/Activity%201/blockchain/contracts/TruthLedgerRegistry.sol) (`pragma solidity ^0.8.24`):

| Control | Implementation | Status |
|---|---|---|
| Compiler Overflow Protection | Solidity `0.8.24` built-in checked arithmetic | **Verified** |
| Access Control & Allowlisting | `Ownable(initialOwner)`, `setAuthorizedRegistrar`, `setOpenRegistration`, `isAuthorizedRegistrar`, `UnauthorizedRegistrar` | **Verified** |
| Emergency Circuit Breaker | OpenZeppelin `Pausable` (`pause()`, `unpause()`, `whenNotPaused` on `registerFingerprint`) | **Verified** |
| Reentrancy Defense | OpenZeppelin `ReentrancyGuard` (`nonReentrant` on `registerFingerprint`) | **Verified** |
| Zero-Address Validation | `ZeroAddressNotAllowed()` in constructor and `setAuthorizedRegistrar` | **Verified** |
| Input Bounds & Digest Guards | Rejects `bytes32(0)` (`ZeroHashNotAllowed`), requires `1..16` modality bytes (`InvalidModality`), `1..128` `mediaRefId` bytes (`InvalidMediaRefId`) | **Verified** |
| Replay / Overwrite Defense | Rejects duplicate digest (`FingerprintAlreadyRegistered`); `_records` is immutable once written | **Verified** |
| Privacy On-Chain | Stores zero filenames, zero EXIF, zero GPS coordinates, zero emails, and zero raw file bytes | **Verified** |
| Upgradeability Posture | Immutable non-upgradeable deployment; new versions require explicit migration & contract address update | **Documented** |

All **7/7** Hardhat Mocha tests in [TruthLedgerRegistry.test.ts](file:///C:/Users/ARYAN%20POTE/OneDrive/Desktop/Activity%201/blockchain/test/TruthLedgerRegistry.test.ts) verify these controls directly.

---

## 2. Signer Key & Secret Protection

Audited [blockchainSigner.ts](file:///C:/Users/ARYAN%20POTE/OneDrive/Desktop/Activity%201/backend/src/services/blockchainSigner.ts), [env.ts](file:///C:/Users/ARYAN%20POTE/OneDrive/Desktop/Activity%201/backend/src/config/env.ts), and [.gitignore](file:///C:/Users/ARYAN%20POTE/OneDrive/Desktop/Activity%201/.gitignore):

1. **Key Format & Presence Validation:** `LocalEnvSignerProvider` validates 64-hex private keys and fails closed (`BLOCKCHAIN_SIGNER_PRIVATE_KEY is not configured in .env`) when missing.
2. **Dev Key Containment (`HARDHAT_WELL_KNOWN_DEV_KEY`):** Explicitly blocks Hardhat account `#0`'s well-known private key whenever `targetNetwork !== "hardhat-local"` or `nodeEnv === "production"`. Verified via negative unit tests in [phase5-security-and-verification.test.ts](file:///C:/Users/ARYAN%20POTE/OneDrive/Desktop/Activity%201/backend/tests/phase5-security-and-verification.test.ts) and [phase7-blockchain.test.ts](file:///C:/Users/ARYAN%20POTE/OneDrive/Desktop/Activity%201/backend/tests/phase7-blockchain.test.ts).
3. **Mainnet Authorization Gate:** Blocks signing for `targetNetwork === "polygon"` in non-production environments unless `ALLOW_MAINNET_TX === "true"`.
4. **Runtime Error & Log Redaction:** `sanitizeSecretText()` strips any occurrence of `env.blockchainSignerPrivateKey` (with or without `0x`) before throwing `BlockchainOperationError`, persisting `errorMessage` in PostgreSQL, or writing worker logs.
5. **Repository & Build Leak Scan (2026-12-13):**
   - `git check-ignore -v .env` -> `.gitignore:2:.env` (**ignored**).
   - `git ls-files .env` -> **0 tracked `.env` files**.
   - Substring secret scan across `blockchain/contracts`, `blockchain/scripts`, `blockchain/deployments`, `frontend/src`, and `D:\TruthLedgerData\logs` (excluding Hardhat CLI's own startup dev banner in `hardhat-node.out.log`): **0 secret matches**.
   - Live PDF content assertions during [e2e_phase7_blockchain.py](file:///C:/Users/ARYAN%20POTE/OneDrive/Desktop/Activity%201/tests/e2e_phase7_blockchain.py): **0 key leaks**.

> **Production Recommendation:** `LocalEnvSignerProvider` satisfies local Hardhat and controlled dev/testnets. Prior to Polygon mainnet production launch, implement a hardware KMS/HSM subclass of `BlockchainSignerProvider` so private key material never resides in `.env`.

---

## 3. API Access Control, Privacy & Network Integrity Checks

1. **Evidence Ownership & RBAC:**
   - `POST /api/v1/blockchain/register`, `GET /records/:evidenceId`, `GET /history/:evidenceId`, `POST /verify`, and `GET /transaction/:id` enforce media/record ownership (`media.userId === req.user.id`) unless the caller holds `ADMIN` or `INVESTIGATOR`. Verified cross-user rejection (`HTTP 403`) in both unit tests and live E2E.
   - `GET /api/v1/blockchain/verify/:hash` scopes returned `databaseRecord` rows to `userId: req.user.id` for standard users so another user's `mediaId` or database record ID cannot be enumerated by hash lookup.
   - `POST /api/v1/blockchain/reconcile` is strictly restricted via `requireRoles(RoleName.ADMIN, RoleName.INVESTIGATOR)` (returning `403` for standard `USER` callers).
2. **Pre-Flight Network & Contract Verification:**
   - Every write and verification executes `assertValidNetworkAndContract()`, rejecting mismatched `chainId` (`WRONG_NETWORK`, `409`) or missing/un-deployed bytecode (`WRONG_CONTRACT`, `503`).
3. **Authoritative Event & Receipt Proof:**
   - `registerFingerprintOnChain` and `verifyTransactionByHash` parse logs using `REGISTRY_INTERFACE`, confirm `log.address` matches expected `contractAddress`, validate the decoded `sha256Hash` equals the requested digest, and fail closed with `EVENT_MISMATCH` or `TRANSACTION_FAILED` if missing or altered.
4. **Rate Limiting & Audit Logging:** All blockchain endpoints inherit Express API rate limiting, correlation ID headers (`X-Correlation-ID`), Zod request validation, and persistent PostgreSQL `AuditLog` entries for `BLOCKCHAIN_FINGERPRINT_REGISTERED`, `BLOCKCHAIN_FINGERPRINT_FAILED`, `BLOCKCHAIN_FINGERPRINT_VERIFIED`, and reconciliation runs.
