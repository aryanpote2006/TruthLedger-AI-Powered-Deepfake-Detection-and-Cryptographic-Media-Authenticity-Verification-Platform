import { Router, Request, Response, NextFunction } from "express";
import { z } from "zod";
import { prisma } from "../db/prisma";
import { requireAuth } from "../middleware/auth";
import { checkAiServiceHealth } from "../services/aiClient";
import { sendMail } from "../services/emailService";
import { getRedisAndQueueStatus } from "../services/queueService";

export const miscRouter = Router();

miscRouter.get("/health", async (_req: Request, res: Response) => {
  const dbOk = await prisma.$queryRaw`SELECT 1 as ok`.then(() => true).catch(() => false);
  const [ai, redis] = await Promise.all([
    checkAiServiceHealth(),
    getRedisAndQueueStatus(),
  ]);
  const healthy = dbOk;
  res.status(healthy ? 200 : 503).json({
    status: healthy ? "ok" : "degraded",
    service: "truthledger-api",
    timestamp: new Date().toISOString(),
    components: {
      database: dbOk ? "connected" : "disconnected",
      aiService: ai.reachable ? "connected" : "disconnected",
      redis: redis.redisConnected ? "connected" : "disconnected",
    },
  });
});

miscRouter.get("/dashboard/overview", requireAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.user!.id;
    const [mediaCount, analysesCount, verificationsCount, reportsCount, blockchainCount, recentAnalyses, byModality, byPrediction] =
      await Promise.all([
        prisma.media.count({ where: { userId, isDeleted: false } }),
        prisma.analysis.count({ where: { userId } }),
        prisma.verification.count({ where: { userId } }),
        prisma.report.count({ where: { userId } }),
        prisma.blockchainRecord.count({ where: { userId, status: "CONFIRMED" } }),
        prisma.analysis.findMany({
          where: { userId },
          take: 8,
          orderBy: { createdAt: "desc" },
          include: { media: { select: { originalFilename: true, modality: true, sha256Hash: true } } },
        }),
        prisma.analysis.groupBy({ by: ["modality"], where: { userId }, _count: { _all: true } }),
        prisma.analysis.groupBy({ by: ["prediction"], where: { userId }, _count: { _all: true } }),
      ]);

    res.json({
      stats: {
        mediaCount,
        analysesCount,
        verificationsCount,
        reportsCount,
        blockchainCount,
      },
      byModality: byModality.map((m) => ({ modality: m.modality, count: m._count._all })),
      byPrediction: byPrediction.map((p) => ({ prediction: p.prediction ?? "PENDING", count: p._count._all })),
      recentAnalyses,
    });
  } catch (err) {
    next(err);
  }
});

miscRouter.get("/notifications", requireAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const notifications = await prisma.notification.findMany({
      where: { userId: req.user!.id },
      orderBy: { createdAt: "desc" },
      take: 30,
    });
    res.json({ notifications });
  } catch (err) {
    next(err);
  }
});

miscRouter.patch("/notifications/:id/read", requireAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    await prisma.notification.updateMany({
      where: { id: String(req.params.id), userId: req.user!.id },
      data: { isRead: true },
    });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

miscRouter.post("/contact", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const body = z
      .object({
        name: z.string().min(2).max(120),
        email: z.string().email(),
        subject: z.string().min(3).max(200),
        message: z.string().min(10).max(3000),
      })
      .parse(req.body);

    const mailRes = await sendMail({
      to: "security@truthledger.local",
      subject: `[Contact Form] ${body.subject}`,
      text: `From: ${body.name} <${body.email}>\n\n${body.message}`,
    });

    res.status(201).json({
      submitted: true,
      emailDelivered: mailRes.delivered,
      message: "Inquiry received and routed to TruthLedger support.",
    });
  } catch (err) {
    next(err);
  }
});
