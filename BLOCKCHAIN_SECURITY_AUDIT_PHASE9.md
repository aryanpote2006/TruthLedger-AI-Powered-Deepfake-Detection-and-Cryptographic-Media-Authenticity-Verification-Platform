# TruthLedger — Phase 9 Blockchain Security Audit

**Date:** 2026-12-13  
**Scope:** `blockchain/contracts/TruthLedgerRegistry.sol`, `blockchain/scripts/deploy.ts`, `backend/src/services/{blockchainService.ts, blockchainSigner.ts, blockchainReconciliation.ts}`, `backend/src/routes/blockchain.ts`.  
**Deployment Checked:** Local Hardhat RPC (`127.0.0.1:8545`, Chain ID `31337`), contract `0x5FbDB2315678afecb367f032d93F642f64180aa3`.

---

## 1. Confirmed Findings, Remediations & Verification

| Finding | Component | Severity | Vulnerability / Reliability Risk | Remediation Applied | Status |
|---|---|---|---|---|---|
| **TL-P9-022a** | `blockchainService.ts`, `routes/blockchain.ts` | **Medium** | `runWithSignerMutex` serialized only within one Node process (API vs Worker processes could collide on signer nonce under concurrent registration); `blockchain-reg-${sha256Hash}` BullMQ `jobId` deadlocked retries after failure | Added Redis distributed lock (`truthledger:blockchain:signer-lock:<chainId>`, `PX 60000 NX`, Lua token unlock) wrapping `runWithSignerMutex` alongside local mutex fallback; switched queue `jobId` to `blockchain-reg-${pending.id}`; added `pendingUserRegistrations` lock coalescing in `POST /register` | **Fixed Issue** — `R05` verified 3 concurrent `POST /register` requests converged cleanly to single txHash |
| **TL-P9-022b** | `blockchainSigner.ts` | **Medium** | Hardhat well-known test account `#0` could pass `isLocalNet` check if `chainId=31337` conflicted with `polygon-amoy` network string, or send to non-loopback RPC URLs | Restricted `isLocalNet` strictly to `hardhat-local`/`localhost`; added loopback RPC hostname enforcement (`127.0.0.1`, `localhost`, `::1`) when Hardhat dev key is active; enforced `hardhat-local` policy message contract | **Fixed Issue** — verified by Phase 5, Phase 7 & Phase 9 Vitest suites |
| **TL-P9-022c** | `routes/blockchain.ts`, `blockchainService.ts` | **Medium** | Cross-user `BlockchainRecord` metadata or `mediaRefId` on-chain reference could be exposed on shared SHA-256 lookups (`/history`, `/register`, `/verify/:hash`); event query scanned from block `0` indefinitely | Scoped `/history/:evidenceId` & `/register` duplicate lookup to caller's own records for non-privileged users; redacted `mediaRefId` (`null`) on non-owner/non-privileged `verify` calls; bounded `queryFilter` scan to latest 50,000 blocks | **Fixed Issue** — verified in `phase9-security-and-reliability.test.ts` & live `S10`/`S15` |
| **TL-P9-022d** | `blockchainReconciliation.ts` | **Medium** | Single query of `take: 50` mixing `UNKNOWN` & `PENDING` allowed stale `UNKNOWN` records to starve live active confirmations; concurrent reconcile calls weren't guarded | Separated reconciliation queries (`activePending` take 40, `uncertainRows` take 15, `recentConfirmed` take 25) and wrapped execution inside `reconciliationInFlight` try/finally lock | **Fixed Issue** — verified in `tsc` & `e2e_phase7_blockchain.py` |

## 2. Smart Contract & Disclosure Verification
- **Minimal On-Chain Storage Verified (`S15`):** Inspected live raw Hardhat transaction calldata via `eth_getTransactionByHash` (`txHash=0xce224d22220fc2f92999b53977c44223d1936ec2e7ff4d37c56c3f1719289463`) — stores only the SHA-256 `bytes32` fingerprint, modality, registrant address, timestamp, and internal media reference ID (`0` PII, emails, GPS, filenames, or media bytes).
- **Contract Tests:** `npx hardhat test` **7/7 passing** (covers owner-only pause/unpause, duplicate rejection, `ZeroHash`/`ZeroAddress`, `openRegistration=false` allowlist gating, mismatch comparison).

## 3. Accepted Limitations (Important)
1. **Local Development Chain Only:** Local Hardhat (`31337`) is non-persistent test infrastructure. Transactions mined locally reset when Hardhat restarts and do **not** represent public Polygon/Ethereum mainnet immutability.
2. **`openRegistration = true` by Default:** Preserved intact so local multi-user dev flows and existing smart contract tests operate without modifying or redeploying the contract. Prior to any public testnet/mainnet deployment, `setOpenRegistration(false)` + explicit `authorizeRegistrar` + KMS/HSM signer replacement (instead of plaintext `.env` `LocalEnvSignerProvider`) is mandatory.
