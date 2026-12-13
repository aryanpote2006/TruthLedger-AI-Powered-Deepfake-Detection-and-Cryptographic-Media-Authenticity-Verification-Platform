import fs from "fs";
import path from "path";
import axios from "axios";
import { MediaModality } from "@prisma/client";
import { env } from "../config/env";

export async function pingAiServiceHealth(): Promise<{
  reachable: boolean;
  status: string;
  error?: string;
}> {
  try {
    const healthResp = await axios.get(`${env.aiServiceUrl}/health`, {
      timeout: 1500,
      proxy: false,
    });
    return {
      reachable: true,
      status: healthResp.data?.status || "ok",
    };
  } catch (err) {
    return {
      reachable: false,
      status: "unreachable",
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function checkAiServiceHealth(): Promise<{
  reachable: boolean;
  status: string;
  device?: string;
  activeModality?: string | null;
  gpu?: Record<string, unknown>;
  models?: unknown[];
  error?: string;
}> {
  try {
    const [healthResp, modelsResp] = await Promise.all([
      axios.get(`${env.aiServiceUrl}/health`, { timeout: 3000, proxy: false }),
      axios
        .get(`${env.aiServiceUrl}/internal/models`, {
          timeout: 3000,
          proxy: false,
          headers: { "X-Internal-API-Key": env.internalAiApiKey },
        })
        .catch(() => null),
    ]);
    return {
      reachable: true,
      status: healthResp.data.status || "ok",
      device: healthResp.data.resolved_device,
      activeModality: healthResp.data.active_modality ?? null,
      gpu: healthResp.data.gpu,
      models: modelsResp?.data?.models ?? [],
    };
  } catch (err) {
    return {
      reachable: false,
      status: "unreachable",
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export class PermanentAiError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PermanentAiError";
  }
}

export async function invokeAiAnalysis(params: {
  modality: MediaModality;
  filePath: string;
  originalFilename: string;
  correlationId?: string;
  detectorProfile?: string;
}): Promise<Record<string, unknown>> {
  const baseEndpoint = `${env.aiServiceUrl}/internal/analyze/${params.modality.toLowerCase()}`;
  const endpoint =
    params.modality === MediaModality.IMAGE && params.detectorProfile
      ? `${baseEndpoint}?detector_profile=${encodeURIComponent(params.detectorProfile)}`
      : baseEndpoint;
  const form = new FormData();
  const blob = await fs.openAsBlob(params.filePath);
  form.append("file", blob, path.basename(params.originalFilename));

  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      "X-Internal-API-Key": env.internalAiApiKey,
      ...(params.correlationId ? { "X-Correlation-ID": params.correlationId } : {}),
    },
    body: form,
    signal: AbortSignal.timeout(185_000),
  });

  const data = (await response.json()) as Record<string, unknown>;
  if (!response.ok) {
    const msg =
      typeof data?.detail === "string"
        ? data.detail
        : `AI service returned HTTP ${response.status}`;
    if (response.status >= 400 && response.status < 500 && response.status !== 408 && response.status !== 429) {
      throw new PermanentAiError(msg);
    }
    throw new Error(msg);
  }
  return data;
}

export async function invokeCpuForensics(params: {
  modality: MediaModality;
  filePath: string;
  originalFilename: string;
  correlationId?: string;
}): Promise<Record<string, unknown>> {
  const endpoint = `${env.aiServiceUrl}/internal/forensics/${params.modality.toLowerCase()}`;
  const form = new FormData();
  const blob = await fs.openAsBlob(params.filePath);
  form.append("file", blob, path.basename(params.originalFilename));

  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      "X-Internal-API-Key": env.internalAiApiKey,
      ...(params.correlationId ? { "X-Correlation-ID": params.correlationId } : {}),
    },
    body: form,
    signal: AbortSignal.timeout(120_000),
  });

  const data = (await response.json()) as Record<string, unknown>;
  if (!response.ok) {
    const msg =
      typeof data?.detail === "string"
        ? data.detail
        : `Forensic service returned HTTP ${response.status}`;
    if (response.status >= 400 && response.status < 500 && response.status !== 408 && response.status !== 429) {
      throw new PermanentAiError(msg);
    }
    throw new Error(msg);
  }
  return data;
}
