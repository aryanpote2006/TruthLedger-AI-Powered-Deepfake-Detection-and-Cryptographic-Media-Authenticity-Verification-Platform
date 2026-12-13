# TruthLedger — Dashboard Documentation

This document describes the four role-scoped dashboard experiences and shared UX navigation implemented in the TruthLedger React frontend ([App.tsx](file:///C:/Users/ARYAN%20POTE/OneDrive/Desktop/Activity%201/frontend/src/App.tsx) and [DashboardLayout.tsx](file:///C:/Users/ARYAN%20POTE/OneDrive/Desktop/Activity%201/frontend/src/components/layout/DashboardLayout.tsx)).

---

## 1. Navigation & Role Access Model

[DashboardLayout.tsx](file:///C:/Users/ARYAN%20POTE/OneDrive/Desktop/Activity%201/frontend/src/components/layout/DashboardLayout.tsx) renders:
- Persistent header with unread notification bell badge (polled from `GET /api/v1/notifications/unread-count`).
- Responsive desktop sidebar and mobile slide-over drawer (`Open navigation menu` / `Close navigation menu` accessible triggers).
- Strict role visibility:
  - Standard `USER` sees **Verification Workspace** (`/dashboard`, `/dashboard/new-analysis`, image/video/audio detection, `/dashboard/history`, `/dashboard/verifications`, `/dashboard/forensics`, `/dashboard/reports`, `/dashboard/notifications`, `/dashboard/settings`, `/dashboard/settings/notifications`) and does not see Investigator, Researcher, or Admin navigation groups.
  - `RESEARCHER` adds **Research Studio** (`/research` / `/researcher/dashboard`, `/research/analytics`).
  - `INVESTIGATOR` adds **Investigator Console** (`/investigator` / `/investigator/dashboard`, `/investigator/audit-logs`).
  - `ADMIN` adds **Administration** (`/admin` / `/admin/dashboard`, `/admin/analytics`, `/admin/system-health`, `/admin/reports`, `/admin/notifications`, `/admin/users`, `/admin/audit-logs`).

Backend route middleware (`requireAuth` and `requireRoles`) enforces all permissions server-side regardless of client routing.

---

## 2. User Dashboard (`/dashboard`)

Implemented in [UserDashboardPages.tsx](file:///C:/Users/ARYAN%20POTE/OneDrive/Desktop/Activity%201/frontend/src/pages/dashboard/UserDashboardPages.tsx) backed by `GET /api/v1/dashboard/overview` and `GET /api/v1/dashboard/activity`:
- **PostgreSQL KPI Cards:** Uploaded files, completed analyses, processing/queued analyses, failed analyses, blockchain registrations, verification reports, and unread notifications.
- **Data Visualizations (Recharts):** Modality distribution, classification distribution (`REAL`, `FAKE`, `UNCERTAIN`, `UNSUPPORTED`), and recent trend activity.
- **Recent Feeds & Quick Actions:** Recent uploads, analyses, forensics inspections, blockchain activity, and generated PDF reports with direct shortcuts to upload/analyze media, verify SHA-256 digests, and open the Notification Center.
- **Privacy Isolation:** Strictly queries records belonging to `req.user.id`.

### Analysis History (`/dashboard/history`) & Reports (`/dashboard/reports`)
- **Analysis History:** Supports server-side text search (`q`), modality/status/prediction filters, sorting, and pagination (`GET /api/v1/analyze/history` or `/api/v1/analysis/history`). Opening **Inspect** loads `GET /api/v1/analyze/:id` displaying independent sections (`1. AI Detection & Uncertainty`, `2. SHA-256 Cryptographic Identity`, plus model provenance, forensic findings, metadata, blockchain state, custody events, and report versions) without merging independent signals into a single score.
- **Reports Vault:** Lists versioned PDF reports with search/pagination (`GET /api/v1/reports`), **SHA Verified** checksum badges (`pdfSha256Hash`), **Download** (`GET /api/v1/reports/:id/download`), and versioned regeneration.

---

## 3. Researcher Dashboard (`/research` and `/researcher/dashboard`)

Implemented in [ResearcherPages.tsx](file:///C:/Users/ARYAN%20POTE/OneDrive/Desktop/Activity%201/frontend/src/pages/research/ResearcherPages.tsx):
- Consumes `GET /api/v1/research/overview`, `GET /api/v1/research/export?format=csv|json`, dataset endpoints, and `AdminAnalyticsPage`.
- Displays **anonymized** aggregate platform modality/classification metrics alongside **Documented Ground-Truth Benchmarks** (showing explicit sample counts, model versions, and dataset provenance rather than inventing accuracy from unlabeled production predictions).
- Blocks researchers from private user file paths, GPS metadata, case custody internals, and `/api/v1/admin/*` system telemetry.

---

## 4. Investigator Dashboard (`/investigator` and `/investigator/dashboard`)

Implemented in [InvestigatorPages.tsx](file:///C:/Users/ARYAN%20POTE/OneDrive/Desktop/Activity%201/frontend/src/pages/investigator/InvestigatorPages.tsx):
- Manages investigation cases (`GET /api/v1/cases`), `assignedToMe` filtering, case evidence inventory inspection (`Inspect Evidence` loading `GET /api/v1/cases/:id` with chain-of-custody notes and SHA-256 fingerprints), forensic timelines, blockchain verification status, and authorized reports.
- Provides evidence-scoped audit trail visibility at `/investigator/audit-logs` (`GET /api/v1/audit-logs`, restricted server-side to forensic/evidence/blockchain/case resource types).

---

## 5. Admin Dashboard (`/admin` and `/admin/dashboard`)

Implemented in [AdminPages.tsx](file:///C:/Users/ARYAN%20POTE/OneDrive/Desktop/Activity%201/frontend/src/pages/admin/AdminPages.tsx) and [AdminTelemetryPages.tsx](file:///C:/Users/ARYAN%20POTE/OneDrive/Desktop/Activity%201/frontend/src/pages/admin/AdminTelemetryPages.tsx):
- **System Overview:** Real PostgreSQL counts for users, active vs suspended accounts, uploads, analyses by status, blockchain registrations/failures, generated reports, and notification email delivery counts.
- **Infrastructure & Health Monitor (`/admin/system-health`):** Polls `GET /api/v1/admin/system-health` across all **9 native services**:
  1. Express API Gateway (`uptimeSeconds`, `memoryRssMb`)
  2. PostgreSQL 18 (`latencyMs`)
  3. WSL2 Redis 8 (`endpoint`, `pingLatencyMs`)
  4. BullMQ Workers (`totalWorkers`, plus per-queue `workers`, `waiting`, `active`, `completed`, `failed` table)
  5. FastAPI AI Service (reachability + GPU telemetry)
  6. RAG Knowledge Service (`connected`, `latencyMs`)
  7. Hardhat / Blockchain RPC (`network`, `blockNumber`)
  8. Mailpit SMTP (`host`, `port`)
  9. n8n Automation (`status`)
- **Admin Telemetry Views:** `/admin/analytics` (`AdminAnalyticsPage`), `/admin/reports` (`AdminReportsPage`), `/admin/notifications` (`AdminNotificationsPage` backed by `GET /api/v1/notifications/admin/delivery`), `/admin/users`, and `/admin/audit-logs`.
