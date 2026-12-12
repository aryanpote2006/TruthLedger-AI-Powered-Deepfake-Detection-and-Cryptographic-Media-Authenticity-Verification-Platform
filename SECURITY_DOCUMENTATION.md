# TruthLedger Security Documentation

## 1. Authentication & Session Architecture
- **Password Hashing:** Argon2id (`memoryCost=19456`, `timeCost=2`, `parallelism=1`). Plaintext passwords are never stored.
- **Access Tokens:** Short-lived JWT access tokens (`JWT_ACCESS_EXPIRES_IN=15m`) signed with `JWT_ACCESS_SECRET`.
- **Refresh Token Rotation & Reuse Detection:** Refresh tokens are persisted in PostgreSQL (`RefreshToken`) only as SHA-256 hashes (`tokenHash`). Replaying a previously rotated token revokes all active tokens in that `familyId` and writes a `BLOCKED` audit entry.
- **Two-Factor Authentication (2FA):** TOTP secrets are encrypted at rest with AES-256-GCM (`APP_ENCRYPTION_KEY`) and paired with 8 Argon2id-hashed single-use recovery codes.
- **Email Verification & Password Reset:** One-time tokens are stored solely as SHA-256 digests with expiration timestamps.

## 2. Authorization & Role-Based Access Control (RBAC)
- Four normalized roles (`USER`, `RESEARCHER`, `INVESTIGATOR`, `ADMIN`) backed by `Role`, `Permission`, and `RolePermission` tables.
- Every protected Express endpoint validates JWT + account suspension status (`isSuspended`) + role/ownership permissions on the server.

## 3. File Upload, Storage, and Forensics Security
- **Magic-Byte Validation:** Uploaded files are verified via binary magic signatures (`JPEG`, `PNG`, `WEBP`, `WAV`, `MP3`, `FLAC`, `MP4/MOV`) at both Express and FastAPI boundaries; spoofed extensions are rejected (`415`) or flagged as forensic inconsistencies.
- **Private Storage Isolation:** Evidence files are stored on `D:\TruthLedgerData\storage` with randomized UUID names and are never served via public static routes. Authenticated streaming (`/api/v1/media/:id/preview`) enforces ownership/investigator/admin RBAC and sets `X-Content-Type-Options: nosniff`.
- **Evidence Integrity:** Originals are never overwritten during AI inference or forensic probing.

## 4. Network, API, & Internal Service Protection
- **HTTP Hardening:** `helmet`, strict CORS origins, compression, JSON body caps (`2mb`), and tiered `express-rate-limit` policies (general, auth, upload).
- **Internal Service Keys:** FastAPI AI (`:8000`) and RAG (`:8100`) require timing-safe `X-Internal-API-Key` headers.
- **n8n Webhooks:** Signed with `X-TruthLedger-Signature` HMAC-SHA256 and deduplicated via unique `eventId`.
- **MCP Server:** Requires `MCP_API_TOKEN` + user role verification, validates inputs via Zod, restricts queries to 7 controlled tools (no arbitrary SQL or filesystem access), and logs every invocation in `MCPExecution`.
- **OpenClaw Administrative Agent:** Restricted to read-only health/monitoring tasks on a dedicated service account (`openclaw-monitor@truthledger.local`). Sensitive actions (`suspend_account`, data deletion, contract deployment) are blocked from autonomous execution and routed to `AgentApprovalRequest` for human administrator sign-off.
