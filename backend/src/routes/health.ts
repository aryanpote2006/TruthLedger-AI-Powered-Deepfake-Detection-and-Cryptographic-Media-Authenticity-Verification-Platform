import { Router, Request, Response, NextFunction } from "express";
import { z } from "zod";
import { getDatabaseHealth, prisma } from "../db/prisma";
import { requireAuth } from "../middleware/auth";
import { contactRateLimiter } from "../middleware/rateLimit";
import { pingAiServiceHealth } from "../services/aiClient";
import { getScopedAnalyticsOverview, getTimeSeriesTrends } from "../services/analyticsService";
import { sendMail } from "../services/emailService";
import { getRedisAndQueueStatus } from "../services/queueService";
import { parsePagination, stripHeaderCrlf } from "../utils/securityHelpers";

export const miscRouter = Router();

miscRouter.get("/health", async (_req: Request, res: Response) => {
  const [dbHealth, ai, redis] = await Promise.all([
    getDatabaseHealth(),
    pingAiServiceHealth(),
    getRedisAndQueueStatus(),
  ]);
  const dbOk = dbHealth.connected;
  const healthy = dbOk && redis.redisConnected;
  res.status(healthy ? 200 : 503).json({
    status: healthy ? "ok" : "degraded",
    service: "truthledger-api",
    timestamp: new Date().toISOString(),
    uptimeSeconds: Math.round(process.uptime()),
    components: {
      database: dbOk ? "connected" : "disconnected",
      aiService: ai.reachable ? "connected" : "disconnected",
      redis: redis.redisConnected ? "connected" : "disconnected",
    },
    diagnostics: {
      dbLatencyMs: dbHealth.latencyMs,
      redisState: redis.connectionStatus,
      redisPingLatencyMs: redis.pingLatencyMs,
      queuesReady: Object.keys(redis.queues).length,
      ...(redis.error ? { redisError: "REDIS_UNAVAILABLE" } : {}),
    },
  });
});

miscRouter.get("/dashboard/overview", requireAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.user!.id;
    const [
      mediaCount,
      analysesCount,
      completedCount,
      processingCount,
      pendingCount,
      failedCount,
      verificationsCount,
      reportsCount,
      blockchainCount,
      unreadNotificationsCount,
      recentAnalyses,
      recentUploads,
      recentForensics,
      recentBlockchain,
      recentReports,
      byModality,
      byPrediction,
      trends,
    ] = await Promise.all([
      prisma.media.count({ where: { userId, isDeleted: false } }),
      prisma.analysis.count({ where: { userId } }),
      prisma.analysis.count({ where: { userId, status: "COMPLETED" } }),
      prisma.analysis.count({ where: { userId, status: "PROCESSING" } }),
      prisma.analysis.count({ where: { userId, status: { in: ["PENDING", "QUEUED"] } } }),
      prisma.analysis.count({ where: { userId, status: "FAILED" } }),
      prisma.verification.count({ where: { userId } }),
      prisma.report.count({ where: { userId } }),
      prisma.blockchainRecord.count({ where: { userId, status: "CONFIRMED" } }),
      prisma.notification.count({ where: { userId, isRead: false } }),
      prisma.analysis.findMany({
        where: { userId },
        take: 8,
        orderBy: { createdAt: "desc" },
        include: { media: { select: { originalFilename: true, modality: true, sha256Hash: true } } },
      }),
      prisma.media.findMany({
        where: { userId, isDeleted: false },
        take: 5,
        orderBy: { createdAt: "desc" },
        select: { id: true, originalFilename: true, modality: true, sha256Hash: true, createdAt: true },
      }),
      prisma.forensicRecord.findMany({
        where: { userId },
        take: 5,
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          modality: true,
          status: true,
          summaryClassification: true,
          createdAt: true,
          media: { select: { originalFilename: true } },
        },
      }),
      prisma.blockchainRecord.findMany({
        where: { userId },
        take: 5,
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          sha256Hash: true,
          status: true,
          network: true,
          transactionHash: true,
          createdAt: true,
        },
      }),
      prisma.report.findMany({
        where: { userId },
        take: 5,
        orderBy: { createdAt: "desc" },
        select: { id: true, reportCode: true, title: true, status: true, version: true, createdAt: true },
      }),
      prisma.analysis.groupBy({ by: ["modality"], where: { userId }, _count: { _all: true } }),
      prisma.analysis.groupBy({ by: ["prediction"], where: { userId }, _count: { _all: true } }),
      getTimeSeriesTrends({ id: userId, role: req.user!.role, scopeToSelf: true }, { window: "30d" }),
    ]);

    res.json({
      stats: {
        mediaCount,
        analysesCount,
        completedCount,
        processingCount,
        pendingCount,
        failedCount,
        verificationsCount,
        reportsCount,
        blockchainCount,
        unreadNotificationsCount,
      },
      byModality: byModality.map((m) => ({ modality: m.modality, count: m._count._all })),
      byPrediction: byPrediction.map((p) => ({ prediction: p.prediction ?? "PENDING", count: p._count._all })),
      trends: trends.series,
      recentAnalyses,
      recentUploads,
      recentForensics,
      recentBlockchain,
      recentReports,
    });
  } catch (err) {
    next(err);
  }
});

miscRouter.get("/dashboard/activity", requireAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.user!.id;
    const { limit } = parsePagination(req.query, { defaultLimit: 20, maxLimit: 50 });
    const [uploads, analyses, forensics, chainRecords, reports] = await Promise.all([
      prisma.media.findMany({
        where: { userId, isDeleted: false },
        take: limit,
        orderBy: { createdAt: "desc" },
        select: { id: true, originalFilename: true, modality: true, sha256Hash: true, createdAt: true },
      }),
      prisma.analysis.findMany({
        where: { userId },
        take: limit,
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          modality: true,
          status: true,
          prediction: true,
          confidence: true,
          createdAt: true,
          media: { select: { originalFilename: true } },
        },
      }),
      prisma.forensicRecord.findMany({
        where: { userId },
        take: limit,
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          modality: true,
          status: true,
          summaryClassification: true,
          createdAt: true,
          media: { select: { originalFilename: true } },
        },
      }),
      prisma.blockchainRecord.findMany({
        where: { userId },
        take: limit,
        orderBy: { createdAt: "desc" },
        select: { id: true, sha256Hash: true, status: true, network: true, transactionHash: true, createdAt: true },
      }),
      prisma.report.findMany({
        where: { userId },
        take: limit,
        orderBy: { createdAt: "desc" },
        select: { id: true, reportCode: true, title: true, version: true, createdAt: true },
      }),
    ]);

    const feed = [
      ...uploads.map((u) => ({
        id: `up-${u.id}`,
        category: "UPLOAD",
        title: `Uploaded ${u.originalFilename}`,
        detail: `${u.modality} • SHA-256 ${u.sha256Hash.slice(0, 14)}...`,
        timestamp: u.createdAt.toISOString(),
      })),
      ...analyses.map((a) => ({
        id: `an-${a.id}`,
        category: "ANALYSIS",
        title: `AI ${a.modality}: ${a.prediction || a.status}`,
        detail: `${a.media.originalFilename} • Confidence: ${a.confidence != null ? `${(a.confidence * 100).toFixed(1)}%` : "N/A"}`,
        timestamp: a.createdAt.toISOString(),
      })),
      ...forensics.map((f) => ({
        id: `fr-${f.id}`,
        category: "FORENSICS",
        title: `Forensics ${f.status}: ${f.media.originalFilename}`,
        detail: f.summaryClassification || f.modality,
        timestamp: f.createdAt.toISOString(),
      })),
      ...chainRecords.map((b) => ({
        id: `bc-${b.id}`,
        category: "BLOCKCHAIN",
        title: `Blockchain ${b.status} (${b.network})`,
        detail: b.transactionHash ? `Tx ${b.transactionHash.slice(0, 18)}...` : b.sha256Hash.slice(0, 16),
        timestamp: b.createdAt.toISOString(),
      })),
      ...reports.map((r) => ({
        id: `rp-${r.id}`,
        category: "REPORT",
        title: `Report ${r.reportCode} (v${r.version})`,
        detail: r.title,
        timestamp: r.createdAt.toISOString(),
      })),
    ]
      .sort((a, b) => (a.timestamp < b.timestamp ? 1 : -1))
      .slice(0, limit);

    res.json({ activity: feed });
  } catch (err) {
    next(err);
  }
});

miscRouter.get("/dashboard/analytics", requireAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const filters = {
      window: req.query.window ? String(req.query.window) : "30d",
      from: req.query.from ? String(req.query.from) : undefined,
      to: req.query.to ? String(req.query.to) : undefined,
      modality: req.query.modality ? String(req.query.modality) : undefined,
      status: req.query.status ? String(req.query.status) : undefined,
      prediction: req.query.prediction ? String(req.query.prediction) : undefined,
    };
    const [overview, trends] = await Promise.all([
      getScopedAnalyticsOverview({ id: req.user!.id, role: req.user!.role, scopeToSelf: true }, filters),
      getTimeSeriesTrends({ id: req.user!.id, role: req.user!.role, scopeToSelf: true }, filters),
    ]);
    res.json({ overview, trends: trends.series });
  } catch (err) {
    next(err);
  }
});

miscRouter.post("/contact", contactRateLimiter, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const body = z
      .object({
        name: z.string().min(2).max(120),
        email: z.string().email(),
        subject: z.string().min(3).max(200),
        message: z.string().min(10).max(3000),
      })
      .parse(req.body);

    const safeSubject = stripHeaderCrlf(body.subject).slice(0, 180);
    const mailRes = await sendMail({
      to: "security@truthledger.local",
      subject: `[Contact Form] ${safeSubject}`,
      text: `From: ${stripHeaderCrlf(body.name)} <${stripHeaderCrlf(body.email)}>\n\n${body.message}`,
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
