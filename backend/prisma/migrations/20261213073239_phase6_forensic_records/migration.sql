-- CreateTable
CREATE TABLE "ForensicRecord" (
    "id" TEXT NOT NULL,
    "evidenceId" TEXT,
    "mediaId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "analysisId" TEXT,
    "modality" "MediaModality" NOT NULL,
    "status" "AnalysisStatus" NOT NULL DEFAULT 'PENDING',
    "queueJobId" TEXT,
    "progress" INTEGER NOT NULL DEFAULT 0,
    "engineVersion" TEXT,
    "toolVersionsJson" JSONB,
    "originalSha256" TEXT NOT NULL,
    "workingCopySha256" TEXT,
    "originalModified" BOOLEAN NOT NULL DEFAULT false,
    "evidenceIntegrityStatus" TEXT,
    "metadataClassification" TEXT,
    "summaryClassification" TEXT,
    "summaryReason" TEXT,
    "metadataJson" JSONB,
    "sensitiveMetadataJson" JSONB,
    "indicatorsJson" JSONB,
    "timelineJson" JSONB,
    "spectrogramJson" JSONB,
    "limitationsJson" JSONB,
    "errorMessage" TEXT,
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ForensicRecord_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ForensicRecord_userId_idx" ON "ForensicRecord"("userId");

-- CreateIndex
CREATE INDEX "ForensicRecord_mediaId_idx" ON "ForensicRecord"("mediaId");

-- CreateIndex
CREATE INDEX "ForensicRecord_analysisId_idx" ON "ForensicRecord"("analysisId");

-- CreateIndex
CREATE INDEX "ForensicRecord_status_idx" ON "ForensicRecord"("status");

-- CreateIndex
CREATE INDEX "ForensicRecord_createdAt_idx" ON "ForensicRecord"("createdAt");

-- AddForeignKey
ALTER TABLE "ForensicRecord" ADD CONSTRAINT "ForensicRecord_mediaId_fkey" FOREIGN KEY ("mediaId") REFERENCES "Media"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ForensicRecord" ADD CONSTRAINT "ForensicRecord_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ForensicRecord" ADD CONSTRAINT "ForensicRecord_analysisId_fkey" FOREIGN KEY ("analysisId") REFERENCES "Analysis"("id") ON DELETE SET NULL ON UPDATE CASCADE;
