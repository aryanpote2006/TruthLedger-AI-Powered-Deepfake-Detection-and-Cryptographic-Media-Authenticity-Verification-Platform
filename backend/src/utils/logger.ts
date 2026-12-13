import fs from "fs";
import path from "path";
import { env } from "../config/env";

const REDACT_KEYS = new Set([
  "password",
  "passwordhash",
  "newpassword",
  "token",
  "refreshtoken",
  "accesstoken",
  "resettoken",
  "verifytoken",
  "secret",
  "authorization",
  "cookie",
  "twofactorsecretenc",
  "pendingtwofactorsecretenc",
  "totpcode",
  "recoverycode",
  "privatekey",
  "blockchainsignerprivatekey",
  "apikey",
  "internalaiapikey",
  "n8nwebhooksecret",
]);

function sanitizeStringSecrets(text: string): string {
  let out = text.replace(/\b0x[0-9a-fA-F]{64}\b/g, "[REDACTED_HEX_64]");
  const secretValues = [
    env.blockchainSignerPrivateKey,
    env.jwtAccessSecret,
    env.jwtRefreshSecret,
    env.appEncryptionKey,
    env.internalAiApiKey,
    env.internalRagApiKey,
    env.n8nWebhookSecret,
    env.smtpPass,
  ];
  for (const s of secretValues) {
    if (s && s.length >= 12) {
      out = out.split(s).join("[REDACTED_SECRET]");
    }
  }
  return out;
}

function redact(obj: unknown, seen = new WeakSet<object>()): unknown {
  if (typeof obj === "string") return sanitizeStringSecrets(obj);
  if (!obj || typeof obj !== "object") return obj;
  if (seen.has(obj)) return "[Circular]";
  seen.add(obj);
  if (Array.isArray(obj)) return obj.map((v) => redact(v, seen));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    out[k] = REDACT_KEYS.has(k.toLowerCase()) ? "[REDACTED]" : redact(v, seen);
  }
  return out;
}

function writeLine(level: "INFO" | "WARN" | "ERROR", message: string, meta?: Record<string, unknown>) {
  const entry = {
    timestamp: new Date().toISOString(),
    level,
    message,
    ...(meta ? { meta: redact(meta) } : {}),
  };
  const line = JSON.stringify(entry);
  if (level === "ERROR") {
    console.error(line);
  } else {
    console.log(line);
  }
  try {
    fs.mkdirSync(env.logsDir, { recursive: true });
    fs.appendFileSync(path.join(env.logsDir, "backend.log"), line + "\n");
  } catch {
    // Non-fatal if log dir unavailable in sandboxed unit tests
  }
}

export const logger = {
  info: (msg: string, meta?: Record<string, unknown>) => writeLine("INFO", msg, meta),
  warn: (msg: string, meta?: Record<string, unknown>) => writeLine("WARN", msg, meta),
  error: (msg: string, meta?: Record<string, unknown>) => writeLine("ERROR", msg, meta),
};
