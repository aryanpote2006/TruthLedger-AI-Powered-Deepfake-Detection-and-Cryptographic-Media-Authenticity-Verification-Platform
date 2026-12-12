# TruthLedger API Documentation

Base URL: `http://localhost:5000/api/v1`  
Interactive OpenAPI/Swagger UI: `http://localhost:5000/api/docs` (`GET /api/openapi.json`)

## Authentication (`/api/v1/auth`)
- `POST /auth/register` — Register a `USER` account and dispatch Mailpit verification email.
- `POST /auth/verify-email` — Verify email with one-time SHA-256-hashed token.
- `POST /auth/login` — Authenticate with Argon2id password + optional TOTP/recovery code; issues JWT access & rotated refresh tokens.
- `POST /auth/refresh` — Rotate refresh token; detects reuse and revokes token family.
- `POST /auth/logout` — Revoke current refresh token session.
- `POST /auth/forgot-password` & `POST /auth/reset-password` — Password reset lifecycle.
- `GET /auth/me` — Authenticated user profile & RBAC permissions.
- `POST /auth/2fa/setup`, `POST /auth/2fa/enable`, `POST /auth/2fa/disable` — TOTP 2FA lifecycle.
- `GET /auth/sessions`, `DELETE /auth/sessions/:id` — Session inspection & revocation.

## Media (`/api/v1/media`)
- `POST /media/upload` — Multipart upload to private storage with magic-byte validation and streaming SHA-256.
- `GET /media` & `GET /media/:id` — List/inspect media owned by user (or all for `INVESTIGATOR`/`ADMIN`).
- `GET /media/:id/preview` — RBAC-protected evidence stream (never exposed via static webroot).
- `DELETE /media/:id` — Archive/delete non-case-locked media.

## AI Analysis (`/api/v1/analyze`)
- `POST /analyze/image`, `POST /analyze/video`, `POST /analyze/audio` — Queue BullMQ jobs (`sync: true` optional).
- `POST /analyze/batch` — Batch queue (`RESEARCHER`, `INVESTIGATOR`, `ADMIN`).
- `GET /analyze/history` & `GET /analyze/:id` — Retrieve results, indicators, uncertainty reasons, and forensics.

## Cryptographic Verification (`/api/v1/verification`)
- `POST /verification/hash` — Compute & record streaming SHA-256.
- `POST /verification/compare` — Compare submitted file/digest against reference SHA-256.
- `GET /verification/history` & `GET /verification/:id` — Verification records.

## Blockchain (`/api/v1/blockchain`)
- `GET /blockchain/status` — Live RPC & contract telemetry.
- `POST /blockchain/register` — Mine real `TruthLedgerRegistry.registerFingerprint` transaction.
- `GET /blockchain/verify/:hash` — Verify SHA-256 against smart contract & detect DB mismatches.
- `GET /blockchain/transaction/:id` & `GET /blockchain/records` — Transaction history.

## Reports (`/api/v1/reports`)
- `POST /reports/generate` — Generate separated PDF verification report.
- `GET /reports`, `GET /reports/:id`, `GET /reports/:id/download` — List, inspect, and download PDF.

## Research, Cases & Admin
- `GET /research/overview`, `GET/POST/DELETE /research/datasets`, `GET /research/models`
- `GET/POST /cases`, `GET/PATCH /cases/:id`, `POST /cases/:id/evidence`, `GET /cases/timeline/all`
- `GET /admin/dashboard`, `GET /admin/users`, `PATCH /admin/users/:id/role`, `PATCH /admin/users/:id/suspend`, `GET /admin/roles`, `GET /admin/audit-logs`, `GET /admin/system-health`, `GET /admin/models`, `POST /admin/models/unload`, `GET /admin/config`

## Practical AI Tools & Health
- `GET /health`, `GET /dashboard/overview`, `GET /notifications`, `POST /contact`
- `GET /integrations/status`, `GET /integrations/n8n/history`, `POST /integrations/n8n/webhook`, `GET /integrations/n8n/daily-summary`, `POST /integrations/n8n/trigger-summary`
- `GET /mcp/status`, `GET /integrations/mcp/history`
- `POST /rag/query`, `GET /rag/documents`, `POST /rag/ingest`
- `GET /integrations/openclaw/status`, `POST /integrations/openclaw/monitor`, `POST /integrations/openclaw/request-approval`, `PATCH /integrations/openclaw/approvals/:id`
