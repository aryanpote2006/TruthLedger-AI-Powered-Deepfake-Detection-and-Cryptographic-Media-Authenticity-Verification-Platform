import { Router, Request, Response, NextFunction } from "express";
import { MediaModality, RoleName } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../db/prisma";
import { hasAnyRole, requireAuth, requireRoles } from "../middleware/auth";
import { AppError } from "../middleware/errorHandler";
import { recordAuditLog } from "../services/auditService";
import { getTimeSeriesTrends } from "../services/analyticsService";
import { parsePagination } from "../utils/securityHelpers";

export const researchRouter = Router();

researchRouter.use(
  requireAuth,
  requireRoles(RoleName.RESEARCHER, RoleName.INVESTIGATOR, RoleName.ADMIN)
);

researchRouter.get("/overview", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const [totalAnalyses, completedAnalyses, uncertainAnalyses, byModality, byPrediction, datasets, models, trends] =
      await Promise.all([
        prisma.analysis.count(),
        prisma.analysis.count({ where: { status: "COMPLETED" } }),
        prisma.analysis.count({ where: { uncertaintyStatus: "UNCERTAIN" } }),
        prisma.analysis.groupBy({ by: ["modality"], _count: { _all: true }, _avg: { processingTimeMs: true, confidence: true } }),
        prisma.analysis.groupBy({ by: ["prediction"], _count: { _all: true } }),
        prisma.researchDataset.count(),
        prisma.aIModel.findMany({ orderBy: { modality: "asc" } }),
        getTimeSeriesTrends({ id: req.user!.id, role: req.user!.role }, { window: "30d" }),
      ]);

    const documentedBenchmarks = models
      .filter((m) => m.benchmarkJson != null)
      .map((m) => ({
        modelId: m.id,
        modelName: m.name,
        version: m.version,
        modality: m.modality,
        benchmark: m.benchmarkJson,
      }));

    res.json({
      anonymized: true,
      accuracyPolicy:
        "Aggregate platform metrics represent anonymized operational classification distributions. Ground-truth model accuracy comes strictly from documented benchmark evaluations.",
      summary: {
        totalAnalyses,
        completedAnalyses,
        uncertainAnalyses,
        uncertainRate: completedAnalyses > 0 ? Number((uncertainAnalyses / completedAnalyses).toFixed(4)) : 0,
        datasetsCount: datasets,
      },
      byModality: byModality.map((m) => ({
        modality: m.modality,
        count: m._count._all,
        avgProcessingTimeMs: m._avg.processingTimeMs ? Math.round(m._avg.processingTimeMs) : null,
        avgConfidence: m._avg.confidence ? Number(m._avg.confidence.toFixed(4)) : null,
      })),
      byPrediction: byPrediction.map((p) => ({
        prediction: p.prediction ?? "PENDING",
        count: p._count._all,
      })),
      trends: trends.series,
      documentedBenchmarks,
      models,
    });
  } catch (err) {
    next(err);
  }
});

researchRouter.get("/export", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const format = String(req.query.format || "json").toLowerCase();
    const [byModality, byPrediction, models] = await Promise.all([
      prisma.analysis.groupBy({ by: ["modality"], _count: { _all: true }, _avg: { processingTimeMs: true, confidence: true } }),
      prisma.analysis.groupBy({ by: ["prediction"], _count: { _all: true } }),
      prisma.aIModel.findMany({
        orderBy: { modality: "asc" },
        select: { name: true, version: true, modality: true, license: true, benchmarkJson: true },
      }),
    ]);

    await recordAuditLog({
      actorUserId: req.user!.id,
      action: "RESEARCH_ANONYMIZED_EXPORT",
      resourceType: "ResearchDataset",
      correlationId: req.correlationId,
      ipAddress: req.ip,
      details: { format },
    });

    if (format === "csv") {
      const lines = [
        "section,key,count,avg_confidence,avg_latency_ms",
        ...byModality.map(
          (m) =>
            `modality,${m.modality},${m._count._all},${m._avg.confidence ?? ""},${m._avg.processingTimeMs ?? ""}`
        ),
        ...byPrediction.map((p) => `prediction,${p.prediction ?? "PENDING"},${p._count._all},,`),
      ];
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", 'attachment; filename="truthledger-anonymized-research-summary.csv"');
      res.send(lines.join("\n"));
      return;
    }

    res.setHeader("Content-Disposition", 'attachment; filename="truthledger-anonymized-research-summary.json"');
    res.json({
      exportedAt: new Date().toISOString(),
      anonymized: true,
      note: "Excludes all private user PII, filenames, SHA-256 digests, and GPS coordinates.",
      byModality,
      byPrediction,
      models,
    });
  } catch (err) {
    next(err);
  }
});

researchRouter.get("/datasets", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { page, limit, skip } = parsePagination(req.query, { defaultLimit: 50, maxLimit: 100 });
    const isAdmin = req.user!.role === RoleName.ADMIN;
    const [datasets, total] = await Promise.all([
      prisma.researchDataset.findMany({
        include: { user: { select: { id: true, fullName: true, ...(isAdmin ? { email: true } : {}) } } },
        orderBy: { createdAt: "desc" },
        skip,
        take: limit,
      }),
      prisma.researchDataset.count(),
    ]);
    res.json({
      datasets,
      pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
    });
  } catch (err) {
    next(err);
  }
});

researchRouter.post("/datasets", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const body = z
      .object({
        name: z.string().min(2).max(160),
        description: z.string().max(1000).optional(),
        modality: z.nativeEnum(MediaModality),
        itemCount: z.number().int().min(0).default(0),
      })
      .parse(req.body);

    const dataset = await prisma.researchDataset.create({
      data: {
        userId: req.user!.id,
        name: body.name.trim(),
        description: body.description?.trim() || null,
        modality: body.modality,
        itemCount: body.itemCount,
      },
    });
    res.status(201).json({ dataset });
  } catch (err) {
    next(err);
  }
});

researchRouter.delete("/datasets/:id", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const datasetId = String(req.params.id);
    const existing = await prisma.researchDataset.findUnique({ where: { id: datasetId } });
    if (!existing) {
      throw new AppError(404, "DATASET_NOT_FOUND", "Research dataset not found");
    }
    if (!hasAnyRole(req.user!.role, RoleName.ADMIN) && existing.userId !== req.user!.id) {
      throw new AppError(403, "FORBIDDEN", "Not authorized to delete another researcher's dataset");
    }
    await prisma.researchDataset.delete({ where: { id: datasetId } });
    await recordAuditLog({
      actorUserId: req.user!.id,
      action: "RESEARCH_DATASET_DELETED",
      resourceType: "ResearchDataset",
      resourceId: datasetId,
      correlationId: req.correlationId,
      ipAddress: req.ip,
    });
    res.json({ message: "Dataset removed" });
  } catch (err) {
    next(err);
  }
});

researchRouter.get("/models", async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const models = await prisma.aIModel.findMany({ orderBy: { modality: "asc" } });
    res.json({ models });
  } catch (err) {
    next(err);
  }
});
