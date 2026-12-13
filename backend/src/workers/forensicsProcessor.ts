import { UnrecoverableError } from "bullmq";
import { AnalysisStatus, Prisma } from "@prisma/client";
import { prisma } from "../db/prisma";
import { invokeCpuForensics, PermanentAiError } from "../services/aiClient";
import { dispatchNotification } from "../services/notificationService";
import { stripSensitiveForensicFields } from "../utils/forensicPrivacy";
import { sha256FileStream } from "../utils/crypto";
import { logger } from "../utils/logger";

export async function persistForensicsFromPayload(params: {
  mediaId: string;
  userId: string;
  analysisId?: string | null;
  forensicRecordId?: string | null;
  modality: "IMAGE" | "VIDEO" | "AUDIO";
  originalSha256: string;
  rawForensics: Record<string, unknown>;
}) {
  const f = params.rawForensics;
  const sensitive =
    f.sensitive_metadata && typeof f.sensitive_metadata === "object"
      ? (f.sensitive_metadata as Record<string, unknown>)
      : null;
  const sanitized = stripSensitiveForensicFields(f);

  const evidencePres =
    f.evidence_preservation && typeof f.evidence_preservation === "object"
      ? (f.evidence_preservation as Record<string, unknown>)
      : {};
  const summaryObj =
    f.forensic_summary && typeof f.forensic_summary === "object"
      ? (f.forensic_summary as Record<string, unknown>)
      : {};

  const originalModified = Boolean(evidencePres.original_modified);
  const workingCopySha =
    typeof evidencePres.working_copy_sha256 === "string" ? evidencePres.working_copy_sha256 : null;
  const isValid = f.valid !== false;

  await prisma.media.update({
    where: { id: params.mediaId },
    data: {
      forensicsJson: sanitized as Prisma.InputJsonValue,
      metadataInconsistencies: (Array.isArray(f.indicators)
        ? f.indicators
        : Array.isArray(f.observations)
          ? f.observations
          : []) as Prisma.InputJsonValue,
    },
  });

  const baseMeta =
    f.metadata_sections && typeof f.metadata_sections === "object"
      ? {
          ...(f.metadata_sections as Record<string, unknown>),
          ...(Array.isArray(f.sampled_frames) ? { sampled_frames: f.sampled_frames } : {}),
        }
      : sanitized;

  const payload = {
    evidenceId: typeof evidencePres.evidence_id === "string" ? evidencePres.evidence_id : null,
    analysisId: params.analysisId ?? null,
    status: isValid ? AnalysisStatus.COMPLETED : AnalysisStatus.FAILED,
    progress: 100,
    engineVersion: typeof f.engine_version === "string" ? f.engine_version : "truthledger-forensics-1.0.0",
    toolVersionsJson: (f.tool_versions ?? {}) as Prisma.InputJsonValue,
    originalSha256: params.originalSha256,
    workingCopySha256: workingCopySha,
    originalModified,
    evidenceIntegrityStatus: originalModified
      ? "ORIGINAL_HASH_MISMATCH"
      : workingCopySha && workingCopySha !== params.originalSha256
        ? "WORKING_COPY_HASH_MISMATCH"
        : workingCopySha && workingCopySha === params.originalSha256
          ? "PRESERVED_AND_VERIFIED"
          : "PRESERVED",
    metadataClassification:
      typeof f.metadata_classification === "string" ? f.metadata_classification : null,
    summaryClassification:
      typeof summaryObj.classification === "string"
        ? summaryObj.classification
        : isValid
          ? "NO_SIGNIFICANT_INCONSISTENCIES"
          : String(f.error_code || "UNSUPPORTED"),
    summaryReason:
      typeof summaryObj.reason === "string"
        ? summaryObj.reason
        : typeof f.error === "string"
          ? f.error
          : null,
    metadataJson: baseMeta as Prisma.InputJsonValue,
    sensitiveMetadataJson: (sensitive ?? Prisma.JsonNull) as Prisma.InputJsonValue,
    indicatorsJson: (Array.isArray(f.indicators)
      ? f.indicators
      : Array.isArray(f.observations)
        ? f.observations
        : []) as Prisma.InputJsonValue,
    timelineJson: (Array.isArray(f.timeline) ? f.timeline : []) as Prisma.InputJsonValue,
    spectrogramJson: (f.spectrogram ?? Prisma.JsonNull) as Prisma.InputJsonValue,
    limitationsJson: (Array.isArray(f.limitations) ? f.limitations : []) as Prisma.InputJsonValue,
    errorMessage: isValid ? null : String(f.error || "Unsupported or unreadable media container"),
    completedAt: new Date(),
  };

  if (params.forensicRecordId) {
    return prisma.forensicRecord.update({
      where: { id: params.forensicRecordId },
      data: payload,
      include: { media: true },
    });
  }

  return prisma.forensicRecord.create({
    data: {
      ...payload,
      mediaId: params.mediaId,
      userId: params.userId,
      modality: params.modality,
      startedAt: new Date(),
    },
    include: { media: true },
  });
}

export async function processForensicJob(params: {
  forensicRecordId: string;
  correlationId?: string;
  rethrowTransient?: boolean;
}) {
  const record = await prisma.forensicRecord.findUnique({
    where: { id: params.forensicRecordId },
    include: { media: true },
  });

  if (!record || !record.media) {
    throw new UnrecoverableError(`ForensicRecord ${params.forensicRecordId} not found`);
  }

  await prisma.forensicRecord.update({
    where: { id: record.id },
    data: { status: AnalysisStatus.PROCESSING, progress: 25, startedAt: new Date() },
  });

  try {
    // Re-verify host evidence bytes have not drifted prior to passing to Python worker
    const currentHash = await sha256FileStream(record.media.storagePath);
    if (currentHash !== record.media.sha256Hash) {
      await prisma.forensicRecord.update({
        where: { id: record.id },
        data: {
          status: AnalysisStatus.FAILED,
          originalModified: true,
          evidenceIntegrityStatus: "PRE_ANALYSIS_HASH_MISMATCH",
          errorMessage: "Stored original media SHA-256 differs from ingested record.",
          progress: 100,
          completedAt: new Date(),
        },
      });
      throw new UnrecoverableError("Stored evidence integrity check failed before inspection.");
    }

    const raw = await invokeCpuForensics({
      modality: record.modality,
      filePath: record.media.storagePath,
      originalFilename: record.media.originalFilename,
      correlationId: params.correlationId,
    });

    const postHash = await sha256FileStream(record.media.storagePath);
    if (postHash !== record.media.sha256Hash) {
      await prisma.forensicRecord.update({
        where: { id: record.id },
        data: {
          status: AnalysisStatus.FAILED,
          originalModified: true,
          evidenceIntegrityStatus: "POST_FORENSICS_HASH_MISMATCH",
          errorMessage: "Original evidence hash changed after forensic processing.",
          progress: 100,
          completedAt: new Date(),
        },
      });
      throw new UnrecoverableError("Original evidence integrity altered during processing.");
    }

    if (raw.valid === false && String(raw.error_code || "") === "DIGITAL_FORENSICS_TIMEOUT" && params.rethrowTransient) {
      throw new Error(String(raw.error || "Digital forensics processing timed out"));
    }

    const updated = await persistForensicsFromPayload({
      mediaId: record.mediaId,
      userId: record.userId,
      analysisId: record.analysisId,
      forensicRecordId: record.id,
      modality: record.modality,
      originalSha256: record.media.sha256Hash,
      rawForensics: raw,
    });

    if (raw.valid === false && params.rethrowTransient) {
      throw new UnrecoverableError(String(raw.error || "Invalid or unsupported media format"));
    }

    if (raw.valid !== false) {
      await dispatchNotification({
        userId: record.userId,
        type: "FORENSICS_COMPLETED",
        category: "FORENSICS",
        preferenceKey: "forensicsCompleted",
        title: `Digital Forensics Complete: ${record.media.originalFilename}`,
        message: `Forensic summary: ${updated.summaryClassification ?? "COMPLETED"}. Original file SHA-256 preserved.`,
        eventKey: `forensics-completed-${updated.id}`,
        metadata: {
          forensicRecordId: updated.id,
          mediaId: record.mediaId,
          summaryClassification: updated.summaryClassification,
        },
        emailTemplate: {
          kind: "forensics_completed",
          filename: record.media.originalFilename,
          modality: record.modality,
          forensicRecordId: updated.id,
          summaryClassification: updated.summaryClassification || "NO_SIGNIFICANT_INCONSISTENCIES",
        },
      }).catch(() => undefined);
    }

    return updated;
  } catch (err) {
    if (err instanceof UnrecoverableError) {
      throw err;
    }
    const errMsg = err instanceof Error ? err.message : String(err);
    logger.error("forensics_job_failed", { forensicRecordId: record.id, error: errMsg });

    if (params.rethrowTransient) {
      if (err instanceof PermanentAiError) {
        await prisma.forensicRecord.update({
          where: { id: record.id },
          data: {
            status: AnalysisStatus.FAILED,
            errorMessage: errMsg,
            progress: 100,
            completedAt: new Date(),
          },
        });
        throw new UnrecoverableError(errMsg);
      }
      throw err;
    }

    return prisma.forensicRecord.update({
      where: { id: record.id },
      data: {
        status: AnalysisStatus.FAILED,
        errorMessage: errMsg,
        progress: 100,
        completedAt: new Date(),
      },
      include: { media: true },
    });
  }
}
