# TruthLedger — Security Architecture

**Date:** 2026-12-13  
**Status:** Updated for Phase 9 Hardening

---

## 1. Trust Boundaries & Network Isolation

```
Public / Authenticated Browser (Vite SPA :5173)
  │  Memory-only Access JWT + httpOnly Refresh Cookie (SameSite/Strict CORS)
  ▼
Express API Gateway (:5000, /api/v1) ─── Rate Limiters, Zod Validation, Helmet CSP, RBAC
  ├──► PostgreSQL 18 (:5432, truthledger_app schema) ─── Least-privilege app tables + 17 Phase 9 indexes
  ├──► WSL2 Redis 8 (:6379) & BullMQ Workers ─────────── Signer distributed lock + 6 durable queues
  ├──► FastAPI AI Service (:8000, X-Internal-API-Key) ── Local loopback only, GPU lock, temp sandbox
  ├──► RAG Knowledge Service (:8100, X-Internal-API-Key) ─ Role-filtered FAISS index, HF_HUB_OFFLINE
  ├──► Local Hardhat / EVM RPC (:8545) ───────────────── SHA-256 fingerprint registry only (zero PII)
  └──► Private Media Vault (D:\TruthLedgerData\storage) + Mailpit SMTP (:1025)
```

- **Gateway Isolation:** Browser clients never communicate directly with `ai-service (:8000)` or `rag-service (:8100)`; both internal FastAPI apps require `hmac.compare_digest` on `X-Internal-API-Key`, expose no Swagger/OpenAPI schemas, and fail closed if keys are unconfigured.
- **Private Storage Isolation:** Evidence binaries and generated PDF dossiers reside on `D:\TruthLedgerData` outside the Vite public root and are served only through authenticated, ownership-verified Express streaming routes using `assertContainedFile` (`lstatSync` symlink rejection + `realpathSync` root verification).
- **MCP Server Boundary (`mcp-server`):** Validates `MCP_API_TOKEN` via `timingSafeEqual`, requires an explicit PostgreSQL `actorEmail` (no admin impersonation default), enforces per-tool RBAC and resource ownership, and logs every invocation to `AuditLog`.

## 2. Core Defense-in-Depth Layers (Fixed Issues vs Accepted Risks)

| Security Layer | Implemented Controls (Fixed Issues) | Accepted Limitations / Production Prerequisites |
|---|---|---|
| **Identity & Session** | Argon2id password hashes, `HS256` pinned JWT (`iss`/`aud`), `tokenValidAfter`, active `RefreshToken` `sid` validation, atomic single-use rotation/reuse revocation, 30-day session cap | `REQUIRE_EMAIL_VERIFICATION` auto-enables in `NODE_ENV=production` or explicit opt-in (`true`) while remaining off in local dev test mode |
| **Access Control** | Server-side `requireAuth` + `requireRoles` across `USER`, `RESEARCHER`, `INVESTIGATOR`, `ADMIN`; resource-level owner checks; strict `AND` `INVESTIGATOR` audit scope | No cross-organization multi-tenancy boundary beyond user ownership + investigator/admin privilege tiers |
| **Rate Limiting & DoS** | Endpoint-specific `express-rate-limit` policies (Auth `30`, AI `30`, Blockchain `25`, RAG `30`, Contact `10`, Upload `60`, Global `400` per 15m) + `.max(128)` password guard + `180s` AI cancellation timeout | In-memory rate-limit store resets on API restart and does not share counters across horizontally scaled replicas |
| **Media & Forensics Custody** | Streaming SHA-256 verification before and after analysis/forensics, magic-byte validation, read-only working copy isolation, nested EXIF/GPS redaction for `USER` | `pdfkit` reports and media files are unencrypted at rest on NTFS; rely on OS NTFS ACLs and host disk encryption |
| **Blockchain Boundary** | SHA-256 digest anchoring only; signer mutex in-process + Redis distributed lock; Hardhat dev key blocked outside local chains and non-loopback RPCs | Contract `openRegistration` remains `true` on existing local Hardhat deployment `0x5FbDB...`; public deployment requires disabling `openRegistration` and HSM/KMS signer |
