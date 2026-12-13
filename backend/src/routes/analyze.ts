import { Router, Request, Response, NextFunction } from "express";
import { BlockchainStatus, AnalysisStatus, MediaModality, PredictionLabel, Prisma, RoleName } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../db/prisma";
import { hasAnyRole, requireAuth, requireRoles } from "../middleware/auth";
import { AppError } from "../middleware/errorHandler";
import { aiRateLimiter } from "../middleware/rateLimit";
import { recordAuditLog } from "../services/auditService";
import { dispatchNotification } from "../services/notificationService";
import { processAnalysisJob } from "../workers/analysisProcessor";
import { ensureQueuesReady, QUEUE_NAMES } from "../services/queueService";
import { parsePagination } from "../utils/securityHelpers";

export const analyzeRouter = Router();
let activeSyncAnalyses = 0;

const analyzeBodySchema = z.object({
  mediaId: z.string().min(1),
  sync: z.boolean().optional(),
  detectorProfile: z
    .enum(["auto", "face", "face_deepfake", "general", "ai_generated", "dual"])
    .optional(),
});

async function handleAnalysisTrigger(
  modality: MediaModality,
  req: Request,
  res: Response,
  next: NextFunction
) {
  try {
    const body = analyzeBodySchema.parse(req.body);
    const media = await prisma.media.findUnique({ where: { id: body.mediaId } });
    if (!media || media.isDeleted) {
      throw new AppError(404, "MEDIA_NOT_FOUND", "Media item not found");
    }

    const isPrivileged = hasAnyRole(req.user!.role, RoleName.ADMIN, RoleName.INVESTIGATOR);
    if (!isPrivileged && media.userId !== req.user!.id) {
      throw new AppError(403, "FORBIDDEN", "Not authorized to analyze this media item");
    }

    if (media.modality !== modality) {
      throw new AppError(
        400,
        "MODALITY_MISMATCH",
        `Uploaded media is ${media.modality}, cannot run ${modality} analyzer on it`
      );
    }

    // Duplicate active job prevention
    const activeExisting = await prisma.analysis.findFirst({
      where: {
        mediaId: media.id,
        modality,
        status: { in: [AnalysisStatus.PENDING, AnalysisStatus.QUEUED, AnalysisStatus.PROCESSING] },
      },
    });
    if (activeExisting) {
      res.status(200).json({
        analysis: activeExisting,
        deduplicated: true,
        message: "An active analysis job for this media item is already in progress",
      });
      return;
    }

    const analysis = await prisma.analysis.create({
      data: {
        mediaId: media.id,
        userId: req.user!.id,
        modality,
        status: body.sync ? AnalysisStatus.PROCESSING : AnalysisStatus.QUEUED,
        progress: body.sync ? 10 : 5,
      },
    });

    await recordAuditLog({
      actorUserId: req.user!.id,
      action: `ANALYZE_${modality}_TRIGGERED`,
      resourceType: "Analysis",
      resourceId: analysis.id,
      correlationId: req.correlationId,
      ipAddress: req.ip,
      details: {
        mediaId: media.id,
        sync: Boolean(body.sync),
        ...(body.detectorProfile ? { detectorProfile: body.detectorProfile } : {}),
      },
    });

    if (body.sync) {
      if (activeSyncAnalyses >= 2) {
        throw new AppError(503, "AI_SYNC_BUSY", "Synchronous AI slots saturated; please submit asynchronously");
      }
      activeSyncAnalyses += 1;
      try {
        const completed = await processAnalysisJob({
          analysisId: analysis.id,
          correlationId: req.correlationId,
          detectorProfile: body.detectorProfile,
        });
        res.status(200).json({ analysis: completed });
        return;
      } finally {
        activeSyncAnalyses = Math.max(0, activeSyncAnalyses - 1);
      }
    }

    const queueName =
      modality === MediaModality.IMAGE
        ? QUEUE_NAMES.IMAGE_ANALYSIS
        : modality === MediaModality.VIDEO
          ? QUEUE_NAMES.VIDEO_ANALYSIS
          : QUEUE_NAMES.AUDIO_ANALYSIS;

    try {
      const queues = await ensureQueuesReady();
      const job = await queues[queueName].add(
        `analyze-${modality.toLowerCase()}`,
        {
          analysisId: analysis.id,
          mediaId: media.id,
          userId: req.user!.id,
          correlationId: req.correlationId,
          detectorProfile: body.detectorProfile,
        },
        { jobId: `analysis-${analysis.id}` }
      );
      const updated = await prisma.analysis.update({
        where: { id: analysis.id },
        data: { queueJobId: String(job.id) },
      });
      await dispatchNotification({
        userId: req.user!.id,
        type: "ANALYSIS_STARTED",
        category: "ANALYSIS",
        title: `Analysis Queued: ${media.originalFilename}`,
        message: `${modality} deepfake analysis (${analysis.id}) queued for background execution.`,
        eventKey: `analysis-started-${analysis.id}`,
        metadata: { analysisId: analysis.id, mediaId: media.id, modality },
      }).catch(() => undefined);

      res.status(202).json({
        analysis: updated,
        queue: queueName,
        jobId: String(job.id),
      });
    } catch (queueErr) {
      await prisma.analysis.update({
        where: { id: analysis.id },
        data: {
          status: AnalysisStatus.FAILED,
          errorMessage: `Queue dispatch failed: ${queueErr instanceof Error ? queueErr.message : String(queueErr)}`,
        },
      });
      throw new AppError(
        503,
        "QUEUE_UNAVAILABLE",
        "Background processing queue (Redis/BullMQ) is unavailable"
      );
    }
  } catch (err) {
    next(err);
  }
}

analyzeRouter.post("/image", requireAuth, aiRateLimiter, (req, res, next) =>
  handleAnalysisTrigger(MediaModality.IMAGE, req, res, next)
);

analyzeRouter.post("/video", requireAuth, aiRateLimiter, (req, res, next) =>
  handleAnalysisTrigger(MediaModality.VIDEO, req, res, next)
);

analyzeRouter.post("/audio", requireAuth, aiRateLimiter, (req, res, next) =>
  handleAnalysisTrigger(MediaModality.AUDIO, req, res, next)
);

analyzeRouter.post(
  "/batch",
  requireAuth,
  aiRateLimiter,
  requireRoles(RoleName.RESEARCHER, RoleName.INVESTIGATOR, RoleName.ADMIN),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { mediaIds } = z.object({ mediaIds: z.array(z.string().min(1)).min(1).max(25) }).parse(req.body);
      const uniqueIds = Array.from(new Set(mediaIds));
      const isPrivileged = hasAnyRole(req.user!.role, RoleName.ADMIN, RoleName.INVESTIGATOR);
      const allFound = await prisma.media.findMany({
        where: { id: { in: uniqueIds }, isDeleted: false },
      });
      if (!isPrivileged && allFound.some((m) => m.userId !== req.user!.id)) {
        throw new AppError(403, "FORBIDDEN", "Not authorized to run batch analysis on one or more selected media items");
      }
      const items = isPrivileged ? allFound : allFound.filter((m) => m.userId === req.user!.id);
      const queues = await ensureQueuesReady();
      const created: unknown[] = [];

      for (const m of items) {
        const active = await prisma.analysis.findFirst({
          where: {
            mediaId: m.id,
            modality: m.modality,
            status: { in: [AnalysisStatus.PENDING, AnalysisStatus.QUEUED, AnalysisStatus.PROCESSING] },
          },
        });
        if (active) {
          created.push({ analysisId: active.id, mediaId: m.id, modality: m.modality, deduplicated: true });
          continue;
        }
        const analysis = await prisma.analysis.create({
          data: {
            mediaId: m.id,
            userId: req.user!.id,
            modality: m.modality,
            status: AnalysisStatus.QUEUED,
            progress: 5,
          },
        });
        const queueName =
          m.modality === MediaModality.IMAGE
            ? QUEUE_NAMES.IMAGE_ANALYSIS
            : m.modality === MediaModality.VIDEO
              ? QUEUE_NAMES.VIDEO_ANALYSIS
              : QUEUE_NAMES.AUDIO_ANALYSIS;
        try {
          const job = await queues[queueName].add(
            `batch-${m.modality.toLowerCase()}`,
            { analysisId: analysis.id, mediaId: m.id, userId: req.user!.id, correlationId: req.correlationId },
            { jobId: `analysis-${analysis.id}` }
          );
          await prisma.analysis.update({
            where: { id: analysis.id },
            data: { queueJobId: String(job.id) },
          });
          created.push({ analysisId: analysis.id, mediaId: m.id, modality: m.modality, jobId: String(job.id) });
        } catch (qErr) {
          await prisma.analysis.update({
            where: { id: analysis.id },
            data: { status: AnalysisStatus.FAILED, errorMessage: "Batch queue enqueue failure" },
          });
          throw qErr;
        }
      }

      await recordAuditLog({
        actorUserId: req.user!.id,
        action: "ANALYZE_BATCH_TRIGGERED",
        resourceType: "Analysis",
        correlationId: req.correlationId,
        ipAddress: req.ip,
        details: { requestedCount: uniqueIds.length, queuedCount: created.length },
      });

      res.status(202).json({ queuedCount: created.length, jobs: created });
    } catch (err) {
      next(err);
    }
  }
);

analyzeRouter.get("/history", requireAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const isPrivileged = hasAnyRole(req.user!.role, RoleName.ADMIN, RoleName.INVESTIGATOR);
    const { page, limit, skip } = parsePagination(req.query, { defaultLimit: 25, maxLimit: 100 });
    const modality = req.query.modality ? String(req.query.modality).toUpperCase() : undefined;
    const status = req.query.status ? String(req.query.status).toUpperCase() : undefined;
    const prediction = req.query.prediction ? String(req.query.prediction).toUpperCase() : undefined;
    const blockchainStatus = req.query.blockchainStatus ? String(req.query.blockchainStatus).toUpperCase() : undefined;
    const VALID_BC_STATUSES = new Set([
      "PENDING", "SUBMITTED", "CONFIRMING", "CONFIRMED", "FAILED", "REVERTED", "MISMATCH", "UNKNOWN", "REORGED",
    ]);
    if (blockchainStatus && !VALID_BC_STATUSES.has(blockchainStatus)) {
      throw new AppError(400, "INVALID_FILTER", "Invalid blockchainStatus filter");
    }
    const q = req.query.q ? String(req.query.q).trim().slice(0, 120) : undefined;
    const from = req.query.from ? new Date(String(req.query.from)) : null;
    const to = req.query.to ? new Date(String(req.query.to)) : null;
    const sortBy = req.query.sortBy === "confidence" || req.query.sortBy === "processingTimeMs" ? req.query.sortBy : "createdAt";
    const sortOrder = req.query.sortOrder === "asc" ? "asc" : "desc";

    const createdAt: Prisma.DateTimeFilter = {
      ...(from && !Number.isNaN(from.getTime()) ? { gte: from } : {}),
      ...(to && !Number.isNaN(to.getTime()) ? { lte: to } : {}),
    };

    const where: Prisma.AnalysisWhereInput = {
      ...(isPrivileged ? {} : { userId: req.user!.id }),
      ...(modality && ["IMAGE", "VIDEO", "AUDIO"].includes(modality)
        ? { modality: modality as MediaModality }
        : {}),
      ...(status && ["PENDING", "QUEUED", "PROCESSING", "COMPLETED", "FAILED"].includes(status)
        ? { status: status as AnalysisStatus }
        : {}),
      ...(prediction && ["REAL", "FAKE", "UNCERTAIN", "UNSUPPORTED"].includes(prediction)
        ? { prediction: prediction as PredictionLabel }
        : {}),
      ...(blockchainStatus
        ? { media: { blockchainRecords: { some: { status: blockchainStatus as BlockchainStatus } } } }
        : {}),
      ...(Object.keys(createdAt).length > 0 ? { createdAt } : {}),
      ...(q
        ? {
            OR: [
              { id: { contains: q, mode: "insensitive" } },
              { media: { originalFilename: { contains: q, mode: "insensitive" } } },
              { media: { sha256Hash: { contains: q, mode: "insensitive" } } },
            ],
          }
        : {}),
    };

    const [analyses, total] = await Promise.all([
      prisma.analysis.findMany({
        where,
        include: {
          media: {
            select: {
              id: true,
              originalFilename: true,
              detectedMime: true,
              sha256Hash: true,
              fileSizeBytes: true,
              modality: true,
              createdAt: true,
              blockchainRecords: {
                orderBy: { createdAt: "desc" },
                take: 1,
                select: { id: true, status: true, network: true, transactionHash: true, eventVerified: true },
              },
              forensicRecords: {
                orderBy: { createdAt: "desc" },
                take: 1,
                select: { id: true, status: true, summaryClassification: true },
              },
            },
          },
          aiModel: {
            select: { name: true, version: true, architecture: true },
          },
          _count: { select: { reports: true } },
        },
        orderBy: { [sortBy]: sortOrder },
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.analysis.count({ where }),
    ]);

    res.json({
      analyses: analyses.map((a) => ({
        ...a,
        media: { ...a.media, fileSizeBytes: Number(a.media.fileSizeBytes) },
      })),
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
    });
  } catch (err) {
    next(err);
  }
});

analyzeRouter.get("/:id", requireAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const analysis = await prisma.analysis.findUnique({
      where: { id: String(req.params.id) },
      include: {
        media: {
          include: {
            blockchainRecords: { orderBy: { createdAt: "desc" }, take: 5 },
            evidence: {
              orderBy: { collectedAt: "desc" },
              take: 5,
              include: {
                investigationCase: { select: { id: true, caseNumber: true, title: true } },
                addedBy: { select: { fullName: true } },
              },
            },
          },
        },
        aiModel: true,
        findings: { orderBy: { createdAt: "asc" } },
        forensicRecords: {
          orderBy: { createdAt: "desc" },
          take: 1,
          select: {
            id: true,
            evidenceId: true,
            status: true,
            engineVersion: true,
            metadataClassification: true,
            summaryClassification: true,
            summaryReason: true,
            createdAt: true,
          },
        },
        reports: {
          orderBy: { createdAt: "desc" },
          take: 5,
          select: {
            id: true,
            reportCode: true,
            version: true,
            status: true,
            pdfSha256Hash: true,
            downloadCount: true,
            createdAt: true,
          },
        },
      },
    });
    if (!analysis) {
      throw new AppError(404, "ANALYSIS_NOT_FOUND", "Analysis record not found");
    }
    const isPrivileged = hasAnyRole(req.user!.role, RoleName.ADMIN, RoleName.INVESTIGATOR);
    if (!isPrivileged && analysis.userId !== req.user!.id) {
      throw new AppError(403, "FORBIDDEN", "Not authorized to view this analysis");
    }

    await recordAuditLog({
      actorUserId: req.user!.id,
      action: "ANALYSIS_VIEWED",
      resourceType: "Analysis",
      resourceId: analysis.id,
      correlationId: req.correlationId,
      ipAddress: req.ip,
    });

    res.json({
      analysis: {
        ...analysis,
        media: {
          ...analysis.media,
          fileSizeBytes: Number(analysis.media.fileSizeBytes),
          storagePath: undefined, // Never leak private host filesystem path
        },
      },
    });
  } catch (err) {
    next(err);
  }
});
