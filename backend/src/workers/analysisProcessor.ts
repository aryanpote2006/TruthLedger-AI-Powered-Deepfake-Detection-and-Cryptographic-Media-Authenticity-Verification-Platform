import { UnrecoverableError } from "bullmq";
import {
  AnalysisStatus,
  MediaModality,
  PredictionLabel,
  Prisma,
  RoleName,
  UncertaintyStatus,
} from "@prisma/client";
import { prisma } from "../db/prisma";
import { invokeAiAnalysis, PermanentAiError } from "../services/aiClient";
import { dispatchN8nWorkflow } from "../services/n8nService";
import { dispatchNotification } from "../services/notificationService";
import { stripSensitiveForensicFields } from "../utils/forensicPrivacy";
import { sha256FileStream } from "../utils/crypto";
import { logger } from "../utils/logger";
import { persistForensicsFromPayload } from "./forensicsProcessor";

function mapPrediction(raw: unknown): PredictionLabel {
  const s = String(raw || "").toUpperCase();
  if (s === "REAL") return PredictionLabel.REAL;
  if (s === "FAKE") return PredictionLabel.FAKE;
  if (s === "UNSUPPORTED") return PredictionLabel.UNSUPPORTED;
  return PredictionLabel.UNCERTAIN;
}

function mapUncertainty(raw: unknown): UncertaintyStatus {
  const s = String(raw || "").toUpperCase();
  if (s === "CONFIDENT") return UncertaintyStatus.CONFIDENT;
  if (s === "UNSUPPORTED") return UncertaintyStatus.UNSUPPORTED;
  return UncertaintyStatus.UNCERTAIN;
}

export async function processAnalysisJob(params: {
  analysisId: string;
  correlationId?: string;
  detectorProfile?: string;
  rethrowTransient?: boolean;
}) {
  const analysis = await prisma.analysis.findUnique({
    where: { id: params.analysisId },
    include: { media: true, user: true },
  });

  if (!analysis) {
    throw new UnrecoverableError(`Analysis ${params.analysisId} not found`);
  }

  await prisma.analysis.update({
    where: { id: analysis.id },
    data: {
      status: AnalysisStatus.PROCESSING,
      startedAt: new Date(),
      progress: 25,
    },
  });

  try {
    const verifiedDiskSha = await sha256FileStream(analysis.media.storagePath);
    if (verifiedDiskSha !== analysis.media.sha256Hash) {
      const mismatchMsg = "Source evidence SHA-256 on disk does not match ingested fingerprint.";
      await prisma.analysis.update({
        where: { id: analysis.id },
        data: {
          status: AnalysisStatus.FAILED,
          prediction: PredictionLabel.UNSUPPORTED,
          uncertaintyStatus: UncertaintyStatus.UNSUPPORTED,
          progress: 100,
          errorMessage: mismatchMsg,
          completedAt: new Date(),
        },
      });
      throw new UnrecoverableError(mismatchMsg);
    }

    const aiResult = await invokeAiAnalysis({
      modality: analysis.modality,
      filePath: analysis.media.storagePath,
      originalFilename: analysis.media.originalFilename,
      correlationId: params.correlationId,
      detectorProfile: params.detectorProfile,
    });

    if (aiResult.status === "FAILED") {
      const errCode = String(aiResult.error_code || "AI_ANALYSIS_FAILED");
      const errMsg = String(aiResult.error || "AI pipeline rejected invalid media");
      const isTransientAiFailure =
        errCode === "MODEL_UNAVAILABLE" || errCode === "INFERENCE_TIMEOUT";
      if (params.rethrowTransient && isTransientAiFailure) {
        throw new Error(errMsg);
      }
      const updatedFailed = await prisma.analysis.update({
        where: { id: analysis.id },
        data: {
          status: AnalysisStatus.FAILED,
          prediction: PredictionLabel.UNSUPPORTED,
          uncertaintyStatus: UncertaintyStatus.UNSUPPORTED,
          progress: 100,
          errorMessage: errMsg,
          rawResultJson: aiResult as Prisma.InputJsonValue,
          completedAt: new Date(),
        },
        include: { media: true, findings: true, aiModel: true },
      });
      await dispatchNotification({
        userId: analysis.userId,
        userEmail: analysis.user.email,
        type: "ANALYSIS_FAILED",
        category: "ANALYSIS",
        preferenceKey: "analysisFailed",
        title: `Analysis Failed: ${analysis.media.originalFilename}`,
        message: `${analysis.modality} inference could not complete: ${errMsg}`,
        eventKey: `analysis-failed-${analysis.id}`,
        metadata: { analysisId: analysis.id, mediaId: analysis.mediaId, errorCode: errCode },
        emailTemplate: {
          kind: "analysis_failed",
          filename: analysis.media.originalFilename,
          modality: analysis.modality,
          analysisId: analysis.id,
          reason: errMsg,
        },
      }).catch(() => undefined);
      if (params.rethrowTransient) {
        throw new UnrecoverableError(errMsg);
      }
      return updatedFailed;
    }

    const modelName = String(aiResult.model_name || `truthledger-${analysis.modality.toLowerCase()}`);
    const modelVersion = String(aiResult.model_version || "1.0.0");

    const aiModel = await prisma.aIModel.upsert({
      where: { name_version: { name: modelName, version: modelVersion } },
      update: {
        checksumSha256: typeof aiResult.model_checksum_sha256 === "string" ? aiResult.model_checksum_sha256 : undefined,
      },
      create: {
        name: modelName,
        version: modelVersion,
        modality: analysis.modality,
        architecture:
          analysis.modality === MediaModality.IMAGE
            ? modelName.toLowerCase().includes("ai-vs-human")
              ? "SiglipForImageClassification"
              : "ViTForImageClassification"
            : analysis.modality === MediaModality.VIDEO
              ? "VideoMAEForVideoClassification"
              : "Wav2Vec2ForSequenceClassification",
        license: String(aiResult.model_license || "Open-source pretrained"),
        checksumSha256:
          typeof aiResult.model_checksum_sha256 === "string"
            ? aiResult.model_checksum_sha256
            : null,
        supportedFormats:
          analysis.modality === MediaModality.IMAGE
            ? ["JPG", "JPEG", "PNG", "WEBP"]
            : analysis.modality === MediaModality.VIDEO
              ? ["MP4", "MOV"]
              : ["WAV", "MP3", "FLAC"],
        knownLimitations: (aiResult.known_limitations || []) as Prisma.InputJsonValue,
      },
    });

    // Persist sanitized Media snapshot + full role-gated ForensicRecord row cleanly
    if (aiResult.forensics && typeof aiResult.forensics === "object") {
      const f = aiResult.forensics as Record<string, unknown>;
      await persistForensicsFromPayload({
        mediaId: analysis.mediaId,
        userId: analysis.userId,
        analysisId: analysis.id,
        modality: analysis.modality,
        originalSha256: analysis.media.sha256Hash,
        rawForensics: f,
      });
      aiResult.forensics = stripSensitiveForensicFields(f);
    }

    const indicators = Array.isArray(aiResult.indicators)
      ? (aiResult.indicators as Array<Record<string, unknown>>)
      : [];

    const prediction = mapPrediction(aiResult.prediction);
    const uncertaintyStatus = mapUncertainty(aiResult.uncertainty_status);
    const confidence = typeof aiResult.confidence === "number" ? aiResult.confidence : null;

    const updated = await prisma.$transaction(async (tx) => {
      await tx.analysisFinding.deleteMany({ where: { analysisId: analysis.id } });
      if (indicators.length > 0) {
        await tx.analysisFinding.createMany({
          data: indicators.map((ind) => ({
            analysisId: analysis.id,
            findingType: String(ind.type || "INDICATOR"),
            severity: String(ind.severity || "INFO"),
            description: String(ind.description || ""),
            timestampStartSec:
              typeof ind.timestamp_start_sec === "number" ? ind.timestamp_start_sec : null,
            timestampEndSec:
              typeof ind.timestamp_end_sec === "number" ? ind.timestamp_end_sec : null,
            metadataJson: (ind.metadata || ind) as Prisma.InputJsonValue,
          })),
        });
      }

      return tx.analysis.update({
        where: { id: analysis.id },
        data: {
          aiModelId: aiModel.id,
          status: AnalysisStatus.COMPLETED,
          progress: 100,
          prediction,
          confidence,
          fakeProbability:
            typeof aiResult.fake_probability === "number" ? aiResult.fake_probability : null,
          realProbability:
            typeof aiResult.real_probability === "number" ? aiResult.real_probability : null,
          uncertaintyStatus,
          uncertaintyReasons: (aiResult.uncertainty_reasons || []) as Prisma.InputJsonValue,
          processingTimeMs:
            typeof aiResult.processing_time_ms === "number" ? aiResult.processing_time_ms : null,
          deviceUsed: typeof aiResult.device_used === "string" ? aiResult.device_used : null,
          rawResultJson: aiResult as Prisma.InputJsonValue,
          knownLimitations: (aiResult.known_limitations || []) as Prisma.InputJsonValue,
          completedAt: new Date(),
        },
        include: { media: true, findings: true, aiModel: true },
      });
    });

    // In-app + BullMQ/SMTP + n8n Workflow A notification (respects user preferences & never attaches raw private media)
    await dispatchNotification({
      userId: analysis.userId,
      userEmail: analysis.user.email,
      type: "ANALYSIS_COMPLETED",
      category: "ANALYSIS",
      preferenceKey: "analysisCompleted",
      title: `Analysis Completed: ${analysis.media.originalFilename}`,
      message: `Result: ${prediction} (${uncertaintyStatus}), Confidence: ${confidence ?? "N/A"}. Probabilistic AI indicator only.`,
      eventKey: `analysis-completed-${analysis.id}`,
      metadata: { analysisId: analysis.id, prediction, confidence },
      forceDirectEmail: true,
      emailTemplate: {
        kind: "analysis_completed",
        filename: analysis.media.originalFilename,
        modality: analysis.modality,
        analysisId: analysis.id,
        sha256Hash: analysis.media.sha256Hash,
        prediction,
        uncertaintyStatus,
        confidence,
      },
    });

    await dispatchN8nWorkflow({
      eventId: `analysis-complete-${analysis.id}`,
      workflowName: "analysis-notification",
      analysisId: analysis.id,
      summary: {
        analysisId: analysis.id,
        userEmail: analysis.user.email,
        modality: analysis.modality,
        fileName: analysis.media.originalFilename,
        sha256Hash: analysis.media.sha256Hash,
        prediction,
        confidence,
        uncertaintyStatus,
      },
    });

    // Workflow B: Suspicious Media Alert ONLY when prediction is FAKE with confident threshold
    if (
      prediction === PredictionLabel.FAKE &&
      uncertaintyStatus === UncertaintyStatus.CONFIDENT &&
      (confidence ?? 0) >= 0.75
    ) {
      const admins = await prisma.user.findMany({
        where: { role: { name: { in: [RoleName.ADMIN, RoleName.INVESTIGATOR] } }, isSuspended: false },
        select: { id: true, email: true },
      });
      for (const staff of admins) {
        await dispatchNotification({
          userId: staff.id,
          userEmail: staff.email,
          type: "SUSPICIOUS_MEDIA_ALERT",
          category: "SECURITY",
          mandatorySecurity: true,
          title: `Suspicious Media Alert (${analysis.modality})`,
          message: `Analysis ${analysis.id} flagged ${analysis.media.originalFilename} as potential synthetic media (confidence ${confidence}). Requires human review.`,
          eventKey: `suspicious-alert-${analysis.id}-${staff.id}`,
          metadata: { analysisId: analysis.id, mediaId: analysis.mediaId, confidence },
        }).catch(() => undefined);
      }

      await dispatchN8nWorkflow({
        eventId: `suspicious-alert-${analysis.id}`,
        workflowName: "suspicious-media-alert",
        analysisId: analysis.id,
        summary: {
          analysisId: analysis.id,
          mediaId: analysis.mediaId,
          modality: analysis.modality,
          fileName: analysis.media.originalFilename,
          sha256Hash: analysis.media.sha256Hash,
          prediction,
          confidence,
          requiresHumanReview: true,
        },
      });
    }

    return updated;
  } catch (err) {
    if (err instanceof UnrecoverableError) {
      throw err;
    }
    const errMsg = err instanceof Error ? err.message : String(err);
    logger.error("analysis_job_failed", { analysisId: analysis.id, error: errMsg });
    if (params.rethrowTransient) {
      if (err instanceof PermanentAiError) {
        await prisma.analysis.update({
          where: { id: analysis.id },
          data: {
            status: AnalysisStatus.FAILED,
            errorMessage: errMsg,
            completedAt: new Date(),
          },
        });
        await dispatchNotification({
          userId: analysis.userId,
          userEmail: analysis.user.email,
          type: "ANALYSIS_FAILED",
          category: "ANALYSIS",
          preferenceKey: "analysisFailed",
          title: `Analysis Failed: ${analysis.media.originalFilename}`,
          message: `${analysis.modality} inference halted: ${errMsg}`,
          eventKey: `analysis-failed-${analysis.id}`,
          metadata: { analysisId: analysis.id, mediaId: analysis.mediaId },
          emailTemplate: {
            kind: "analysis_failed",
            filename: analysis.media.originalFilename,
            modality: analysis.modality,
            analysisId: analysis.id,
            reason: errMsg,
          },
        }).catch(() => undefined);
        throw new UnrecoverableError(errMsg);
      }
      // Transient transport / AI service unavailability triggers BullMQ retry + backoff
      throw err;
    }
    return prisma.analysis.update({
      where: { id: analysis.id },
      data: {
        status: AnalysisStatus.FAILED,
        errorMessage: errMsg,
        completedAt: new Date(),
      },
    });
  }
}
