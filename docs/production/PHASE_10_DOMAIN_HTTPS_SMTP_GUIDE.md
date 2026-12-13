# TruthLedger Phase 10.7 — Domain, HTTPS/TLS & Production SMTP Guide

**Date:** 2026-12-13  
**Phase:** 10.7 — Reverse Proxy TLS, Security Headers & Email Verification Delivery  
**Status:** COMPLETE WITH EXTERNAL BLOCKER (Local TLS templates and SMTP preflight CLI implemented/tested locally; live domain DNS, public TLS certificate, and external SMTP provider credentials await operator provisioning)

---

## 1. Domain & TLS/HTTPS Reverse Proxy Configuration

Because no external public domain or cloud VM was provisioned in this local environment, TruthLedger ships turnkey native Windows proxy configurations ready for instant operator activation:

- **`deploy/Caddyfile`:** Automatic ACME (Let's Encrypt) HTTPS provisioning, gzip/zstd compression, `300MB` body cap, SPA fallback routing, and `/api/*` reverse proxy to `127.0.0.1:5000` with `X-Forwarded-Proto https`.
- **`deploy/nginx-truthledger.conf`:** HTTP-to-HTTPS `301` redirect, TLS 1.2/1.3, `300M` upload limit, and hardened headers.

### Enforced HTTPS & Security Headers
- `Strict-Transport-Security: max-age=31536000; includeSubDomains`
- `X-Content-Type-Options: nosniff`
- `X-Frame-Options: DENY`
- `Referrer-Policy: strict-origin-when-cross-origin`
- `Permissions-Policy: camera=(), microphone=(), geolocation=()`

Express configuration requirements (`.env.production.example` + `validateProductionEnv`):
- `TRUST_PROXY=1` so `req.ip` and rate-limiting honor the local TLS proxy's `X-Forwarded-For` safely.
- `COOKIE_SECURE=true` enforcing `Secure` cookie transport over TLS.
- `APP_URL` and `CORS_ORIGINS` strictly locked to `https://` origins.

---

## 2. Production SMTP Transition (Replacing Local Mailpit)

- Upgraded `nodemailer` from `6.9.16` to `^10.6.6` in `backend/package.json` (`emailService.ts`), resolving 22 known high CVEs around CRLF/SMTP command injection and address parsing.
- Enforced strict CRLF header stripping (`stripHeaderCrlf()`) on all recipient addresses and subjects.
- Updated `validateProductionEnv()` in `backend/src/config/env.ts`:
  - Blocks `REQUIRE_EMAIL_VERIFICATION=false` in production.
  - Blocks local unauthenticated Mailpit (`127.0.0.1:1025`) in production unless explicitly overridden (`ALLOW_LOCAL_SMTP=true`).
  - Requires `SMTP_USER` and `SMTP_PASS` whenever connecting to an external SMTP relay.

### 2.1 SMTP Preflight Verification CLI (`backend/scripts/verify-smtp.ts`)
Verify TLS handshake and live delivery readiness before launch:
```powershell
npm --prefix backend run smtp:verify
# Optional active test email delivery:
npm --prefix backend run smtp:verify -- --send-test=security@yourdomain.example
```

---

## 3. Honest External Blockers

1. **Public Domain & DNS:** No live custom domain name or public static IP was assigned; public HTTPS termination cannot be executed against external DNS without operator infrastructure.
2. **External Production SMTP Relay:** No external SES/Postmark/SendGrid/SMTP credentials were supplied; live email dispatch in this workstation environment is tested locally against native Mailpit (`127.0.0.1:1025` / `8025`).
