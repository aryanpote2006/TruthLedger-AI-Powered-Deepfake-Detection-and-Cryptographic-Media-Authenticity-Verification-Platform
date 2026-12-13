import crypto from "crypto";
import { Router, Request, Response, NextFunction } from "express";
import axios from "axios";
import { IntegrationStatus, Prisma, RoleName } from "@prisma/client";
import { z } from "zod";
import { env } from "../config/env";
import { prisma } from "../db/prisma";
import { requireAuth, requireRoles } from "../middleware/auth";
import { AppError } from "../middleware/errorHandler";
import { ragRateLimiter } from "../middleware/rateLimit";
import { recordAuditLog } from "../services/auditService";
import { sendMail } from "../services/emailService";
import {
  dispatchN8nWorkflow,
  ensureIntegrationRecord,
  signN8nPayload,
  testN8nConnection,
} from "../services/n8nService";
import {
  OPENCLAW_FORBIDDEN_ACTIONS,
  OPENCLAW_PERMITTED_TASKS,
  requestSensitiveApproval,
  testOpenClawConnection,
} from "../services/openclawService";
import { safeTimingEqual } from "../utils/crypto";

export const integrationsRouter = Router();

async function checkRagHealth() {
  const integration = await ensureIntegrationRecord("rag", "RAG Knowledge Assistant");
  try {
    const resp = await axios.get(`${env.ragServiceUrl}/health`, { timeout: 3000 });
    const status = resp.data?.status === "ok" ? IntegrationStatus.CONNECTED : IntegrationStatus.ERROR;
    await prisma.integration.update({
      where: { id: integration.id },
      data: {
        status,
        lastCheckedAt: new Date(),
        lastSuccessAt: new Date(),
        lastError: null,
        configSummaryJson: resp.data,
      },
    });
    return { connected: true, status, details: resp.data };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await prisma.integration.update({
      where: { id: integration.id },
      data: { status: IntegrationStatus.DISCONNECTED, lastCheckedAt: new Date(), lastError: msg },
    });
    return { connected: false, status: IntegrationStatus.DISCONNECTED, error: msg };
  }
}

async function checkMcpHealth() {
  const integration = await ensureIntegrationRecord("mcp", "TruthLedger MCP Server");
  const recentCount = await prisma.mCPExecution.count();
  const lastExec = await prisma.mCPExecution.findFirst({ orderBy: { createdAt: "desc" } });
  const mcpReady = Boolean(env.mcpApiToken && env.mcpApiToken.length >= 16);
  const status = mcpReady ? IntegrationStatus.CONNECTED : IntegrationStatus.DISCONNECTED;

  await prisma.integration.update({
    where: { id: integration.id },
    data: {
      status,
      lastCheckedAt: new Date(),
      ...(lastExec ? { lastSuccessAt: lastExec.createdAt } : {}),
    },
  });

  return {
    connected: mcpReady,
    status,
    totalExecutions: recentCount,
    lastExecutionAt: lastExec?.createdAt ?? null,
    tools: [
      "get_system_health",
      "get_analysis_status",
      "get_analysis_report",
      "verify_file_hash",
      "get_ai_model_information",
      "get_blockchain_record",
      "get_analysis_statistics",
    ],
  };
}

integrationsRouter.get(
  "/integrations/status",
  requireAuth,
  requireRoles(RoleName.ADMIN, RoleName.INVESTIGATOR, RoleName.RESEARCHER),
  async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const [n8n, mcp, rag, openclaw] = await Promise.all([
        testN8nConnection(),
        checkMcpHealth(),
        checkRagHealth(),
        testOpenClawConnection(),
      ]);

      res.json({
        tools: [
          { key: "n8n", name: "n8n", integration: "Workflow Automation", ...n8n },
          { key: "mcp", name: "MCP", integration: "API Tool Integration", ...mcp },
          { key: "rag", name: "RAG", integration: "Knowledge Assistant", ...rag },
          { key: "openclaw", name: "OpenClaw", integration: "Administrative Agent", ...openclaw },
        ],
      });
    } catch (err) {
      next(err);
    }
  }
);

// --- MODULE 10: n8n WORKFLOWS ---

integrationsRouter.get(
  "/integrations/n8n/history",
  requireAuth,
  requireRoles(RoleName.ADMIN),
  async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const executions = await prisma.workflowExecution.findMany({
        orderBy: { createdAt: "desc" },
        take: 100,
      });
      res.json({ executions });
    } catch (err) {
      next(err);
    }
  }
);

// Inbound authenticated webhook called by n8n workflows (e.g. alert escalation or daily summary delivery)
integrationsRouter.post(
  "/integrations/n8n/webhook",
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const rawSig = req.header("X-TruthLedger-Signature") || "";
      const rawToken = req.header("X-N8N-Webhook-Secret") || "";
      const bodyStr = JSON.stringify(req.body || {});
      const hasSecret = Boolean(env.n8nWebhookSecret && env.n8nWebhookSecret.length > 0);
      const expectedSig = hasSecret ? signN8nPayload(bodyStr) : "";

      const authValid =
        hasSecret &&
        ((Boolean(rawToken) && safeTimingEqual(rawToken, env.n8nWebhookSecret)) ||
          (Boolean(rawSig) && safeTimingEqual(rawSig, expectedSig)));

      if (!authValid) {
        throw new AppError(401, "INVALID_WEBHOOK_SIGNATURE", "Invalid n8n webhook authentication");
      }

      const payload = z
        .object({
          eventId: z.string().min(4),
          workflowName: z.string().min(2),
          action: z.enum(["log", "notify-admins", "daily-summary"]).default("log"),
          message: z.string().max(2000).optional(),
          metadata: z.record(z.unknown()).optional(),
        })
        .parse(req.body);

      const integration = await ensureIntegrationRecord("n8n", "n8n Workflow Automation");
      const existing = await prisma.workflowExecution.findUnique({
        where: { eventId: payload.eventId },
      });
      if (existing) {
        res.status(200).json({ deduplicated: true, execution: existing });
        return;
      }

      const execution = await prisma.workflowExecution.create({
        data: {
          integrationId: integration.id,
          workflowName: payload.workflowName,
          eventId: payload.eventId,
          status: "SUCCESS",
          payloadSummaryJson: (payload.metadata || {}) as Prisma.InputJsonValue,
        },
      });

      if (payload.action === "notify-admins" || payload.action === "daily-summary") {
        const admins = await prisma.user.findMany({
          where: { role: { name: { in: [RoleName.ADMIN, RoleName.INVESTIGATOR] } }, isSuspended: false },
          select: { id: true, email: true },
        });
        for (const admin of admins) {
          await prisma.notification.create({
            data: {
              userId: admin.id,
              type: payload.action.toUpperCase(),
              channel: "N8N",
              title: `n8n ${payload.workflowName}`,
              message: payload.message || "Automated workflow alert triggered",
              metadataJson: (payload.metadata || {}) as Prisma.InputJsonValue,
              sentAt: new Date(),
            },
          });
          await sendMail({
            to: admin.email,
            subject: `[TruthLedger n8n] ${payload.workflowName}`,
            text: payload.message || JSON.stringify(payload.metadata || {}),
          });
        }
      }

      res.status(201).json({ received: true, execution });
    } catch (err) {
      next(err);
    }
  }
);

// Authorized summary stats endpoint consumed by n8n Workflow C (Daily Summary)
integrationsRouter.get(
  "/integrations/n8n/daily-summary",
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const secret = req.header("X-N8N-Webhook-Secret") || "";
      if (!env.n8nWebhookSecret || !safeTimingEqual(secret, env.n8nWebhookSecret)) {
        throw new AppError(401, "UNAUTHORIZED", "Valid n8n service secret required");
      }

      const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
      const [analyses24h, fake24h, uncertain24h, totalMedia, failedAnalyses] = await Promise.all([
        prisma.analysis.count({ where: { createdAt: { gte: since } } }),
        prisma.analysis.count({ where: { createdAt: { gte: since }, prediction: "FAKE" } }),
        prisma.analysis.count({ where: { createdAt: { gte: since }, prediction: "UNCERTAIN" } }),
        prisma.media.count({ where: { isDeleted: false } }),
        prisma.analysis.count({ where: { createdAt: { gte: since }, status: "FAILED" } }),
      ]);

      res.json({
        generatedAt: new Date().toISOString(),
        windowHours: 24,
        summary: {
          analysesLast24h: analyses24h,
          flaggedFakeLast24h: fake24h,
          uncertainLast24h: uncertain24h,
          failedAnalysesLast24h: failedAnalyses,
          totalMediaStored: totalMedia,
        },
      });
    } catch (err) {
      next(err);
    }
  }
);

integrationsRouter.post(
  "/integrations/n8n/trigger-summary",
  requireAuth,
  requireRoles(RoleName.ADMIN),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const [totalAnalyses, fakeCount, uncertainCount] = await Promise.all([
        prisma.analysis.count(),
        prisma.analysis.count({ where: { prediction: "FAKE" } }),
        prisma.analysis.count({ where: { prediction: "UNCERTAIN" } }),
      ]);
      const result = await dispatchN8nWorkflow({
        eventId: `daily-summary-${crypto.randomUUID()}`,
        workflowName: "daily-summary",
        summary: {
          triggeredBy: req.user!.email,
          totalAnalyses,
          fakeCount,
          uncertainCount,
        },
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  }
);

// --- MODULE 11: MCP STATUS & LOGS ---

integrationsRouter.get(
  "/mcp/status",
  requireAuth,
  requireRoles(RoleName.ADMIN, RoleName.RESEARCHER, RoleName.INVESTIGATOR),
  async (_req: Request, res: Response, next: NextFunction) => {
    try {
      res.json(await checkMcpHealth());
    } catch (err) {
      next(err);
    }
  }
);

integrationsRouter.get(
  "/integrations/mcp/history",
  requireAuth,
  requireRoles(RoleName.ADMIN),
  async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const executions = await prisma.mCPExecution.findMany({
        orderBy: { createdAt: "desc" },
        include: { actor: { select: { email: true, fullName: true } } },
        take: 100,
      });
      res.json({ executions });
    } catch (err) {
      next(err);
    }
  }
);

// --- MODULE 12: RAG KNOWLEDGE ASSISTANT ---

integrationsRouter.post(
  "/rag/query",
  requireAuth,
  ragRateLimiter,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { question, topK } = z
        .object({
          question: z.string().min(3).max(1000),
          topK: z.number().int().min(1).max(8).default(4),
        })
        .parse(req.body);

      const resp = await axios.post(
        `${env.ragServiceUrl}/internal/rag/query`,
        {
          question,
          top_k: topK,
          user_role: req.user!.role,
        },
        {
          headers: { "X-Internal-API-Key": env.internalRagApiKey },
          timeout: 30000,
        }
      );

      await recordAuditLog({
        actorUserId: req.user!.id,
        action: "RAG_QUERY_EXECUTED",
        resourceType: "RAG",
        correlationId: req.correlationId,
        ipAddress: req.ip,
        details: { questionLength: question.length },
      });

      res.json(resp.data);
    } catch (err) {
      if (axios.isAxiosError(err) && (!err.response || err.code === "ECONNREFUSED")) {
        res.status(503).json({
          available: false,
          answer:
            "TruthLedger RAG Knowledge Assistant service is currently offline or unavailable. Please verify rag-service is running on port 8100.",
          citations: [],
        });
        return;
      }
      next(err);
    }
  }
);

integrationsRouter.get(
  "/rag/documents",
  requireAuth,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const isAdmin = req.user!.role === RoleName.ADMIN;
      const docs = await prisma.rAGDocument.findMany({
        where: isAdmin
          ? {}
          : {
              OR: [
                { isConfidential: false },
                { allowedRoles: { has: req.user!.role } },
              ],
            },
        take: 100,
        orderBy: { title: "asc" },
        select: {
          id: true,
          title: true,
          category: true,
          isConfidential: true,
          allowedRoles: true,
          sha256Hash: true,
          chunkCount: true,
          indexedAt: true,
          updatedAt: true,
          ...(isAdmin ? { sourcePath: true } : {}),
        },
      });
      res.json({ documents: docs });
    } catch (err) {
      next(err);
    }
  }
);

integrationsRouter.post(
  "/rag/ingest",
  requireAuth,
  requireRoles(RoleName.ADMIN),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const resp = await axios.post(
        `${env.ragServiceUrl}/internal/rag/ingest`,
        {},
        {
          headers: { "X-Internal-API-Key": env.internalRagApiKey },
          timeout: 120000,
        }
      );
      await recordAuditLog({
        actorUserId: req.user!.id,
        action: "RAG_CORPUS_REINGESTED",
        resourceType: "RAG",
        correlationId: req.correlationId,
        ipAddress: req.ip,
      });
      res.json(resp.data);
    } catch (err) {
      next(err);
    }
  }
);

// --- MODULE 13: OPENCLAW RESTRICTED AGENT ---

integrationsRouter.get(
  "/integrations/openclaw/status",
  requireAuth,
  requireRoles(RoleName.ADMIN),
  async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const status = await testOpenClawConnection();
      const [approvals, recentAgentLogs] = await Promise.all([
        prisma.agentApprovalRequest.findMany({
          orderBy: { createdAt: "desc" },
          take: 25,
          include: { requestedBy: { select: { email: true } } },
        }),
        prisma.auditLog.findMany({
          where: { actorType: "OPENCLAW" },
          orderBy: { createdAt: "desc" },
          take: 25,
        }),
      ]);
      res.json({ ...status, approvals, activityHistory: recentAgentLogs });
    } catch (err) {
      next(err);
    }
  }
);

integrationsRouter.post(
  "/integrations/openclaw/monitor",
  requireAuth,
  requireRoles(RoleName.ADMIN),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { task } = z
        .object({
          task: z.enum(OPENCLAW_PERMITTED_TASKS),
        })
        .parse(req.body);

      const oc = await testOpenClawConnection();
      if (!oc.connected) {
        await recordAuditLog({
          actorUserId: req.user!.id,
          actorType: "OPENCLAW",
          action: `OPENCLAW_${task.toUpperCase()}`,
          resourceType: "System",
          correlationId: req.correlationId,
          status: "BLOCKED",
          details: { reason: oc.error },
        });
        res.status(503).json({
          executed: false,
          status: oc.status,
          error: oc.error,
          permittedTasks: OPENCLAW_PERMITTED_TASKS,
          forbiddenActions: OPENCLAW_FORBIDDEN_ACTIONS,
        });
        return;
      }

      // When OpenClaw gateway is genuinely running, forward only read-only monitoring payload
      const resp = await axios.post(
        `${env.openclawGatewayUrl}/api/monitor`,
        { task },
        {
          headers: env.openclawApiToken
            ? { Authorization: `Bearer ${env.openclawApiToken}` }
            : undefined,
          timeout: 15000,
        }
      );

      await recordAuditLog({
        actorUserId: req.user!.id,
        actorType: "OPENCLAW",
        action: `OPENCLAW_${task.toUpperCase()}`,
        resourceType: "System",
        correlationId: req.correlationId,
        status: "SUCCESS",
      });

      res.json({ executed: true, status: "CONNECTED", result: resp.data });
    } catch (err) {
      next(err);
    }
  }
);

integrationsRouter.post(
  "/integrations/openclaw/request-approval",
  requireAuth,
  requireRoles(RoleName.ADMIN),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = z
        .object({
          actionType: z.string().min(2).max(120),
          targetResource: z.string().max(200).optional(),
          rationale: z.string().min(5).max(1000),
        })
        .parse(req.body);

      const approval = await requestSensitiveApproval({
        actorUserId: req.user!.id,
        actionType: body.actionType,
        targetResource: body.targetResource,
        rationale: body.rationale,
        correlationId: req.correlationId,
      });

      res.status(201).json({ approval });
    } catch (err) {
      next(err);
    }
  }
);

integrationsRouter.patch(
  "/integrations/openclaw/approvals/:id",
  requireAuth,
  requireRoles(RoleName.ADMIN),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { decision } = z.object({ decision: z.enum(["APPROVED", "REJECTED"]) }).parse(req.body);
      const existing = await prisma.agentApprovalRequest.findUnique({
        where: { id: String(req.params.id) },
      });
      if (!existing) {
        throw new AppError(404, "APPROVAL_NOT_FOUND", "Approval request not found");
      }
      if (existing.status !== "PENDING_APPROVAL") {
        throw new AppError(409, "APPROVAL_ALREADY_DECIDED", `Approval request already ${existing.status}`);
      }
      if (decision === "APPROVED" && existing.requestedById === req.user!.id) {
        throw new AppError(403, "SELF_APPROVAL_FORBIDDEN", "Requesters cannot approve their own sensitive action request");
      }
      const updated = await prisma.agentApprovalRequest.update({
        where: { id: existing.id },
        data: {
          status: decision,
          reviewedBy: req.user!.email,
          reviewedAt: new Date(),
        },
      });
      await recordAuditLog({
        actorUserId: req.user!.id,
        actorType: "USER",
        action: `OPENCLAW_APPROVAL_${decision}`,
        resourceType: "AgentApprovalRequest",
        resourceId: updated.id,
        correlationId: req.correlationId,
      });
      res.json({ approval: updated });
    } catch (err) {
      next(err);
    }
  }
);
