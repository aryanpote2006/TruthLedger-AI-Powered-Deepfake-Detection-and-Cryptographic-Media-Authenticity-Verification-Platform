import fs from "fs";
import path from "path";
import { env } from "../config/env";

const REDACT_KEYS = new Set([
  "password",
  "passwordHash",
  "token",
  "refreshToken",
  "accessToken",
  "secret",
  "authorization",
  "cookie",
]);

function redact(obj: unknown): unknown {
  if (!obj || typeof obj !== "object") return obj;
  if (Array.isArray(obj)) return obj.map(redact);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    out[k] = REDACT_KEYS.has(k.toLowerCase()) ? "[REDACTED]" : redact(v);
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
