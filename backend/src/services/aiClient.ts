import fs from "fs";
import path from "path";
import axios from "axios";
import { MediaModality } from "@prisma/client";
import { env } from "../config/env";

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
      axios.get(`${env.aiServiceUrl}/health`, { timeout: 5000 }),
      axios
        .get(`${env.aiServiceUrl}/internal/models`, {
          timeout: 5000,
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

export async function invokeAiAnalysis(params: {
  modality: MediaModality;
  filePath: string;
  originalFilename: string;
  correlationId?: string;
}): Promise<Record<string, unknown>> {
  const endpoint = `${env.aiServiceUrl}/internal/analyze/${params.modality.toLowerCase()}`;
  const form = new FormData();
  const buffer = await fs.promises.readFile(params.filePath);
  const blob = new Blob([buffer]);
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
    throw new Error(
      typeof data?.detail === "string"
        ? data.detail
        : `AI service returned HTTP ${response.status}`
    );
  }
  return data;
}
