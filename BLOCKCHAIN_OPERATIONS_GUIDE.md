# TruthLedger — Blockchain Operations Guide

**Audience:** Platform Administrators & Forensic Investigators (`ADMIN`, `INVESTIGATOR` roles)  
**UI Surface:** `Admin -> Blockchain Monitoring` ([AdminPages.tsx](file:///C:/Users/ARYAN%20POTE/OneDrive/Desktop/Activity%201/frontend/src/pages/admin/AdminPages.tsx))  
**Startup / Shutdown:** [start-truthledger.ps1](file:///C:/Users/ARYAN%20POTE/OneDrive/Desktop/Activity%201/scripts/start-truthledger.ps1) / [stop-truthledger.ps1](file:///C:/Users/ARYAN%20POTE/OneDrive/Desktop/Activity%201/scripts/stop-truthledger.ps1)

---

## 1. Routine Health Monitoring

1. Check Express API health (`GET /api/v1/health`) and blockchain status (`GET /api/v1/blockchain/status` or `GET /api/v1/blockchain/network`):
   - **Connected State:** Displays `CONNECTED`, network environment label (`Local Hardhat Development Network (Not Public Blockchain)` for Chain ID `31337`), live `blockNumber`, deployed `contractAddress`, `totalRegistered`, and `contractPaused`.
   - **Degraded / Offline State:** Surfaces exact structured diagnostics (`RPC_UNAVAILABLE`, `WRONG_NETWORK`, `WRONG_CONTRACT`) without crashing backend ingestion or AI detection pipelines.
2. Monitor `/api/v1/admin/dashboard` telemetry (`stats.blockchain`):
   - `total`, `confirmed`, `pending`, `failed` counts queried live from PostgreSQL `BlockchainRecord`.
   - `lastVerified`, `lastReconciliation` summary, and `recentErrors` (with `sanitizeSecretText` redaction guaranteed).

---

## 2. Database & On-Chain Reconciliation

Whenever Hardhat local nodes restart, workers recover from an RPC interruption, or transactions sit in `PENDING` / `SUBMITTED` / `CONFIRMING` / `UNKNOWN`:

- **Via Admin UI:** Open **Admin -> Blockchain Monitoring** and click **`Reconcile Chain & DB`**.
- **Via REST API:** `POST /api/v1/blockchain/reconcile` (requires `ADMIN` or `INVESTIGATOR`).
- **Via BullMQ Worker:** Enqueue `"reconcile-records"` on `QUEUE_NAMES.BLOCKCHAIN_REGISTRATION`.

What reconciliation does cleanly & idempotently ([blockchainReconciliation.ts](file:///C:/Users/ARYAN%20POTE/OneDrive/Desktop/Activity%201/backend/src/services/blockchainReconciliation.ts)):
- Scans up to 50 unsettled records and up to 25 recent `CONFIRMED` records.
- Upgrades mined valid transactions with matching `FingerprintRegistered` events to `CONFIRMED`.
- Marks reverted receipts (`status !== 1`) as `REVERTED`.
- Marks previously `CONFIRMED` records whose transactions vanished (e.g., local Hardhat node wiped/restarted) or whose `blockHash` changed as `REORGED` (`TX_MISSING_AFTER_CONFIRMATION`) so UI and reports never assert phantom on-chain proof.
- Flags digest/event conflicts as `MISMATCH`.

---

## 3. Incident Response Procedures

| Symptom / Alert | Root Cause | Remediation |
|---|---|---|
| `RPC_UNAVAILABLE` | Hardhat node (`8545`) or RPC provider offline | Restart stack (`stop-truthledger.ps1` then `start-truthledger.ps1`); confirm `http://127.0.0.1:8545` responds before retrying. |
| `WRONG_NETWORK` | RPC `chainId` differs from `BLOCKCHAIN_CHAIN_ID` | Verify `.env` `BLOCKCHAIN_NETWORK`, `BLOCKCHAIN_CHAIN_ID`, and `BLOCKCHAIN_RPC_URL` align. |
| `WRONG_CONTRACT` | Fresh Hardhat node lacks contract or `CONTRACT_ADDRESS` mismatch | Clear stale `CONTRACT_ADDRESS` override if using auto-resolved local `deployments/localhost.json`, deploy `TruthLedgerRegistry`, then run `POST /reconcile`. |
| `EnforcedPause` / Contract Paused | Contract `pause()` active | Authorized contract owner must inspect incident logs and call `unpause()`. |
| `REORGED` after local restart | Local Hardhat dev chain state reset while PostgreSQL kept historical records | Expected on ephemeral `chainId 31337`; click `Reconcile Chain & DB` so historical rows honestly reflect `REORGED`, then re-register new evidence as needed. |

---

## 4. Background Queue Reliability ([workers/index.ts](file:///C:/Users/ARYAN%20POTE/OneDrive/Desktop/Activity%201/backend/src/workers/index.ts))

The BullMQ `blockchain-registration` worker logs transitions (`SUBMITTED` -> `CONFIRMING` -> `CONFIRMED`) and raises `UnrecoverableError` on permanent faults (`WRONG_NETWORK`, `WRONG_CONTRACT`, `SIGNER_UNAVAILABLE`, `EVENT_MISMATCH`, `INVALID_INPUT`, `CONFIG_INVALID`, `REVERTED`) so Redis does not retry doomed transactions endlessly, while allowing bounded exponential backoff on transient RPC drops.
