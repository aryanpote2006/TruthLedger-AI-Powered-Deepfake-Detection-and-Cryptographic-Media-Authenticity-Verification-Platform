# TruthLedger — Analytics Documentation

**Service:** [analyticsService.ts](file:///C:/Users/ARYAN%20POTE/OneDrive/Desktop/Activity%201/backend/src/services/analyticsService.ts)  
**Router:** [analytics.ts](file:///C:/Users/ARYAN%20POTE/OneDrive/Desktop/Activity%201/backend/src/routes/analytics.ts)  
**UI Page:** `AdminAnalyticsPage` in [AdminTelemetryPages.tsx](file:///C:/Users/ARYAN%20POTE/OneDrive/Desktop/Activity%201/frontend/src/pages/admin/AdminTelemetryPages.tsx)

---

## 1. Architecture & Performance Guarantees

All analytics calculations execute inside PostgreSQL rather than loading tables into Node.js memory:
- Summary KPIs and breakdowns execute parallel Prisma `count`, `groupBy`, and `aggregate` queries inside `getScopedAnalyticsOverview`.
- Time-series trends (`getTimeSeriesTrends`) execute parameterized PostgreSQL `DATE_TRUNC` SQL aggregations using `COUNT(*) FILTER (WHERE ...)` across `Analysis`, `BlockchainRecord`, and `Report`.

---

## 2. REST API Endpoints (`/api/v1/analytics`)

Every endpoint requires JWT authentication (`requireAuth`).

| Endpoint | Method | Purpose |
|---|---|---|
| `/api/v1/analytics/overview` | `GET` | Complete filtered overview metrics, category/status breakdowns, and `accuracyDisclaimer` |
| `/api/v1/analytics/trends` | `GET` | Hourly (`24h`) or daily time-series buckets for analyses, blockchain outcomes, and reports |
| `/api/v1/analytics/modalities` | `GET` | Modality counts, average processing latency, average confidence, and prediction counts |
| `/api/v1/analytics/blockchain` | `GET` | Total blockchain registrations, `CONFIRMED` fingerprints, and `FAILED`/`REVERTED`/`MISMATCH` totals |
| `/api/v1/analytics/reports` | `GET` | Generated PDF report counts, status breakdown, and cumulative `downloadCount` |

The user dashboard route `GET /api/v1/dashboard/analytics` delegates cleanly to the same analytics service scoped strictly to the caller (`scopeToSelf: true`).

---

## 3. Supported Time Windows & Filters

- **Time Windows (`window` query parameter):** `24h`, `7d`, `30d` (default), `90d`, `all`, or `custom` (with ISO `from` and `to` bounds).
- **Dimensions:**
  - `modality`: `IMAGE`, `VIDEO`, `AUDIO`
  - `status`: `PENDING`, `QUEUED`, `PROCESSING`, `COMPLETED`, `FAILED`
  - `prediction`: `REAL`, `FAKE`, `UNCERTAIN`, `UNSUPPORTED`
  - `blockchainStatus`: `PENDING`, `SUBMITTED`, `CONFIRMING`, `CONFIRMED`, `FAILED`, `REVERTED`, `MISMATCH`, `UNKNOWN`, `REORGED`
  - `role`: `USER`, `RESEARCHER`, `INVESTIGATOR`, `ADMIN` (applied only when caller has multi-user aggregate visibility and is not using `scope=self`)

---

## 4. Role Scoping & Privacy Boundaries

- **`USER` (and any role passing `?scope=self`):** All counts (`totalUploads`, `totalAnalyses`, blockchain, reports, notifications) are restricted to `userId = viewer.id`. User directory counts (`totalUsers`, `activeUsers`, `suspendedUsers`) are omitted (`undefined`).
- **`RESEARCHER`:** Receives anonymized global aggregates (`anonymizedAggregate: true`) for analysis/modality/blockchain/report throughput without user directory counts or other users' notification logs.
- **`INVESTIGATOR`:** Sees evidence/analysis aggregates; notifications remain scoped to self unless `ADMIN`.
- **`ADMIN`:** Sees platform-wide totals including `totalUsers`, `activeUsers`, `suspendedUsers`, and global email delivery status metrics.

---

## 5. Epistemic Accuracy vs. Classification Distribution Policy

Every `overview` and `modalities` response includes the explicit `accuracyDisclaimer`:

> *"Production metrics report classification distribution and model uncertainty rate only. True model accuracy requires labeled ground-truth benchmarks, viewable under documented AIModel benchmarks."*

- `uncertaintyRate` is computed strictly as `uncertainClassifications / completedAnalyses` (or `0` when `completedAnalyses === 0`).
- Unlabeled production predictions are **never** converted into precision, recall, F1, or accuracy percentages.
