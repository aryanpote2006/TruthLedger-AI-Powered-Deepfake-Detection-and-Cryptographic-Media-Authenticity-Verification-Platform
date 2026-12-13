# TruthLedger Phase 10.2 — Dependency & Environment Hardening Report

**Date:** 2026-12-13  
**Phase:** 10.2 — Dependency Auditing, Environment Hardening, and Rate-Limit Persistence  
**Status:** COMPLETE WITH ACCEPTED RISKS (Node constrained peer-dependency major-bump advisories formally mitigated and documented; Python runtime 0 CVEs)

---

## 1. Python Virtual Environment Audit (`D:\TruthLedgerData\venv`)

Installed `pip-audit==2.10.1` into `D:\TruthLedgerData\venv` using `PIP_CACHE_DIR=D:\TruthLedgerData\pip_cache` to protect the constrained `C:` drive (`1.21 GB` free).

### 1.1 Pre-Remediation vs. Post-Remediation

| Stage | Packages Audited | Vulnerable Packages | Known CVEs | Details |
|---|---:|---:|---:|---|
| Pre-remediation | 107 | 2 | 35 | `filelock==4.2.4` (30 CVEs), `setuptools==78.1.0` (5 CVEs) |
| Upgraded | 2 | — | — | `filelock==4.5.3`, `setuptools==84.2.1` |
| **Post-remediation** | **107** | **0** | **0** | **`pip check`: No broken requirements; `pip-audit`: No known vulnerabilities found** |

### 1.2 Dependency Pinning & Post-Patch Verification
- Created `ai-service/requirements.lock` pinning exact verified runtime versions (`torch==2.14.1+cu126`, `transformers==5.27.1`, `fastapi==0.168.0`, `filelock==4.5.3`, `setuptools==84.2.1`, etc.).
- Created `rag-service/requirements.txt` pinning exact verified runtime versions (`fastapi==0.168.0`, `faiss-cpu==1.16.1`, `sentence-transformers==6.3.0`, `pydantic==2.14.4`, `pydantic-settings==2.16.4`, etc.).
- Re-verified full Python test suites after dependency upgrades:
  - `ai-service/tests`: **42 passed** (`116.84s`).
  - `rag-service/tests`: **7 passed** (`21.03s`).

---

## 2. Node.js Dependency Audit (`npm audit --omit=dev`)

| Workspace | Prod Critical | Prod High (Before -> After) | Prod Moderate | Dev Critical (Never Deployed) | Actions Taken / Formal Risk Disposition |
|---|---:|---:|---:|---:|---|
| `backend` | **0** | `8 -> 7` | 3 | 2 (`vitest`/`tinypool`) | **Fixed:** Upgraded `nodemailer` `6.9.16 -> ^10.6.6` (eliminating all 22 Nodemailer high CVEs; removed legacy `@types/nodemailer`). **Accepted w/ Controls:** See Table 2.1. |
| `frontend` | **0** | 2 | 1 | 2 (`vitest`/`tinypool`) | **Accepted w/ Controls:** Client-side SPA routing without SSR deserialization; form schemas bounded. |
| `mcp-server` | **0** | 1 | 0 | 2 (`vitest`/`tinypool`) | **Accepted w/ Controls:** `@modelcontextprotocol/sdk` requires Zod v3 peer dependency. |
| `blockchain` | **0** | 0 | 0 | 0 | Clean production dependency tree. |

### 2.1 Formal Risk Acceptance & Compensating Controls (Node Remaining Advisories)

| Package | Workspace(s) | Severity | Upstream Fix Suggested | Reason Not Force-Upgraded | Compensating Controls |
|---|---|---|---|---|---|
| `prisma` / `@prisma/config` / `deepmerge-ts` / `effect` | `backend` | High | `prisma@7.10.1` (`semver=True`) | Mandatory Phase 3–10 architecture standard pins Prisma `6.19.3`; upgrading to v7/v8 requires breaking migration/config rewrite. | `prisma` CLI tools run only during offline schema migration (`setup-postgres.ps1`), never invoked on untrusted HTTP input. |
| `zod` (`3.24.1`) | `backend`, `frontend`, `mcp-server` | High (`GHSA-mrhx-c7xc-m3w5`) | `zod@4.6.7` (`semver=True`) | `@hookform/resolvers@^3.9.1` and `@modelcontextprotocol/sdk@^1.11.0` depend on Zod v3 APIs. | Express enforces strict request JSON body limits (`express.json` caps) and explicit `.max()` array/string limits on Zod schemas. |
| `ethers` / `ws` (`GHSA-37g9-w4hg-h9qr`) | `backend` | High | `ethers@5.8.0` downgrade (`semver=True`) | `ethers@6.17.0` pins `ws@8.21.0`; downgrading to `ethers@5.8.0` breaks ethers v6 contract/provider calls. | TruthLedger uses HTTP JSON-RPC (`JsonRpcProvider`) rather than exposing public `ws` server sockets; `ws` automatic pong DoS is not exposed. |
| `react-router` / `react-router-dom` (`6.28.1`) | `frontend` | High / Moderate | `react-router-dom@7.18.7` (`semver=True`) | Major v6 -> v7 router upgrade changes framework routing primitives. | Frontend operates strictly as a client-side Vite SPA (no SSR `deserializeErrors()` hydration path, static routes only, no user-controlled redirect paths). |
| `swagger-jsdoc` / `glob` / `minimatch` | `backend` | Moderate | `fixAvailable: true` via internal spec paths | OpenAPI annotations come strictly from static repo files (`src/docs/*`). | Never accepts user-supplied paths or glob patterns; Swagger UI disabled in non-trusted contexts if configured. |
| `vitest@2.x` / `tinypool` / `vite@6` (`esbuild`) | `backend`, `frontend`, `mcp-server` | Critical (devOnly) | `vitest@5.1.2` | Dev/test dependencies only (`devDependencies`). | Never installed or run in production runtime (`npm ci --omit=dev`). |

---

## 3. Environment Hardening & Secret Management

- Added `.env.production.example` enforcing production secret templates (`REPLACE_WITH_...`), non-Mailpit TLS SMTP (`port 465`), HTTPS `APP_URL`/`CORS_ORIGINS`, strict `COOKIE_SECURE=true`, `REQUIRE_EMAIL_VERIFICATION=true`, `RATE_LIMIT_REDIS_ENABLED=true`, `ALLOW_UNVERIFIED_MODELS=false`, and `D:\TruthLedgerData` paths.
- Updated `.gitignore` to explicitly exclude `.env.production` and `.env.*.production` while keeping `.env.example` and `.env.production.example` tracked.
- Hardened `backend/src/config/env.ts` with exported `validateProductionEnv(rawEnv)` (executed automatically when `NODE_ENV=production`):
  - Enforces minimum 32-character non-placeholder secrets across `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `APP_ENCRYPTION_KEY`, `INTERNAL_AI_API_KEY`, `INTERNAL_RAG_API_KEY`, conditional `N8N_WEBHOOK_SECRET`, and `MCP_API_TOKEN`.
  - Requires distinct `JWT_ACCESS_SECRET` and `JWT_REFRESH_SECRET`.
  - Rejects wildcard `*` CORS origins, rejects non-HTTPS external origins, rejects disabled `REQUIRE_EMAIL_VERIFICATION`, rejects insecure cookies (unless `ALLOW_INSECURE_LOCAL_COOKIE=true`), and rejects unconfigured external SMTP or default local Mailpit (`127.0.0.1:1025` unless `ALLOW_LOCAL_SMTP=true`).

---

## 4. Distributed Redis Rate Limiting (`backend/src/middleware/rateLimit.ts`)

- Replaced single-process in-memory rate-limit counters with `RedisFallbackRateLimitStore` backed by the centralized BullMQ/ioredis connection (`getRedisConnection()`) using per-limiter prefixes (`tl:rl:api:`, `tl:rl:auth:`, `tl:rl:upload:`, `tl:rl:ai:`, `tl:rl:blockchain:`, `tl:rl:rag:`, `tl:rl:contact:`).
- Automatically sets window expiration (`PEXPIRE`) on initial hits and transparently falls back to cloned `MemoryStore` snapshots if Redis is temporarily offline, preserving API availability.

---

## 5. Verification Results (Post-Edit)

- `backend` `npm run typecheck` (`tsc --noEmit`): **PASS (exit 0)**
- `backend` `npm run build` (`tsc`): **PASS (exit 0)**
- `backend` `tests/phase10-production-hardening.test.ts`: **4/4 tests passed** (`2.43s`)
- Python `pip-audit`: **0 known vulnerabilities across 107 packages**
- `ai-service/tests`: **42/42 passed** | `rag-service/tests`: **7/7 passed**
