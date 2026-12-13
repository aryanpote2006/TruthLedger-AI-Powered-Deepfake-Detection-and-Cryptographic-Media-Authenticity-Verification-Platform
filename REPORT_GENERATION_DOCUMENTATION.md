# TruthLedger — PDF Forensic Report Generation Documentation

**Generator Service:** [reportService.ts](file:///C:/Users/ARYAN%20POTE/OneDrive/Desktop/Activity%201/backend/src/services/reportService.ts)  
**HTTP Routes:** [reports.ts](file:///C:/Users/ARYAN%20POTE/OneDrive/Desktop/Activity%201/backend/src/routes/reports.ts)  
**Frontend Vault:** `ReportsPage` in [UserDashboardPages.tsx](file:///C:/Users/ARYAN%20POTE/OneDrive/Desktop/Activity%201/frontend/src/pages/dashboard/UserDashboardPages.tsx)

---

## 1. Database Tracking (`Report` Model)

Each generated PDF report persists:
- Unique `reportCode` (e.g., `TL-RPT-YYYYMMDD-XXXXXX`), `userId`, `mediaId`, `analysisId`, `title`.
- `version` (auto-incrementing per `mediaId` across regenerations).
- `status` (`COMPLETED` / failure state tracking).
- `pdfSha256Hash` (64-hex SHA-256 digest computed immediately after PDF file flush on disk).
- `fileSizeBytes` (exact PDF byte length on disk).
- `downloadCount` and `lastDownloadedAt` updated on verified downloads.

Private PDFs are stored strictly inside `env.reportsStorageDir` outside any public frontend directory, and `pdfPath` is stripped from standard API JSON responses.

---

## 2. REST Endpoints (`/api/v1/reports`)

| Endpoint | Method | Purpose |
|---|---|---|
| `/api/v1/reports` | `GET` | Search (`q`), filter by `status`, and paginate (`page`, `limit`) caller's reports (or all for `ADMIN`/`INVESTIGATOR`) |
| `/api/v1/reports/:id` | `GET` | Fetch metadata & checksum details with owner/admin RBAC check |
| `/api/v1/reports/generate` | `POST` | Generate PDF report for `analysisId` |
| `/api/v1/reports/:evidenceId/generate` | `POST` | Evidence-based generation/regeneration alias (increments `version`) |
| `/api/v1/reports/:id/download` | `GET` | Stream verified PDF binary (`application/pdf`) with `X-Report-SHA256` header |

---

## 3. Download Integrity & Path Traversal Controls

Before streaming bytes on `GET /api/v1/reports/:id/download`:
1. **Authorization:** Confirms caller owns the report or holds `ADMIN`/`INVESTIGATOR` role (`403 FORBIDDEN` otherwise; `400` on malformed IDs / encoded traversal segments).
2. **Canonical Containment:** Resolves `path.resolve(report.pdfPath)` inside `path.resolve(env.reportsStorageDir)` to block path traversal.
3. **Live SHA-256 Checksum Check:** Computes SHA-256 of the file currently on disk and compares against `report.pdfSha256Hash`. Any mismatch blocks download with HTTP `500` (`REPORT_INTEGRITY_MISMATCH`).
4. **Audit & Telemetry:** Atomically increments `downloadCount`, records `lastDownloadedAt`, writes a `REPORT_DOWNLOADED` `AuditLog` entry, and returns `X-Report-SHA256`.

---

## 4. Report Structure & Strict Pillar Separation

Generated PDFs present four strictly independent verification findings alongside evidence metadata, custody events (`Evidence`), blockchain receipt verification, and explicit limitations:
1. **AI Manipulation Assessment** (probabilistic model inference, confidence, uncertainty status, model version).
2. **Cryptographic Integrity Result** (evidence SHA-256 digest identity; never equated with source truth).
3. **Digital Forensics Observations** (container/metadata/compression/signal inspection on working copy without exposing unauthorized GPS details to standard users).
4. **Blockchain Registration Status** (distinguishing `NOT_REGISTERED`, local Hardhat development network status, transaction hash, block/event check, and `RPC_UNAVAILABLE` if offline).

Reports never contain `"100% Authentic"` and include the dedicated Final Findings summary and mandatory Disclaimer section (verified cleanly during live `tests/e2e_phase8_experience.py` via `pypdf` extraction and checksum matching).
