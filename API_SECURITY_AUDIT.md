# TruthLedger — API Security Audit (`/api/v1`)

**Date:** 2026-12-13  
**Scope:** Express Gateway (`backend/src/app.ts`, all `/api/v1/*` route modules, middleware, and `/api/docs`)

---

## 1. Confirmed Findings, Fixes & Verification

| Finding ID | Endpoint / Component | Severity | Finding Description | Remediation Applied | Status |
|---|---|---|---|---|---|
| **TL-P9-001** | `POST /api/v1/integrations/n8n/webhook` | **Critical** | Accepted `"unconfigured"` HMAC signature when `N8N_WEBHOOK_SECRET` unset | Fail-closed when `env.n8nWebhookSecret` is empty; constant-time comparison on `X-N8N-Webhook-Secret` and `X-TruthLedger-Signature` | **Fixed Issue** (Vitest + live `S13`) |
| **TL-P9-004** | `GET /api/v1/audit-logs` | **High** | Object spread allowed `?resourceType=User` filter bypass by `INVESTIGATOR` | `AND` composition + explicit `403 FORBIDDEN` on unauthorized `resourceType` | **Fixed Issue** (Vitest + live `S06`) |
| **TL-P9-007** | `/verification`, `/analyze`, `/blockchain`, `/rag`, `/contact` | **High** | Missing scoped rate limiters on costly uploads, AI inference, blockchain tx, RAG, and contact mail | Added `uploadRateLimiter`, `aiRateLimiter` (30/15m), `blockchainRateLimiter` (25/15m), `ragRateLimiter` (30/15m), `contactRateLimiter` (10/15m) | **Fixed Issue** (Live `429` verified on `/contact` & `/auth`) |
| **TL-P9-008** | `GET /api/v1/health`, `/admin/config`, `/blockchain/*` | **High** | Exposed internal Redis host/port, raw error stacks, and raw RPC URLs | Removed `redisEndpoint`/`aiError` from `/health`; applied `maskRpcUrl` redacting RPC paths & secrets | **Fixed Issue** (Vitest + live `S01`) |
| **TL-P9-009** | `/verification/hash`, `/verification/compare` | **High** | Standard `USER` could poison `isTrustedReference`; `/compare` leaked non-owned `mediaId` metadata | Restricted `markTrustedReference` to `ADMIN`/`INVESTIGATOR`; enforced ownership checks on `mediaId`/`referenceMediaId` | **Fixed Issue** (Vitest) |
| **TL-P9-018** | `app.ts`, `correlation.ts` | **Medium** | Global `trust proxy 1`, permissive prod CORS, `X-Correlation-ID` unvalidated, public `/api/docs` in prod | Configurable `TRUST_PROXY`, production-restricted CORS allowlist, `SAFE_CORRELATION_ID` regex, `Permissions-Policy`, `Cache-Control: no-store` on `/auth`, `/api/docs` hidden when `NODE_ENV=production` | **Fixed Issue** (`/api/openapi.json` stays enabled in dev/test; verified `S01`) |
| **TL-P9-019** | `errorHandler.ts`, route list endpoints | **Medium** | `?page=abc` triggered `NaN` Prisma 500s; unbounded list endpoints; unmapped `SyntaxError`/`MulterError`/`P2025` | `parsePagination` (`400` on invalid bounds, clamped `maxLimit`); mapped `SyntaxError`, `entity.too.large`, `MulterError`, and Prisma errors cleanly | **Fixed Issue** (Vitest) |

## 2. Security Headers & Protocol Protections Verified Live
- `Content-Security-Policy`: Restricts scripts/objects (`object-src 'none'`, `frame-ancestors 'none'`, `base-uri 'self'`) — verified present on `GET /api/v1/health` (`200`).
- `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY` / `SAMEORIGIN`, `Cross-Origin-Resource-Policy: same-site`, `Referrer-Policy: no-referrer`.
- Error handler suppresses stack traces in HTTP JSON responses and redacts sensitive log keys (`password`, `token`, `secret`, `privatekey`, `authorization`, `cookie`, `otp`, `recoverycode`, `rawsignature`) in `logger.ts`.

## 3. Accepted Limitations & Untested Vectors
- **Accepted Limitation:** Rate limiters use Express in-memory storage (resets on backend restart; requires external Redis store if multi-instance horizontal scaling is adopted in Phase 10).
- **Accepted Limitation:** `/api/docs` & `/api/openapi.json` remain reachable in `development`/`test` mode cleanly for local engineering tests and are automatically disabled when `NODE_ENV=production`.
- **Not Tested:** Multi-process distributed rate-limit exhaustion across multiple Express instances behind a reverse proxy.
