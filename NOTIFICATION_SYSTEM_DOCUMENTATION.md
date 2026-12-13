# TruthLedger — Notification System Documentation

**Orchestration:** [notificationService.ts](file:///C:/Users/ARYAN%20POTE/OneDrive/Desktop/Activity%201/backend/src/services/notificationService.ts)  
**HTTP Routes:** [notifications.ts](file:///C:/Users/ARYAN%20POTE/OneDrive/Desktop/Activity%201/backend/src/routes/notifications.ts)  
**Worker Consumer:** [workers/index.ts](file:///C:/Users/ARYAN%20POTE/OneDrive/Desktop/Activity%201/backend/src/workers/index.ts) (`QUEUE_NAMES.EMAIL_NOTIFICATIONS`)  
**Frontend UI:** [NotificationPages.tsx](file:///C:/Users/ARYAN%20POTE/OneDrive/Desktop/Activity%201/frontend/src/pages/notifications/NotificationPages.tsx)

---

## 1. Data Model (`Notification` & `NotificationPreference`)

- **`Notification`:** Stores `userId`, `type`, `category` (`ACCOUNT`, `ANALYSIS`, `FORENSICS`, `BLOCKCHAIN`, `REPORTS`, `SECURITY`, `SYSTEM`), `channel`, `title`, `message`, `eventKey` (unique per `userId` via `Notification_userId_eventKey_key`), `emailStatus` (`PENDING`, `QUEUED`, `SENT`, `FAILED`, `SKIPPED_PREF`, `NOT_APPLICABLE`), `emailError`, `isRead`, `readAt`, `metadataJson`, and `sentAt`.
- **`NotificationPreference`:** Stores per-user channel settings (`emailEnabled`, `inAppEnabled`) and event toggles (`analysisCompleted`, `analysisFailed`, `forensicsCompleted`, `reportReady`, `blockchainUpdates`, `securityAlerts`).

---

## 2. Orchestration, Deduplication & Privacy Controls

`dispatchNotification` enforces:
1. **Idempotent Deduplication:** Checks `[userId, eventKey]` before insert and catches PostgreSQL unique constraint `P2002` cleanly so retried BullMQ jobs or concurrent requests never duplicate alerts.
2. **Metadata Sanitization:** Strips sensitive keys (`storagepath`, `privatekey`, `password`, `token`, `gps`, `latitude`, `longitude`, `sensitivemetadata`) from `metadataJson`.
3. **Preference Enforcement & Security Lock:** Reads or creates `NotificationPreference`. Updates with `securityAlerts: false` are rejected (`400 SECURITY_ALERTS_MANDATORY`). Security events (`mandatorySecurity: true` or `category === "SECURITY"`) still deliver even when user optional preferences are muted.
4. **Queue + Direct Fallback Delivery:** Enqueues SMTP delivery jobs onto BullMQ `email-notifications` (concurrency 4, job ID `notif-email-<id>`). When `forceDirectEmail` is set or Redis queues are unavailable, falls back cleanly to synchronous `sendMail`. Worker updates use `prisma.notification.updateMany` to record `SENT` or `FAILED` (`emailError`).

---

## 3. Triggered Lifecycle Events

- Account registration verification, email verified welcome, password reset request, 2FA/session security notices
- Analysis started, completed (`REAL`/`FAKE`/`UNCERTAIN`), and failed
- Digital forensics inspection completed
- Blockchain registration `SUBMITTED`, `CONFIRMED`, and `FAILED` updates
- PDF verification dossier generation completed (`REPORT_GENERATED`)

---

## 4. REST Endpoints (`/api/v1/notifications`) & UI

| Endpoint | Method | Role / Access | Description |
|---|---|---|---|
| `/api/v1/notifications` | `GET` | Authenticated owner | Filter by `category`, `unreadOnly`, `q` search, `page`, `limit` |
| `/api/v1/notifications/unread-count` | `GET` | Authenticated owner | Lightweight count for header bell badge polling |
| `/api/v1/notifications/:id/read` | `PATCH` | Owner (`403` otherwise) | Marks single notification read (`readAt` + audit log) |
| `/api/v1/notifications/read-all` | `PATCH` | Authenticated owner | Marks all unread notifications read + audit log |
| `/api/v1/notifications/preferences` | `GET` / `PATCH` | Authenticated owner | Loads or updates preferences (`SECURITY_ALERTS_MANDATORY` enforced) |
| `/api/v1/notifications/admin/delivery` | `GET` | `ADMIN` only | Paginated SMTP delivery telemetry & status counts |

Frontend routes: `/dashboard/notifications` (`NotificationCenter`), `/dashboard/settings/notifications` (`NotificationPreferencesPage`), and `/admin/notifications` (`AdminNotificationsPage`).
