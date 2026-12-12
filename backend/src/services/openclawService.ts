import axios from "axios";
import { IntegrationStatus } from "@prisma/client";
import { env } from "../config/env";
import { prisma } from "../db/prisma";
import { ensureIntegrationRecord } from "./n8nService";
import { recordAuditLog } from "./auditService";

export const OPENCLAW_PERMITTED_TASKS = [
  "check_service_health",
  "check_ai_model_availability",
  "retrieve_authorized_statistics",
  "summarize_application_errors",
  "identify_failed_jobs",
  "prepare_daily_operational_summary",
] as const;

export const OPENCLAW_FORBIDDEN_ACTIONS = [
  "delete_user_data",
  "suspend_account",
  "deploy_smart_contract",
  "modify_security_settings",
  "unrestricted_shell_execution",
  "raw_database_modification",
] as const;

export async function testOpenClawConnection(): Promise<{
  connected: boolean;
  status: IntegrationStatus;
  gatewayUrl: string;
  permittedTasks: readonly string[];
  forbiddenActions: readonly string[];
  error?: string;
}> {
  const integration = await ensureIntegrationRecord("openclaw", "OpenClaw Administrative Agent");
  if (!env.openclawEnabled) {
    await prisma.integration.update({
      where: { id: integration.id },
      data: {
        status: IntegrationStatus.BLOCKED,
        lastCheckedAt: new Date(),
        lastError: "OpenClaw gateway is not installed or OPENCLAW_ENABLED=false",
      },
    });
    return {
      connected: false,
      status: IntegrationStatus.BLOCKED,
      gatewayUrl: env.openclawGatewayUrl,
      permittedTasks: OPENCLAW_PERMITTED_TASKS,
      forbiddenActions: OPENCLAW_FORBIDDEN_ACTIONS,
      error: "OpenClaw binary/gateway not installed locally (OPENCLAW_ENABLED=false)",
    };
  }

  try {
    const resp = await axios.get(`${env.openclawGatewayUrl}/health`, {
      timeout: 3000,
      headers: env.openclawApiToken
        ? { Authorization: `Bearer ${env.openclawApiToken}` }
        : undefined,
    });
    const ok = resp.status >= 200 && resp.status < 300;
    const status = ok ? IntegrationStatus.CONNECTED : IntegrationStatus.ERROR;
    await prisma.integration.update({
      where: { id: integration.id },
      data: {
        status,
        lastCheckedAt: new Date(),
        ...(ok ? { lastSuccessAt: new Date(), lastError: null } : {}),
      },
    });
    return {
      connected: ok,
      status,
      gatewayUrl: env.openclawGatewayUrl,
      permittedTasks: OPENCLAW_PERMITTED_TASKS,
      forbiddenActions: OPENCLAW_FORBIDDEN_ACTIONS,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await prisma.integration.update({
      where: { id: integration.id },
      data: {
        status: IntegrationStatus.BLOCKED,
        lastCheckedAt: new Date(),
        lastError: msg,
      },
    });
    return {
      connected: false,
      status: IntegrationStatus.BLOCKED,
      gatewayUrl: env.openclawGatewayUrl,
      permittedTasks: OPENCLAW_PERMITTED_TASKS,
      forbiddenActions: OPENCLAW_FORBIDDEN_ACTIONS,
      error: `OpenClaw gateway unreachable: ${msg}`,
    };
  }
}

export async function requestSensitiveApproval(params: {
  actorUserId: string;
  actionType: string;
  targetResource?: string;
  rationale: string;
  correlationId?: string;
}) {
  const reqRecord = await prisma.agentApprovalRequest.create({
    data: {
      requestedById: params.actorUserId,
      agentName: "openclaw",
      actionType: params.actionType,
      targetResource: params.targetResource ?? null,
      rationale: params.rationale,
      status: "PENDING_APPROVAL",
    },
  });

  await recordAuditLog({
    actorUserId: params.actorUserId,
    actorType: "OPENCLAW",
    action: "OPENCLAW_APPROVAL_REQUESTED",
    resourceType: "AgentApprovalRequest",
    resourceId: reqRecord.id,
    correlationId: params.correlationId,
    status: "BLOCKED",
    details: {
      actionType: params.actionType,
      targetResource: params.targetResource,
      message: "Human administrator approval required before executing sensitive action.",
    },
  });

  return reqRecord;
}
