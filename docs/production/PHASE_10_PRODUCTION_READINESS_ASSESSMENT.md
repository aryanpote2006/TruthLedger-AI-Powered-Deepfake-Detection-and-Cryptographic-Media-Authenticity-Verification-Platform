# TruthLedger — Phase 10.1 Production Readiness Assessment

**Date:** 2026-12-13  
**Project:** TruthLedger (*Verify What's Real. Protect What's Authentic.*)  
**Environment Audited:** Native Windows 11 (`C:\Users\ARYAN POTE\OneDrive\Desktop\Activity 1`), `D:\TruthLedgerData` (`188.95 GB` free), `C:` (`1.14 GB` free), PostgreSQL 18 (`pg_dump.exe` / `psql.exe` installed), WSL2 Ubuntu Redis 8, Python 3.12 (`D:\TruthLedgerData\venv`), PyTorch `2.14.1+cu126` CUDA on `NVIDIA GeForce RTX 3050 6GB Laptop GPU`, Node.js `v24.16.0`, Hardhat (`0x5FbDB...`, chainId `31337`) — **NO DOCKER**.

---

## 1. Current Architecture & Verified Baseline

- **Frontend (`frontend/`):** React 18, TypeScript, Vite (`vite.config.ts` manual vendor chunks + lazy route bundles), Tailwind CSS, memory-only JWT access tokens + `httpOnly` cookie refresh, React `AppErrorBoundary`.
- **Backend Gateway (`backend/`):** Express REST API (`/api/v1`), TypeScript, Prisma ORM `6.19.3` (5 migrations up to date in schema `truthledger_app`), Argon2id, `HS256` JWT + refresh rotation, Helmet CSP, Zod validation, `pdfkit` reports, 6 BullMQ worker queues.
- **AI & RAG (`ai-service/`, `rag-service/`):** FastAPI (`openapi_url=None`), fail-closed `X-Internal-API-Key`, all 4 deepfake/AI detectors present in `D:\TruthLedgerData\models_cache\` exclusively as `.safetensors` (`327–361 MB` each, exclusive 1-model GPU lease), CPU FAISS/MiniLM RAG.
- **Blockchain (`blockchain/`):** `TruthLedgerRegistry` Solidity `0.8.24` (`OpenZeppelin`), local Hardhat `31337` deployed, Redis distributed signer mutex, reconciliation service.
- **Automation & Ops (`scripts/`, `mcp-server/`, `n8n/`):** PowerShell startup/shutdown (`creationTimeUtc`/`exeName` verified), authenticated MCP server, fail-closed n8n webhook verification.
- **Working Tree State:** Cleanly incorporates all Phase 1–9 uncommitted work (`144` tracked/untracked status entries; `.env` excluded by `.gitignore`).

---

## 2. Outstanding Risks & Phase 10 Remediation Scope

| # | Area | Current Observation | Severity | Target Subphase |
|---|---|---|---|---|
| 1 | **Python Dependencies & Pinning** | `pip-audit` not installed in venv; `ai-service/requirements.txt` uses unpinned `>=` ranges; `rag-service/requirements.txt` absent | High | **10.2** |
| 2 | **npm Production Advisories** | `backend` (`11`: `8 high, 3 moderate`), `frontend` (`3`), `mcp-server` (`1`), `blockchain` (`0`) — tied to pinned majors (`prisma@6.19.3`, `zod@3`, `ethers@6`, `nodemailer`) | Medium (Accepted / Mitigated) | **10.2** |
| 3 | **Production Env Validation & Templates** | Missing `.env.production.example`; `env.ts` does not validate `INTERNAL_RAG_API_KEY`, `N8N_WEBHOOK_SECRET`, `MCP_API_TOKEN`, or non-local SMTP warnings in `production` | High | **10.2** |
| 4 | **Rate-Limit Store Scope** | `rateLimit.ts` uses single-process `MemoryStore` (resets on restart, unshared across API workers) | Medium | **10.2 / 10.6** |
| 5 | **DB Backup & Restore Proof** | `pg_dump.exe`/`psql.exe` exist, `prisma.ts` has no query timeout guidance, and zero verified backup/isolated restore drill scripts exist | High | **10.3** |
| 6 | **AI Weight Integrity Manifest** | `model_manager.verify_weights_checksum()` hashes weights at runtime without enforcing pinned SHA-256 digests against a verified manifest | High | **10.4** |
| 7 | **Health Endpoint Overhead** | `GET /api/v1/health` triggers `checkAiServiceHealth()` calling `/internal/models` unnecessarily (`p95=464 ms` under 5 concurrent calls) | Low-Medium | **10.6 / 10.8** |
| 8 | **External Hosting, Domain, TLS, SMTP, Public Chain** | No external domain DNS, TLS certs, non-Mailpit production SMTP credentials, funded Polygon RPC/KMS signer provided in workspace | **External Blocker** | **10.5 / 10.7** (Guides & Local Verification) |
| 9 | **Host `C:` Disk Headroom** | `C:` has `1.14 GB` free (`D:\TruthLedgerData` has `188.95 GB` free); caches/temps must strictly target `D:` | Operational Warning | **10.2 / 10.8** |

---

## 3. Infrastructure Requirements (Native Non-Docker Production)
- **Compute:** Multi-core x64 host; >= 16 GB RAM recommended for concurrent production Node + PostgreSQL + Python AI; NVIDIA GPU (>= 6 GB VRAM CUDA 12.x) on AI inference node or dedicated GPU worker if primary app host lacks GPU.
- **Storage:** >= 100 GB fast NTFS/ext4 storage dedicated to `MEDIA_STORAGE_DIR`, `REPORTS_STORAGE_DIR`, `MODELS_CACHE_DIR`, and PostgreSQL `PGDATA` + separate backup volume (`D:\TruthLedgerData\backups`).
- **Services:** PostgreSQL 18 (SSL enabled for remote links, least-privilege app role), Redis 8 (password protected, loopback/private VPC), external authenticated TLS SMTP relay, reverse proxy (IIS/Caddy/Nginx native Windows/Linux) terminating HTTPS + HSTS, KMS/HSM signer for EVM mainnet/testnet.

---

## 4. Production Readiness Score & Go / No-Go Decision

- **Baseline Score (Pre-Phase-10 Hardening):** **74 / 100** (Strong application & Phase 9 security posture, gaps in Python CVE auditing, backup/restore verification, pinned AI SHA-256 manifest, production env/rate-limit hardening, and external infra credentials).
- **Go / No-Go Decision (Stage 10.1):** **CONDITIONAL GO FOR LOCAL PRODUCTION HARDENING (10.2–10.10); NO-GO FOR LIVE PUBLIC DEPLOYMENT** until local hardening (`10.2`–`10.9`) is completed cleanly **AND** authorized public domain, TLS certificates, production SMTP credentials, hosting target, and KMS/Polygon wallet authorization are supplied.
