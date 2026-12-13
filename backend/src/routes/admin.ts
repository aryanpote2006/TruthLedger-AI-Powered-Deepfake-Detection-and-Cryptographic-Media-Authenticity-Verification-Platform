import { Router, Request, Response, NextFunction } from "express";
import { RoleName } from "@prisma/client";
import axios from "axios";
import { z } from "zod";
import { env } from "../config/env";
import { prisma } from "../db/prisma";
import { requireAuth, requireRoles } from "../middleware/auth";
import { AppError } from "../middleware/errorHandler";
import { checkAiServiceHealth } from "../services/aiClient";
import { recordAuditLog } from "../services/auditService";
import { getLastReconciliationSummary } from "../services/blockchainReconciliation";
import { getBlockchainHealth } from "../services/blockchainService";
import { checkSmtpHealth } from "../services/emailService";
import { testN8nConnection } from "../services/n8nService";
import { dispatchNotification } from "../services/notificationService";
import { getRedisAndQueueStatus } from "../services/queueService";
import { maskRpcUrl, parsePagination } from "../utils/securityHelpers";

export const adminRouter = Router();

adminRouter.use(requireAuth, requireRoles(RoleName.ADMIN));

adminRouter.get("/dashboard", async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const [
      totalUsers,
      suspendedUsers,
      totalMedia,
      totalAnalyses,
      analysesByStatus,
      analysesByModality,
      analysesByPrediction,
      totalVerifications,
      totalBlockchainRecords,
      confirmedBlockchainRecords,
      pendingBlockchainRecords,
      failedBlockchainRecords,
      lastVerifiedBlockchain,
      recentBlockchainErrors,
      totalReports,
      totalCases,
      notificationsTotal,
      notificationsSent,
      notificationsFailed,
      recentAnalyses,
      recentAuditLogs,
    ] = await Promise.all([
      prisma.user.count(),
      prisma.user.count({ where: { isSuspended: true } }),
      prisma.media.count({ where: { isDeleted: false } }),
      prisma.analysis.count(),
      prisma.analysis.groupBy({ by: ["status"], _count: { _all: true } }),
      prisma.analysis.groupBy({ by: ["modality"], _count: { _all: true } }),
      prisma.analysis.groupBy({ by: ["prediction"], _count: { _all: true } }),
      prisma.verification.count(),
      prisma.blockchainRecord.count(),
      prisma.blockchainRecord.count({ where: { status: "CONFIRMED" } }),
      prisma.blockchainRecord.count({
        where: { status: { in: ["PENDING", "SUBMITTED", "CONFIRMING", "UNKNOWN"] } },
      }),
      prisma.blockchainRecord.count({
        where: { status: { in: ["FAILED", "REVERTED", "MISMATCH", "REORGED"] } },
      }),
      prisma.blockchainRecord.findFirst({
        where: { lastVerifiedAt: { not: null } },
        orderBy: { lastVerifiedAt: "desc" },
        select: { id: true, sha256Hash: true, lastVerifiedAt: true, verificationStatus: true },
      }),
      prisma.blockchainRecord.findMany({
        where: { errorMessage: { not: null } },
        orderBy: { updatedAt: "desc" },
        take: 10,
        select: {
          id: true,
          sha256Hash: true,
          status: true,
          failureCode: true,
          errorMessage: true,
          updatedAt: true,
        },
      }),
      prisma.report.count(),
      prisma.investigationCase.count(),
      prisma.notification.count(),
      prisma.notification.count({ where: { emailStatus: "SENT" } }),
      prisma.notification.count({ where: { emailStatus: "FAILED" } }),
      prisma.analysis.findMany({
        take: 10,
        orderBy: { createdAt: "desc" },
        include: {
          media: { select: { originalFilename: true, modality: true } },
          user: { select: { email: true, fullName: true } },
        },
      }),
      prisma.auditLog.findMany({
        take: 15,
        orderBy: { createdAt: "desc" },
        include: { actor: { select: { email: true, fullName: true } } },
      }),
    ]);

    const statusCounts = new Map(analysesByStatus.map((s) => [s.status, s._count._all]));

    res.json({
      stats: {
        users: { total: totalUsers, active: totalUsers - suspendedUsers, suspended: suspendedUsers },
        media: { total: totalMedia },
        analyses: {
          total: totalAnalyses,
          completed: statusCounts.get("COMPLETED") ?? 0,
          pending: (statusCounts.get("PENDING") ?? 0) + (statusCounts.get("QUEUED") ?? 0) + (statusCounts.get("PROCESSING") ?? 0),
          failed: statusCounts.get("FAILED") ?? 0,
          byStatus: analysesByStatus.map((x) => ({ status: x.status, count: x._count._all })),
          byModality: analysesByModality.map((x) => ({ modality: x.modality, count: x._count._all })),
          byPrediction: analysesByPrediction.map((x) => ({
            prediction: x.prediction ?? "PENDING",
            count: x._count._all,
          })),
        },
        verifications: { total: totalVerifications },
        blockchain: {
          total: totalBlockchainRecords,
          confirmed: confirmedBlockchainRecords,
          pending: pendingBlockchainRecords,
          failed: failedBlockchainRecords,
          lastVerified: lastVerifiedBlockchain,
          lastReconciliation: getLastReconciliationSummary(),
          recentErrors: recentBlockchainErrors,
        },
        reports: { total: totalReports },
        cases: { total: totalCases },
        notifications: {
          total: notificationsTotal,
          sent: notificationsSent,
          failed: notificationsFailed,
        },
      },
      recentAnalyses,
      recentAuditLogs,
    });
  } catch (err) {
    next(err);
  }
});

adminRouter.get("/users", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { page, limit, skip } = parsePagination(req.query, { defaultLimit: 50, maxLimit: 100 });
    const [users, total] = await Promise.all([
      prisma.user.findMany({
        orderBy: { createdAt: "desc" },
        skip,
        take: limit,
        select: {
          id: true,
          email: true,
          fullName: true,
          emailVerified: true,
          isSuspended: true,
          suspensionReason: true,
          isServiceAccount: true,
          twoFactorEnabled: true,
          lastLoginAt: true,
          createdAt: true,
          role: { select: { id: true, name: true } },
          _count: { select: { media: true, analyses: true, reports: true } },
        },
      }),
      prisma.user.count(),
    ]);
    res.json({
      users,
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

adminRouter.patch("/users/:id/role", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { role } = z.object({ role: z.nativeEnum(RoleName) }).parse(req.body);
    const targetUser = await prisma.user.findUnique({ where: { id: String(req.params.id) } });
    if (!targetUser) {
      throw new AppError(404, "USER_NOT_FOUND", "User not found");
    }
    const roleRecord = await prisma.role.findUnique({ where: { name: role } });
    if (!roleRecord) {
      throw new AppError(404, "ROLE_NOT_FOUND", "Role not found");
    }

    const updated = await prisma.$transaction(async (tx) => {
      const nextUser = await tx.user.update({
        where: { id: targetUser.id },
        data: { roleId: roleRecord.id, tokenValidAfter: new Date() },
        select: { id: true, email: true, fullName: true, role: { select: { name: true } } },
      });
      await tx.refreshToken.updateMany({
        where: { userId: targetUser.id, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      return nextUser;
    });

    await recordAuditLog({
      actorUserId: req.user!.id,
      action: "ADMIN_USER_ROLE_CHANGED",
      resourceType: "User",
      resourceId: targetUser.id,
      correlationId: req.correlationId,
      ipAddress: req.ip,
      details: { newRole: role },
    });

    res.json({ user: updated });
  } catch (err) {
    next(err);
  }
});

adminRouter.patch("/users/:id/suspend", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const body = z
      .object({
        suspended: z.boolean(),
        reason: z.string().max(300).optional(),
      })
      .parse(req.body);

    if (String(req.params.id) === req.user!.id && body.suspended) {
      throw new AppError(400, "CANNOT_SUSPEND_SELF", "Administrators cannot suspend their own active account");
    }

    const updated = await prisma.user.update({
      where: { id: String(req.params.id) },
      data: {
        isSuspended: body.suspended,
        suspensionReason: body.suspended ? body.reason || "Suspended by administrator" : null,
        ...(body.suspended ? { tokenValidAfter: new Date() } : {}),
      },
      select: { id: true, email: true, fullName: true, isSuspended: true, suspensionReason: true },
    });

    if (body.suspended) {
      await prisma.refreshToken.updateMany({
        where: { userId: String(req.params.id), revokedAt: null },
        data: { revokedAt: new Date() },
      });
    }

    await recordAuditLog({
      actorUserId: req.user!.id,
      action: body.suspended ? "ADMIN_USER_SUSPENDED" : "ADMIN_USER_UNSUSPENDED",
      resourceType: "User",
      resourceId: String(req.params.id),
      correlationId: req.correlationId,
      ipAddress: req.ip,
      details: { reason: body.reason },
    });

    await dispatchNotification({
      userId: updated.id,
      userEmail: updated.email,
      type: body.suspended ? "ACCOUNT_SUSPENDED" : "ACCOUNT_RESTORED",
      category: "SECURITY",
      preferenceKey: "securityAlerts",
      mandatorySecurity: true,
      title: body.suspended ? "Security Notice: Account Suspended" : "Account Status Restored",
      message: body.suspended
        ? `Your account was suspended (${updated.suspensionReason}).`
        : "Your TruthLedger account suspension has been lifted.",
      emailTemplate: {
        kind: "security_alert",
        fullName: updated.fullName,
        eventSummary: body.suspended
          ? `Account Suspended: ${updated.suspensionReason}`
          : "Account Suspension Lifted",
        actionTimeIso: new Date().toISOString(),
      },
    }).catch(() => undefined);

    res.json({ user: updated });
  } catch (err) {
    next(err);
  }
});

adminRouter.get("/roles", async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const roles = await prisma.role.findMany({
      include: {
        permissions: { include: { permission: true } },
        _count: { select: { users: true } },
      },
      orderBy: { name: "asc" },
    });
    res.json({ roles });
  } catch (err) {
    next(err);
  }
});

adminRouter.get("/audit-logs", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { page, limit, skip } = parsePagination(req.query, { defaultLimit: 50, maxLimit: 200 });
    const actionFilter = req.query.action ? String(req.query.action).trim() : undefined;
    const statusFilter = req.query.status ? String(req.query.status).trim().toUpperCase() : undefined;
    const q = req.query.q ? String(req.query.q).trim().slice(0, 120) : undefined;

    const where = {
      ...(actionFilter ? { action: { contains: actionFilter, mode: "insensitive" as const } } : {}),
      ...(statusFilter ? { status: statusFilter } : {}),
      ...(q
        ? {
            OR: [
              { action: { contains: q, mode: "insensitive" as const } },
              { resourceType: { contains: q, mode: "insensitive" as const } },
              { resourceId: { contains: q, mode: "insensitive" as const } },
            ],
          }
        : {}),
    };

    const [logs, total] = await Promise.all([
      prisma.auditLog.findMany({
        where,
        include: { actor: { select: { email: true, fullName: true } } },
        orderBy: { createdAt: "desc" },
        skip,
        take: limit,
      }),
      prisma.auditLog.count({ where }),
    ]);

    res.json({
      auditLogs: logs,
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

adminRouter.get("/system-health", async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const dbStart = Date.now();
    const dbCheck = await prisma.$queryRaw`SELECT 1 as ok`
      .then(() => ({ connected: true, latencyMs: Date.now() - dbStart }))
      .catch((err: unknown) => ({
        connected: false,
        latencyMs: Date.now() - dbStart,
        error: err instanceof Error ? err.message : String(err),
      }));

    const ragStart = Date.now();
    const ragCheck = axios
      .get(`${env.ragServiceUrl}/health`, { timeout: 3000, proxy: false })
      .then((r) => ({ connected: r.data?.status === "ok", latencyMs: Date.now() - ragStart }))
      .catch((err: unknown) => ({
        connected: false,
        latencyMs: Date.now() - ragStart,
        error: err instanceof Error ? err.message : String(err),
      }));

    const [redisQueues, aiService, blockchain, smtp, rag, n8n] = await Promise.all([
      getRedisAndQueueStatus(),
      checkAiServiceHealth(),
      getBlockchainHealth(),
      checkSmtpHealth(),
      ragCheck,
      testN8nConnection(),
    ]);

    res.json({
      timestamp: new Date().toISOString(),
      expressApi: {
        connected: true,
        uptimeSeconds: Math.round(process.uptime()),
        memoryRssMb: Math.round(process.memoryUsage().rss / (1024 * 1024)),
      },
      database: dbCheck,
      redisQueues,
      aiService,
      blockchain,
      smtp,
      rag,
      n8n: { connected: n8n.connected, status: n8n.status, error: n8n.error ?? null },
    });
  } catch (err) {
    next(err);
  }
});

adminRouter.get("/models", async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const [dbModels, aiHealth, aiModelsResp] = await Promise.all([
      prisma.aIModel.findMany({ orderBy: { modality: "asc" } }),
      checkAiServiceHealth(),
      axios
        .get(`${env.aiServiceUrl}/internal/models`, {
          headers: { "X-Internal-API-Key": env.internalAiApiKey },
          timeout: 3000,
          proxy: false,
        })
        .then((r) => r.data)
        .catch(() => null),
    ]);
    res.json({ dbModels, liveAiService: aiHealth, liveModelsTelemetry: aiModelsResp });
  } catch (err) {
    next(err);
  }
});

adminRouter.post("/models/unload", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const resp = await axios.post(
      `${env.aiServiceUrl}/internal/models/unload`,
      {},
      { headers: { "X-Internal-API-Key": env.internalAiApiKey }, timeout: 5000, proxy: false }
    );
    await recordAuditLog({
      actorUserId: req.user!.id,
      action: "ADMIN_AI_MODEL_UNLOADED",
      resourceType: "AIModel",
      correlationId: req.correlationId,
      ipAddress: req.ip,
    });
    res.json(resp.data);
  } catch (err) {
    next(err);
  }
});

adminRouter.get("/config", async (_req: Request, res: Response) => {
  res.json({
    config: {
      nodeEnv: env.nodeEnv,
      ports: {
        backend: env.port,
        aiService: 8000,
        ragService: 8100,
        redis: env.redisPort,
        smtp: env.smtpPort,
      },
      storage: {
        mediaStorageDir: env.mediaStorageDir,
        reportsStorageDir: env.reportsStorageDir,
        logsDir: env.logsDir,
      },
      blockchain: {
        enabled: env.blockchainEnabled,
        network: env.blockchainNetwork,
        chainId: env.blockchainChainId,
        rpcUrl: maskRpcUrl(env.blockchainRpcUrl),
      },
      integrations: {
        n8nEnabled: env.n8nEnabled,
        n8nBaseUrl: env.n8nBaseUrl,
        openclawEnabled: env.openclawEnabled,
      },
    },
  });
});
