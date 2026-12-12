import { Router, Request, Response, NextFunction } from "express";
import { AnalysisStatus, MediaModality, Prisma, RoleName } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../db/prisma";
import { hasAnyRole, requireAuth, requireRoles } from "../middleware/auth";
import { AppError } from "../middleware/errorHandler";
import { recordAuditLog } from "../services/auditService";
import { processAnalysisJob } from "../workers/analysisProcessor";
import { getQueues, QUEUE_NAMES } from "../services/queueService";

export const analyzeRouter = Router();

const analyzeBodySchema = z.object({
  mediaId: z.string().min(1),
  sync: z.boolean().optional(),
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

    const isPrivileged = hasAnyRole(req.user!.role, RoleName.ADMIN, RoleName.INVESTIGATOR, RoleName.RESEARCHER);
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
      details: { mediaId: media.id, sync: Boolean(body.sync) },
    });

    if (body.sync) {
      const completed = await processAnalysisJob({
        analysisId: analysis.id,
        correlationId: req.correlationId,
      });
      res.status(200).json({ analysis: completed });
      return;
    }

    const queueName =
      modality === MediaModality.IMAGE
        ? QUEUE_NAMES.IMAGE_ANALYSIS
        : modality === MediaModality.VIDEO
          ? QUEUE_NAMES.VIDEO_ANALYSIS
          : QUEUE_NAMES.AUDIO_ANALYSIS;

    try {
      const queues = getQueues();
      const job = await queues[queueName].add(
        `analyze-${modality.toLowerCase()}`,
        {
          analysisId: analysis.id,
          mediaId: media.id,
          userId: req.user!.id,
          correlationId: req.correlationId,
        },
        { jobId: `analysis-${analysis.id}` }
      );
      const updated = await prisma.analysis.update({
        where: { id: analysis.id },
        data: { queueJobId: String(job.id) },
      });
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
        "Background processing queue (Redis/BullMQ) is unavailable",
        queueErr instanceof Error ? queueErr.message : String(queueErr)
      );
    }
  } catch (err) {
    next(err);
  }
}

analyzeRouter.post("/image", requireAuth, (req, res, next) =>
  handleAnalysisTrigger(MediaModality.IMAGE, req, res, next)
);

analyzeRouter.post("/video", requireAuth, (req, res, next) =>
  handleAnalysisTrigger(MediaModality.VIDEO, req, res, next)
);

analyzeRouter.post("/audio", requireAuth, (req, res, next) =>
  handleAnalysisTrigger(MediaModality.AUDIO, req, res, next)
);

analyzeRouter.post(
  "/batch",
  requireAuth,
  requireRoles(RoleName.RESEARCHER, RoleName.INVESTIGATOR, RoleName.ADMIN),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { mediaIds } = z.object({ mediaIds: z.array(z.string()).min(1).max(25) }).parse(req.body);
      const items = await prisma.media.findMany({
        where: { id: { in: mediaIds }, isDeleted: false },
      });
      const queues = getQueues();
      const created: unknown[] = [];

      for (const m of items) {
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
      }

      res.status(202).json({ queuedCount: created.length, jobs: created });
    } catch (err) {
      next(err);
    }
  }
);

analyzeRouter.get("/history", requireAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const isPrivileged = hasAnyRole(req.user!.role, RoleName.ADMIN, RoleName.INVESTIGATOR, RoleName.RESEARCHER);
    const modality = req.query.modality ? String(req.query.modality).toUpperCase() : undefined;
    const status = req.query.status ? String(req.query.status).toUpperCase() : undefined;

    const where: Prisma.AnalysisWhereInput = {
      ...(isPrivileged ? {} : { userId: req.user!.id }),
      ...(modality && ["IMAGE", "VIDEO", "AUDIO"].includes(modality)
        ? { modality: modality as MediaModality }
        : {}),
      ...(status && ["PENDING", "QUEUED", "PROCESSING", "COMPLETED", "FAILED"].includes(status)
        ? { status: status as AnalysisStatus }
        : {}),
    };

    const analyses = await prisma.analysis.findMany({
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
          },
        },
        aiModel: {
          select: { name: true, version: true, architecture: true },
        },
      },
      orderBy: { createdAt: "desc" },
      take: 100,
    });

    res.json({
      analyses: analyses.map((a) => ({
        ...a,
        media: { ...a.media, fileSizeBytes: Number(a.media.fileSizeBytes) },
      })),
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
        media: true,
        aiModel: true,
        findings: { orderBy: { createdAt: "asc" } },
        reports: { orderBy: { createdAt: "desc" }, take: 5 },
      },
    });
    if (!analysis) {
      throw new AppError(404, "ANALYSIS_NOT_FOUND", "Analysis record not found");
    }
    const isPrivileged = hasAnyRole(req.user!.role, RoleName.ADMIN, RoleName.INVESTIGATOR, RoleName.RESEARCHER);
    if (!isPrivileged && analysis.userId !== req.user!.id) {
      throw new AppError(403, "FORBIDDEN", "Not authorized to view this analysis");
    }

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
