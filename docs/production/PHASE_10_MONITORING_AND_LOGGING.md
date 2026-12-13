# TruthLedger Phase 10.8 — Production Monitoring, Logging & Alerting Guide

**Date:** 2026-12-13  
**Phase:** 10.8 — Operational Telemetry, Log Hygiene & Thresholds  
**Status:** COMPLETE

---

## 1. Operational Health Telemetry (`scripts/monitor-truthledger.ps1`)

Implemented native PowerShell monitoring collecting live state across services, hardware, and backups without exposing secrets:
- **Databases & Brokers:** PostgreSQL 18 (`postgresql-x64-18` service + port `5432`), WSL2 Ubuntu Redis 8 (`redis-cli ping` + port `6379`).
- **Application Endpoints:** Express API (`/api/v1/health`), FastAPI AI (`/health`), RAG (`/health`), Vite Frontend (`5173`), Mailpit UI (`8025`), Hardhat RPC (`8545`), n8n (`5678`).
- **System Resources:** `C:` / `D:` drive free space thresholds (`C: < 2.0 GB` warn / `< 1.0 GB` critical; `D: < 10.0 GB` warn / `< 3.0 GB` critical), physical RAM availability, NVIDIA RTX 3050 VRAM (`vramUsedMB`/`vramTotalMB`), utilization %, and GPU temperature (`nvidia-smi`).
- **Backup Recency:** Latest `.dump` file age, byte size, and `.sha256` sidecar presence (`stale: true` if older than 48h).

Snapshots write automatically to `D:\TruthLedgerData\logs\monitor-snapshot.json` (and `-Json` prints structured telemetry for external aggregators).

### Verified Sample Execution (2026-12-13)
- `postgresql-x64-18`: `Running` | WSL2 Redis: `PONG`
- `C:`: `1.24 GB free` (`warning: true`, active alert due to constrained OS partition) | `D:`: `188.28 GB free`
- `RAM`: `2,679.9 MB free / 11,972.7 MB total`
- `GPU`: `NVIDIA GeForce RTX 3050 6GB Laptop GPU`, `48 C`
- `Latest Backup`: `truthledger_20261213_155303.dump` (`589,408 bytes`, `age 0.14h`, `sha256Present=true`)

---

## 2. Log Hygiene & PII / Secret Redaction Rules

- All service stdout/stderr logs route to `D:\TruthLedgerData\logs` (`backend-api.*.log`, `backend-workers.*.log`, `ai-service.*.log`, `rag-service.*.log`).
- Secrets (`DATABASE_URL`, JWT secrets, `APP_ENCRYPTION_KEY`, `BLOCKCHAIN_SIGNER_PRIVATE_KEY`, `INTERNAL_AI_API_KEY`, `INTERNAL_RAG_API_KEY`, SMTP passwords) are strictly forbidden from log payloads (`sanitizeSecretText()` and `maskRpcUrl()` enforce runtime redaction).
- Every HTTP request carries `X-Correlation-ID` across Express, BullMQ workers, and FastAPI AI analysis calls for traceability.
