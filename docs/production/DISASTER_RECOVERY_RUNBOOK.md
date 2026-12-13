# TruthLedger — Disaster Recovery & Incident Response Runbook

**Environment:** Native Windows Server/Host + WSL2 Ubuntu Redis (`NO DOCKER`)  
**Storage Root:** `D:\TruthLedgerData`

---

## 1. Recovery Objectives (Target SLOs)

| Incident Scenario | Target RTO | Target RPO | Primary Verification Artifact |
|---|---|---|---|
| Express API / Worker crash or OOM | < 2 minutes | 0 (PostgreSQL + Redis persistent) | `GET /api/v1/health` + 6 BullMQ queues ready |
| WSL2 Redis disconnect / restart | < 1 minute | Queue state persisted by Redis RDB/AOF | `wsl -d Ubuntu -- redis-cli ping` -> `PONG` |
| CUDA Out-of-Memory or AI model stall | Automatic (< 5s fallback) | 0 | CPU fallback via `lease.fallback_to_cpu()` |
| PostgreSQL corruption / accidental write | < 15 minutes | Latest verified dump (`backup-postgres.ps1`) | `scripts\verify-postgres-restore.ps1` |
| Suspected compromised secret / JWT key | < 10 minutes | Immediate session revocation | Rotate secret -> invalidate refresh sessions -> restart |
| Tampered AI model weight detected | Immediate fail-closed | Zero unverified predictions | `ModelLoadError` blocked load; restore verified `.safetensors` |

---

## 2. Incident Playbooks

### Scenario A: Database Recovery (`truthledger`)
1. Run `.\scripts\stop-truthledger.ps1` to halt API, workers, and MCP writes.
2. Identify latest verified `.dump` in `D:\TruthLedgerData\backups\postgres`.
3. Validate integrity with `.\scripts\verify-postgres-restore.ps1 -DumpFile <dump>` (restores cleanly to isolated `truthledger_p10_restore_verify`).
4. Restore primary database via native `pg_restore.exe --clean --if-exists --no-owner --no-privileges --exit-on-error`.
5. Run `npm --prefix backend run prisma:migrate:deploy` and `.\scripts\start-truthledger.ps1`.

### Scenario B: AI Model Integrity Failure (`ModelLoadError`)
1. Inspect `D:\TruthLedgerData\logs\ai-service.err.log` for `SHA-256 weight integrity verification failed`.
2. Verify hash against `ai-service/models/models_manifest.json` using `Get-FileHash -Algorithm SHA256`.
3. Re-acquire clean SafeTensors weights from verified source into `D:\TruthLedgerData\models_cache\<folder>` (`ALLOW_UNVERIFIED_MODELS` must stay `false`).
4. Run `D:\TruthLedgerData\venv\Scripts\python.exe -m pytest ai-service/tests/test_phase10_manifest.py`.

### Scenario C: WSL2 Redis Outage
1. Verify API remains responsive and `/api/v1/health` reports `503 degraded` rather than silently succeeding (`RateLimiter` falls back to `MemoryStore`).
2. Restart WSL2 Redis (`wsl -d Ubuntu -- sudo service redis-server restart` or managed launcher), confirm `PONG`, and verify Express + BullMQ workers reconnect cleanly without duplicate listeners.

### Scenario D: Compromise of Blockchain Signer Key or Auth Secrets
1. Immediately pause `TruthLedgerRegistry` via contract owner (`pause()`) if deployer/registrar wallet is compromised; call `setAuthorizedRegistrar(compromisedAddr, false)` and rotate to new key.
2. Rotate `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `INTERNAL_AI_API_KEY`, `INTERNAL_RAG_API_KEY`, revoke active sessions in PostgreSQL `Session` table, and restart TruthLedger services.
