import crypto from "crypto";
import axios from "axios";
import { IntegrationStatus, Prisma } from "@prisma/client";
import { env } from "../config/env";
import { prisma } from "../db/prisma";
import { logger } from "../utils/logger";

export interface N8nEventPayload {
  eventId: string;
  workflowName: "analysis-notification" | "suspicious-media-alert" | "daily-summary";
  analysisId?: string;
  summary: Record<string, unknown>;
}

export function signN8nPayload(bodyJson: string): string {
  if (!env.n8nWebhookSecret) {
    throw new Error("N8N_WEBHOOK_SECRET is required to sign n8n payloads");
  }
  return crypto
    .createHmac("sha256", env.n8nWebhookSecret)
    .update(bodyJson)
    .digest("hex");
}

export async function ensureIntegrationRecord(key: string, displayName: string) {
  return prisma.integration.upsert({
    where: { key },
    update: {},
    create: {
      key,
      displayName,
      status: IntegrationStatus.DISCONNECTED,
    },
  });
}

export async function testN8nConnection(): Promise<{
  connected: boolean;
  status: IntegrationStatus;
  baseUrl: string;
  error?: string;
}> {
  const integration = await ensureIntegrationRecord("n8n", "n8n Workflow Automation");
  if (!env.n8nEnabled) {
    await prisma.integration.update({
      where: { id: integration.id },
      data: {
        status: IntegrationStatus.DISCONNECTED,
        lastCheckedAt: new Date(),
        lastError: "N8N_ENABLED is false",
      },
    });
    return {
      connected: false,
      status: IntegrationStatus.DISCONNECTED,
      baseUrl: env.n8nBaseUrl,
      error: "N8N_ENABLED is false",
    };
  }

  try {
    const resp = await axios.get(`${env.n8nBaseUrl}/healthz`, { timeout: 3000 });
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
    return { connected: ok, status, baseUrl: env.n8nBaseUrl };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await prisma.integration.update({
      where: { id: integration.id },
      data: {
        status: IntegrationStatus.DISCONNECTED,
        lastCheckedAt: new Date(),
        lastError: msg,
      },
    });
    return {
      connected: false,
      status: IntegrationStatus.DISCONNECTED,
      baseUrl: env.n8nBaseUrl,
      error: msg,
    };
  }
}

export async function dispatchN8nWorkflow(event: N8nEventPayload): Promise<{
  dispatched: boolean;
  duplicate?: boolean;
  status: string;
  error?: string;
}> {
  const integration = await ensureIntegrationRecord("n8n", "n8n Workflow Automation");

  // Duplicate event prevention
  const existing = await prisma.workflowExecution.findUnique({
    where: { eventId: event.eventId },
  });
  if (existing && existing.status === "SUCCESS") {
    return { dispatched: false, duplicate: true, status: "DUPLICATE_SKIPPED" };
  }

  const execution = existing
    ? await prisma.workflowExecution.update({
        where: { id: existing.id },
        data: { attempts: { increment: 1 }, status: "PENDING" },
      })
    : await prisma.workflowExecution.create({
        data: {
          integrationId: integration.id,
          workflowName: event.workflowName,
          eventId: event.eventId,
          analysisId: event.analysisId ?? null,
          status: "PENDING",
          payloadSummaryJson: event.summary as Prisma.InputJsonValue,
        },
      });

  if (!env.n8nEnabled) {
    await prisma.workflowExecution.update({
      where: { id: execution.id },
      data: { status: "SKIPPED_DISABLED", errorMessage: "n8n integration disabled" },
    });
    return { dispatched: false, status: "SKIPPED_DISABLED" };
  }

  const webhookPath = `/webhook/truthledger/${event.workflowName}`;
  const url = `${env.n8nBaseUrl}${webhookPath}`;
  const payloadStr = JSON.stringify({
    eventId: event.eventId,
    workflow: event.workflowName,
    timestamp: new Date().toISOString(),
    data: event.summary,
  });
  const signature = signN8nPayload(payloadStr);

  try {
    const resp = await axios.post(url, payloadStr, {
      timeout: 8000,
      headers: {
        "Content-Type": "application/json",
        "X-TruthLedger-Signature": signature,
        "X-TruthLedger-Event-Id": event.eventId,
      },
    });
    await prisma.workflowExecution.update({
      where: { id: execution.id },
      data: {
        status: "SUCCESS",
        responseJson: { httpStatus: resp.status, data: resp.data } as Prisma.InputJsonValue,
        errorMessage: null,
      },
    });
    await prisma.integration.update({
      where: { id: integration.id },
      data: {
        status: IntegrationStatus.CONNECTED,
        lastCheckedAt: new Date(),
        lastSuccessAt: new Date(),
        lastError: null,
      },
    });
    return { dispatched: true, status: "SUCCESS" };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.warn("n8n_webhook_failed", { workflow: event.workflowName, error: msg });
    await prisma.workflowExecution.update({
      where: { id: execution.id },
      data: { status: "FAILED", errorMessage: msg },
    });
    return { dispatched: false, status: "FAILED", error: msg };
  }
}
