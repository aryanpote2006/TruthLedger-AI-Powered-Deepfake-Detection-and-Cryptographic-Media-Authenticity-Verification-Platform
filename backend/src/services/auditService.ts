import { Prisma } from "@prisma/client";
import { prisma } from "../db/prisma";
import { logger } from "../utils/logger";

export interface AuditInput {
  actorUserId?: string | null;
  actorType?: "USER" | "SYSTEM" | "MCP" | "OPENCLAW" | "N8N";
  action: string;
  resourceType: string;
  resourceId?: string | null;
  correlationId?: string | null;
  ipAddress?: string | null;
  userAgent?: string | null;
  status?: "SUCCESS" | "FAILURE" | "BLOCKED";
  details?: Record<string, unknown>;
}

export async function recordAuditLog(input: AuditInput): Promise<void> {
  try {
    await prisma.auditLog.create({
      data: {
        actorUserId: input.actorUserId ?? null,
        actorType: input.actorType ?? "USER",
        action: input.action,
        resourceType: input.resourceType,
        resourceId: input.resourceId ?? null,
        correlationId: input.correlationId ?? null,
        ipAddress: input.ipAddress ?? null,
        userAgent: input.userAgent ?? null,
        status: input.status ?? "SUCCESS",
        detailsJson: input.details ? (input.details as Prisma.InputJsonValue) : undefined,
      },
    });
  } catch (err) {
    logger.error("audit_log_write_failed", {
      action: input.action,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}
