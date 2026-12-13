-- Phase 8 Additive Migration: Report Integrity & Versioning, Notification Categories/Delivery/Deduplication, Notification Preferences
-- Preserves all existing rows and tables cleanly.

-- AlterTable: Report
ALTER TABLE "Report" ADD COLUMN     "downloadCount" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "fileSizeBytes" INTEGER,
ADD COLUMN     "lastDownloadedAt" TIMESTAMP(3),
ADD COLUMN     "pdfSha256Hash" TEXT,
ADD COLUMN     "status" TEXT NOT NULL DEFAULT 'COMPLETED',
ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 1;

CREATE INDEX "Report_mediaId_idx" ON "Report"("mediaId");

-- AlterTable: Notification
ALTER TABLE "Notification" ADD COLUMN     "category" TEXT NOT NULL DEFAULT 'SYSTEM',
ADD COLUMN     "emailError" TEXT,
ADD COLUMN     "emailStatus" TEXT,
ADD COLUMN     "eventKey" TEXT,
ADD COLUMN     "readAt" TIMESTAMP(3);

CREATE UNIQUE INDEX "Notification_userId_eventKey_key" ON "Notification"("userId", "eventKey");
CREATE INDEX "Notification_userId_category_idx" ON "Notification"("userId", "category");
CREATE INDEX "Notification_emailStatus_idx" ON "Notification"("emailStatus");

-- CreateTable: NotificationPreference
CREATE TABLE "NotificationPreference" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "emailEnabled" BOOLEAN NOT NULL DEFAULT true,
    "inAppEnabled" BOOLEAN NOT NULL DEFAULT true,
    "analysisCompleted" BOOLEAN NOT NULL DEFAULT true,
    "analysisFailed" BOOLEAN NOT NULL DEFAULT true,
    "forensicsCompleted" BOOLEAN NOT NULL DEFAULT true,
    "reportReady" BOOLEAN NOT NULL DEFAULT true,
    "blockchainUpdates" BOOLEAN NOT NULL DEFAULT true,
    "securityAlerts" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "NotificationPreference_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "NotificationPreference_userId_key" ON "NotificationPreference"("userId");

ALTER TABLE "NotificationPreference" ADD CONSTRAINT "NotificationPreference_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
