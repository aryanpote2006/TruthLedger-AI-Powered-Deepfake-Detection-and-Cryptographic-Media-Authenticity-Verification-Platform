-- Phase 9 Additive Security & Performance Migration
-- Preserves all existing data, tables, and prior migrations cleanly.

-- AlterTable: User (instant JWT revocation, safe pending 2FA setup, TOTP replay & lockout controls)
ALTER TABLE "User" ADD COLUMN     "failed2faAttempts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "lastTotpTimeStep" TEXT,
ADD COLUMN     "pendingTwoFactorSecretEnc" TEXT,
ADD COLUMN     "tokenValidAfter" TIMESTAMP(3),
ADD COLUMN     "twoFactorLockedUntil" TIMESTAMP(3);

-- CreateIndex: RefreshToken active session lookup
CREATE INDEX "RefreshToken_userId_revokedAt_expiresAt_idx" ON "RefreshToken"("userId", "revokedAt", "expiresAt");

-- CreateIndex: Verification by media timeline
CREATE INDEX "Verification_mediaId_createdAt_idx" ON "Verification"("mediaId", "createdAt");

-- CreateIndex: BlockchainRecord media, hash ref, and reconciliation indexes
CREATE INDEX "BlockchainRecord_mediaId_createdAt_idx" ON "BlockchainRecord"("mediaId", "createdAt");
CREATE INDEX "BlockchainRecord_mediaHashId_idx" ON "BlockchainRecord"("mediaHashId");
CREATE INDEX "BlockchainRecord_status_createdAt_idx" ON "BlockchainRecord"("status", "createdAt");
CREATE INDEX "BlockchainRecord_createdAt_idx" ON "BlockchainRecord"("createdAt");

-- CreateIndex: InvestigationCase assignee and sort index
CREATE INDEX "InvestigationCase_assignedToId_updatedAt_idx" ON "InvestigationCase"("assignedToId", "updatedAt");
CREATE INDEX "InvestigationCase_updatedAt_idx" ON "InvestigationCase"("updatedAt");

-- CreateIndex: Evidence foreign-key and custody ordering indexes
CREATE INDEX "Evidence_analysisId_collectedAt_idx" ON "Evidence"("analysisId", "collectedAt");
CREATE INDEX "Evidence_blockchainRecordId_idx" ON "Evidence"("blockchainRecordId");
CREATE INDEX "Evidence_addedById_idx" ON "Evidence"("addedById");
CREATE INDEX "Evidence_collectedAt_idx" ON "Evidence"("collectedAt");

-- CreateIndex: Report unique version per analysis prevents concurrent version race
CREATE UNIQUE INDEX "Report_analysisId_version_key" ON "Report"("analysisId", "version");

-- CreateIndex: AuditLog resourceType, status, and correlation queries
CREATE INDEX "AuditLog_resourceType_createdAt_idx" ON "AuditLog"("resourceType", "createdAt");
CREATE INDEX "AuditLog_status_createdAt_idx" ON "AuditLog"("status", "createdAt");
CREATE INDEX "AuditLog_correlationId_idx" ON "AuditLog"("correlationId");

-- CreateIndex: AgentApprovalRequest requester and sort indexes
CREATE INDEX "AgentApprovalRequest_requestedById_idx" ON "AgentApprovalRequest"("requestedById");
CREATE INDEX "AgentApprovalRequest_createdAt_idx" ON "AgentApprovalRequest"("createdAt");
