import { Queue } from "bullmq";
import IORedis from "ioredis";
import { env } from "../config/env";
import { logger } from "../utils/logger";

export const QUEUE_NAMES = {
  IMAGE_ANALYSIS: "image-analysis",
  VIDEO_ANALYSIS: "video-analysis",
  AUDIO_ANALYSIS: "audio-analysis",
  REPORT_GENERATION: "report-generation",
  BLOCKCHAIN_REGISTRATION: "blockchain-registration",
  EMAIL_NOTIFICATIONS: "email-notifications",
} as const;

let sharedConnection: IORedis | null = null;
let queues: Record<string, Queue> | null = null;

export function getRedisConnection(): IORedis {
  if (!sharedConnection) {
    sharedConnection = new IORedis({
      host: env.redisHost,
      port: env.redisPort,
      password: env.redisPassword || undefined,
      maxRetriesPerRequest: null,
      lazyConnect: true,
      enableReadyCheck: true,
    });
    sharedConnection.on("error", (err) => {
      logger.warn("redis_connection_error", { error: err.message });
    });
  }
  return sharedConnection;
}

export function getQueues(): Record<string, Queue> {
  if (!queues) {
    const connection = getRedisConnection();
    const defaultJobOptions = {
      attempts: 3,
      backoff: { type: "exponential" as const, delay: 2000 },
      removeOnComplete: 200,
      removeOnFail: 500,
    };
    queues = {
      [QUEUE_NAMES.IMAGE_ANALYSIS]: new Queue(QUEUE_NAMES.IMAGE_ANALYSIS, { connection, defaultJobOptions }),
      [QUEUE_NAMES.VIDEO_ANALYSIS]: new Queue(QUEUE_NAMES.VIDEO_ANALYSIS, { connection, defaultJobOptions }),
      [QUEUE_NAMES.AUDIO_ANALYSIS]: new Queue(QUEUE_NAMES.AUDIO_ANALYSIS, { connection, defaultJobOptions }),
      [QUEUE_NAMES.REPORT_GENERATION]: new Queue(QUEUE_NAMES.REPORT_GENERATION, { connection, defaultJobOptions }),
      [QUEUE_NAMES.BLOCKCHAIN_REGISTRATION]: new Queue(QUEUE_NAMES.BLOCKCHAIN_REGISTRATION, { connection, defaultJobOptions }),
      [QUEUE_NAMES.EMAIL_NOTIFICATIONS]: new Queue(QUEUE_NAMES.EMAIL_NOTIFICATIONS, { connection, defaultJobOptions }),
    };
  }
  return queues;
}

export async function getRedisAndQueueStatus(): Promise<{
  redisConnected: boolean;
  pingLatencyMs: number | null;
  queues: Record<string, { waiting: number; active: number; completed: number; failed: number; delayed: number }>;
  error?: string;
}> {
  const conn = getRedisConnection();
  try {
    if (conn.status === "wait") {
      await conn.connect();
    }
    const t0 = Date.now();
    await conn.ping();
    const pingLatencyMs = Date.now() - t0;

    const allQueues = getQueues();
    const counts: Record<string, { waiting: number; active: number; completed: number; failed: number; delayed: number }> = {};
    for (const [name, q] of Object.entries(allQueues)) {
      const c = await q.getJobCounts("waiting", "active", "completed", "failed", "delayed");
      counts[name] = {
        waiting: c.waiting ?? 0,
        active: c.active ?? 0,
        completed: c.completed ?? 0,
        failed: c.failed ?? 0,
        delayed: c.delayed ?? 0,
      };
    }

    return { redisConnected: true, pingLatencyMs, queues: counts };
  } catch (err) {
    return {
      redisConnected: false,
      pingLatencyMs: null,
      queues: {},
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function closeQueues(): Promise<void> {
  if (queues) {
    await Promise.all(Object.values(queues).map((q) => q.close()));
    queues = null;
  }
  if (sharedConnection) {
    await sharedConnection.quit().catch(() => undefined);
    sharedConnection = null;
  }
}
