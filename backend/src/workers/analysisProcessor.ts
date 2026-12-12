import {
  AnalysisStatus,
  MediaModality,
  PredictionLabel,
  Prisma,
  RoleName,
  UncertaintyStatus,
} from "@prisma/client";
import { prisma } from "../db/prisma";
import { invokeAiAnalysis } from "../services/aiClient";
import { sendMail } from "../services/emailService";
import { dispatchN8nWorkflow } from "../services/n8nService";
import { logger } from "../utils/logger";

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
}) {
  const analysis = await prisma.analysis.findUnique({
    where: { id: params.analysisId },
    include: { media: true, user: true },
  });

  if (!analysis) {
    throw new Error(`Analysis ${params.analysisId} not found`);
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
    const aiResult = await invokeAiAnalysis({
      modality: analysis.modality,
      filePath: analysis.media.storagePath,
      originalFilename: analysis.media.originalFilename,
      correlationId: params.correlationId,
    });

    if (aiResult.status === "FAILED") {
      return prisma.analysis.update({
        where: { id: analysis.id },
        data: {
          status: AnalysisStatus.FAILED,
          prediction: PredictionLabel.UNSUPPORTED,
          uncertaintyStatus: UncertaintyStatus.UNSUPPORTED,
          progress: 100,
          errorMessage: String(aiResult.error || "AI pipeline rejected invalid media"),
          rawResultJson: aiResult as Prisma.InputJsonValue,
          completedAt: new Date(),
        },
        include: { media: true, findings: true, aiModel: true },
      });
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
            ? "ViTForImageClassification"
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

    // Update media forensics snapshot non-destructively
    if (aiResult.forensics && typeof aiResult.forensics === "object") {
      const f = aiResult.forensics as Record<string, unknown>;
      await prisma.media.update({
        where: { id: analysis.mediaId },
        data: {
          forensicsJson: f as Prisma.InputJsonValue,
          metadataInconsistencies: (f.observations || []) as Prisma.InputJsonValue,
        },
      });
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

    // In-app + SMTP + n8n Workflow A notification (never passes raw private media file)
    await prisma.notification.create({
      data: {
        userId: analysis.userId,
        type: "ANALYSIS_COMPLETED",
        channel: "IN_APP",
        title: `Analysis Completed: ${analysis.media.originalFilename}`,
        message: `Result: ${prediction} (${uncertaintyStatus}), Confidence: ${confidence ?? "N/A"}. Probabilistic AI indicator only.`,
        metadataJson: { analysisId: analysis.id, prediction, confidence },
        sentAt: new Date(),
      },
    });

    await sendMail({
      to: analysis.user.email,
      subject: `[TruthLedger] Analysis Complete: ${analysis.media.originalFilename}`,
      text: `Your ${analysis.modality} analysis (${analysis.id}) is complete.\nPrediction: ${prediction} (${uncertaintyStatus})\nConfidence: ${confidence ?? "N/A"}\nSHA-256: ${analysis.media.sha256Hash}\n\nNote: AI classification is probabilistic and does not prove authenticity with 100% certainty.`,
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
        await prisma.notification.create({
          data: {
            userId: staff.id,
            type: "SUSPICIOUS_MEDIA_ALERT",
            channel: "IN_APP",
            title: `Suspicious Media Alert (${analysis.modality})`,
            message: `Analysis ${analysis.id} flagged ${analysis.media.originalFilename} as potential synthetic media (confidence ${confidence}). Requires human review.`,
            metadataJson: { analysisId: analysis.id, mediaId: analysis.mediaId, confidence },
            sentAt: new Date(),
          },
        });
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
    const errMsg = err instanceof Error ? err.message : String(err);
    logger.error("analysis_job_failed", { analysisId: analysis.id, error: errMsg });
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
