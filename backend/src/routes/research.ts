import { Router, Request, Response, NextFunction } from "express";
import { MediaModality, RoleName } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../db/prisma";
import { requireAuth, requireRoles } from "../middleware/auth";

export const researchRouter = Router();

researchRouter.use(
  requireAuth,
  requireRoles(RoleName.RESEARCHER, RoleName.INVESTIGATOR, RoleName.ADMIN)
);

researchRouter.get("/overview", async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const [totalAnalyses, completedAnalyses, uncertainAnalyses, byModality, byPrediction, datasets, models] =
      await Promise.all([
        prisma.analysis.count(),
        prisma.analysis.count({ where: { status: "COMPLETED" } }),
        prisma.analysis.count({ where: { uncertaintyStatus: "UNCERTAIN" } }),
        prisma.analysis.groupBy({ by: ["modality"], _count: { _all: true }, _avg: { processingTimeMs: true, confidence: true } }),
        prisma.analysis.groupBy({ by: ["prediction"], _count: { _all: true } }),
        prisma.researchDataset.count(),
        prisma.aIModel.findMany({ orderBy: { modality: "asc" } }),
      ]);

    res.json({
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
      models,
    });
  } catch (err) {
    next(err);
  }
});

researchRouter.get("/datasets", async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const datasets = await prisma.researchDataset.findMany({
      include: { user: { select: { fullName: true, email: true } } },
      orderBy: { createdAt: "desc" },
    });
    res.json({ datasets });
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
    await prisma.researchDataset.delete({ where: { id: String(req.params.id) } });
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
