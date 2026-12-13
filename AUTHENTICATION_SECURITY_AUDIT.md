# TruthLedger — Authentication & Authorization Security Audit

**Date:** 2026-12-13  
**References:** OWASP ASVS V2 (Authentication), V3 (Session Management), V4 (Access Control)

---

## 1. Confirmed Findings & Remediations

| Finding | Component | Severity | Root Cause (Confirmed Vulnerability) | Implemented Fix | Verification Result |
|---|---|---|---|---|---|
| **TL-P9-002** | `backend/src/routes/auth.ts` (`/2fa/setup`, `/2fa/enable`) | **Critical** | `POST /2fa/setup` overwrote live `twoFactorSecretEnc` directly without password/TOTP re-authentication | Added `User.pendingTwoFactorSecretEnc`; `/2fa/setup` verifies current password (plus active TOTP if 2FA enabled); promotes only on verified `/2fa/enable` and revokes prior sessions | **Fixed Issue** — verified in `phase9-security-and-reliability.test.ts` |
| **TL-P9-003** | `mcp-server/src/server.ts` | **Critical** | Missing `actorEmail` defaulted to `"admin@truthledger.local"`; `RESEARCHER` bypassed analysis/report ownership checks | Fail-closed when `actorEmail` missing; restricted ownership to `ADMIN`/`INVESTIGATOR` or owner (`actor.id`) | **Fixed Issue** — verified in `mcp-phase9-security.test.ts` (3/3 passed) |
| **TL-P9-004** | `backend/src/routes/audit.ts` | **High** | Query `?resourceType=User` overwrote `INVESTIGATOR` `resourceType` allowlist filter via object spread | Wrapped allowlist inside `AND`; returns `403 FORBIDDEN` on unauthorized `resourceType` filters | **Fixed Issue** — verified in unit tests & live `e2e_phase9_security.py` (`S06`) |
| **TL-P9-005** | `backend/src/routes/auth.ts` | **High** | Concurrent requests to `/refresh`, `/verify-email`, `/reset-password`, or recovery codes could replay single-use tokens | Atomic interactive `$transaction` + conditional `updateMany({ where: { id, usedAt/revokedAt: null } })` asserting `count === 1` | **Fixed Issue** — verified in `phase9-security-and-reliability.test.ts` & live `S04` |
| **TL-P9-006** | `backend/src/routes/auth.ts` | **High** | `/2fa/*` lacked `authRateLimiter`; TOTP step reuse allowed; pre-2FA sessions stayed valid; failed 2FA attempts unaudited | Applied `authRateLimiter`, `lastTotpTimeStep` single-step rejection, 5-attempt `twoFactorLockedUntil` cooldown, `AUTH_2FA_FAILED` audit logs, session revocation on `/2fa/enable` & `/2fa/disable` | **Fixed Issue** — verified in `phase9-security-and-reliability.test.ts` |
| **TL-P9-014** | `frontend/src/lib/api.ts`, `AuthContext.tsx` | **High** | Refresh token persisted in `localStorage` (`tl_refresh_token`); reload on `/auth/me` skipped refresh flow | Moved access token purely in memory; `refreshToken` stored strictly in backend `httpOnly` cookie (`withCredentials: true`); `/auth/me` restores session via `POST /auth/refresh` | **Fixed Issue** — verified by `phase9-security-ui.test.tsx` (`localStorage.length === 0`) |
| **TL-P9-015** | `backend/src/routes/auth.ts`, `config/env.ts` | **Medium** | `emailVerified: false` allowed full login in dev; no `/resend-verification` endpoint | Added `POST /auth/resend-verification` and `env.requireEmailVerification` gate (`true` auto-enforced when `NODE_ENV=production`) | **Accepted Limitation** — disabled by default in local dev so Phase 5–8 fixtures work without SMTP steps |
| **TL-P9-016** | `backend/src/middleware/auth.ts`, `config/env.ts`, `admin.ts` | **Medium** | JWT omitted `algorithms: ["HS256"]`, `iss`, `aud`; logout/role-change didn't revoke active access JWTs; weak secrets unchecked | Pinned `HS256` + `iss`/`aud`; validated `iat` vs `user.tokenValidAfter` & active `RefreshToken` `sid`; admin role/suspend revokes sessions; prod rejects `<32` char or placeholder secrets | **Fixed Issue** — verified in unit & live E2E (`S03`, `S05`, `S14`) |
| **TL-P9-017** | `backend/src/routes/auth.ts` | **Medium** | Unknown-email login bypassed Argon2id (timing oracle) and passwords lacked `.max(128)` cap | Added constant-time dummy Argon2id verification on unknown email and capped password fields at `.max(128)` | **Fixed Issue** — runtime verified |

## 2. Role-Based Access Control Matrix (Verified)

| Capability | `USER` | `RESEARCHER` | `INVESTIGATOR` | `ADMIN` |
|---|---|---|---|---|
| Own media, analysis, forensics, PDF reports, notifications | Allowed (Owner only) | Allowed (Owner only) | Allowed | Allowed |
| Anonymized research overview / aggregate exports | Denied (`403`) | Allowed (Aggregated / no third-party raw media) | Allowed | Allowed |
| Forensic GPS/camera full view & investigation cases | GPS Redacted / `403` Cases | `403` | Allowed (Assigned/Evidence scope) | Allowed |
| Audit log inspection | `403` | `403` | Evidence/Analysis/Blockchain resource types only (`403` on `User`) | Unrestricted |
| User role/suspend management, system health, OpenClaw | `403` | `403` | `403` | Allowed (Self-approval blocked `403`) |
