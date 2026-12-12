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
import { getBlockchainHealth } from "../services/blockchainService";
import { checkSmtpHealth } from "../services/emailService";
import { getRedisAndQueueStatus } from "../services/queueService";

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
      totalReports,
      totalCases,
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
      prisma.report.count(),
      prisma.investigationCase.count(),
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

    res.json({
      stats: {
        users: { total: totalUsers, suspended: suspendedUsers },
        media: { total: totalMedia },
        analyses: {
          total: totalAnalyses,
          byStatus: analysesByStatus.map((x) => ({ status: x.status, count: x._count._all })),
          byModality: analysesByModality.map((x) => ({ modality: x.modality, count: x._count._all })),
          byPrediction: analysesByPrediction.map((x) => ({
            prediction: x.prediction ?? "PENDING",
            count: x._count._all,
          })),
        },
        verifications: { total: totalVerifications },
        blockchain: { total: totalBlockchainRecords, confirmed: confirmedBlockchainRecords },
        reports: { total: totalReports },
        cases: { total: totalCases },
      },
      recentAnalyses,
      recentAuditLogs,
    });
  } catch (err) {
    next(err);
  }
});

adminRouter.get("/users", async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const users = await prisma.user.findMany({
      orderBy: { createdAt: "desc" },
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
    });
    res.json({ users });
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

    const updated = await prisma.user.update({
      where: { id: targetUser.id },
      data: { roleId: roleRecord.id },
      select: { id: true, email: true, fullName: true, role: { select: { name: true } } },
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
      },
      select: { id: true, email: true, isSuspended: true, suspensionReason: true },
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
    const actionFilter = req.query.action ? String(req.query.action) : undefined;
    const logs = await prisma.auditLog.findMany({
      where: actionFilter ? { action: { contains: actionFilter, mode: "insensitive" } } : {},
      include: { actor: { select: { email: true, fullName: true } } },
      orderBy: { createdAt: "desc" },
      take: 200,
    });
    res.json({ auditLogs: logs });
  } catch (err) {
    next(err);
  }
});

adminRouter.get("/system-health", async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const dbCheck = await prisma.$queryRaw`SELECT 1 as ok`
      .then(() => ({ connected: true }))
      .catch((err: unknown) => ({
        connected: false,
        error: err instanceof Error ? err.message : String(err),
      }));

    const [redisQueues, aiService, blockchain, smtp] = await Promise.all([
      getRedisAndQueueStatus(),
      checkAiServiceHealth(),
      getBlockchainHealth(),
      checkSmtpHealth(),
    ]);

    res.json({
      timestamp: new Date().toISOString(),
      database: dbCheck,
      redisQueues,
      aiService,
      blockchain,
      smtp,
    });
  } catch (err) {
    next(err);
  }
});

adminRouter.get("/models", async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const [dbModels, aiHealth] = await Promise.all([
      prisma.aIModel.findMany({ orderBy: { modality: "asc" } }),
      checkAiServiceHealth(),
    ]);
    res.json({ dbModels, liveAiService: aiHealth });
  } catch (err) {
    next(err);
  }
});

adminRouter.post("/models/unload", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const resp = await axios.post(
      `${env.aiServiceUrl}/internal/models/unload`,
      {},
      { headers: { "X-Internal-API-Key": env.internalAiApiKey }, timeout: 5000 }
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
        rpcUrl: env.blockchainRpcUrl,
      },
      integrations: {
        n8nEnabled: env.n8nEnabled,
        n8nBaseUrl: env.n8nBaseUrl,
        openclawEnabled: env.openclawEnabled,
      },
    },
  });
});
