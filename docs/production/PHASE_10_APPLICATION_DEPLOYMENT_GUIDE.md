# TruthLedger Phase 10.6 — Native Application Deployment Guide

**Date:** 2026-12-13  
**Phase:** 10.6 — Production Build Verification, Health Optimization & Native Runtime Architecture  
**Status:** COMPLETE

---

## 1. Strict No-Docker Native Architecture

TruthLedger deploys natively across Windows host processes and WSL2 Ubuntu Redis (`localhost:6379`):
- **Frontend:** Static production SPA bundle compiled by Vite (`frontend/dist`), served directly by a native reverse proxy (`deploy/nginx-truthledger.conf` or `deploy/Caddyfile`).
- **Backend API & BullMQ Workers:** Compiled TypeScript CommonJS bundles (`backend/dist/server.js` and `backend/dist/workers/index.js`).
- **Python FastAPI Services (`AI` & `RAG`):** Run via `D:\TruthLedgerData\venv\Scripts\python.exe` with `D:\TruthLedgerData\models_cache` and `D:\TruthLedgerData\hf_cache`.
- **PostgreSQL 18 & WSL2 Redis 8:** Bound exclusively to `127.0.0.1` (`5432` and `6379`).

---

## 2. Verified Production Build Outputs (2026-12-13)

| Package | Build Command | Output Summary | Typecheck & Unit Verification |
|---|---|---|---|
| `backend` | `npm --prefix backend run build` | `dist/` compiled via `tsc` (`exit 0`) | `tsc --noEmit` (`exit 0`), `tests/phase10-production-hardening.test.ts` `5/5 passed` |
| `frontend` | `npm --prefix frontend run build` | `dist/` built by Vite 6.4.6 (`2,499` modules, `19.81s`; max chunk `charts-vendor` `407.30 kB` / `111.44 kB` gzip) | `tsc -b --noEmit` (`exit 0`), `5` test files / `21/21` passed (`17.15s`) |

---

## 3. `/api/v1/health` Concurrency Latency Optimization

Previously, every `GET /api/v1/health` call invoked `checkAiServiceHealth()`, which queried both FastAPI `/health` and `/internal/models` (enumerating 4 cached model directories and `config.json` files).
- Added lightweight `pingAiServiceHealth()` in `backend/src/services/aiClient.ts` querying strictly `GET ${AI_SERVICE_URL}/health` (`1500 ms` timeout, `proxy: false`).
- Updated `GET /api/v1/health` in `backend/src/routes/health.ts` to run `getDatabaseHealth()`, `pingAiServiceHealth()`, and `getRedisAndQueueStatus()` concurrently, surfacing `diagnostics.dbLatencyMs` alongside Redis ping latency.
- Preserved full `checkAiServiceHealth()` telemetry inside `backend/src/routes/admin.ts` so Administrator monitoring retains complete GPU/VRAM/manifest visibility.

---

## 4. Network Exposure & Windows Firewall Rules

Only ports `80` (HTTP -> HTTPS redirect) and `443` (HTTPS reverse proxy) should allow inbound external traffic. Ports `5000`, `5173`, `8000`, `8100`, `5432`, `6379`, `8545`, `1025`, `8025`, `5678`, and `8200` must remain bound to loopback `127.0.0.1` and blocked externally.

Reference native configuration artifacts:
- `deploy/nginx-truthledger.conf`
- `deploy/Caddyfile`
- `deploy/windows-service-guide.md`
