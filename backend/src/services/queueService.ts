import { Queue } from "bullmq";
import IORedis from "ioredis";
import {
  closeRedisClient,
  createRedisClient,
  getRedisEndpointSummary,
  verifyRedisConnection,
} from "../config/redis";

export const QUEUE_NAMES = {
  IMAGE_ANALYSIS: "image-analysis",
  VIDEO_ANALYSIS: "video-analysis",
  AUDIO_ANALYSIS: "audio-analysis",
  REPORT_GENERATION: "report-generation",
  BLOCKCHAIN_REGISTRATION: "blockchain-registration",
  EMAIL_NOTIFICATIONS: "email-notifications",
} as const;

let sharedQueueConnection: IORedis | null = null;
let queues: Record<string, Queue> | null = null;

export function getRedisConnection(): IORedis {
  if (sharedQueueConnection && sharedQueueConnection.status === "end") {
    sharedQueueConnection = null;
    if (queues) {
      void Promise.allSettled(Object.values(queues).map((q) => q.close()));
      queues = null;
    }
  }

  if (!sharedQueueConnection) {
    sharedQueueConnection = createRedisClient("api-queue", {
      lazyConnect: true,
      // Fail API enqueue calls quickly when Redis is unreachable instead of buffering forever
      enableOfflineQueue: false,
      maxRetriesPerRequest: null,
    });
  }
  return sharedQueueConnection;
}

export async function ensureQueuesReady(timeoutMs = 5_000): Promise<Record<string, Queue>> {
  const conn = getRedisConnection();
  await verifyRedisConnection(conn, timeoutMs);
  const allQueues = getQueues();
  await Promise.all(Object.values(allQueues).map((q) => q.waitUntilReady()));
  return allQueues;
}

export function getQueues(): Record<string, Queue> {
  const connection = getRedisConnection();
  if (!queues) {
    const defaultJobOptions = {
      attempts: 3,
      backoff: { type: "exponential" as const, delay: 2000 },
      removeOnComplete: 200,
      removeOnFail: 500,
    };
    queues = {
      [QUEUE_NAMES.IMAGE_ANALYSIS]: new Queue(QUEUE_NAMES.IMAGE_ANALYSIS, {
        connection,
        defaultJobOptions,
      }),
      [QUEUE_NAMES.VIDEO_ANALYSIS]: new Queue(QUEUE_NAMES.VIDEO_ANALYSIS, {
        connection,
        defaultJobOptions,
      }),
      [QUEUE_NAMES.AUDIO_ANALYSIS]: new Queue(QUEUE_NAMES.AUDIO_ANALYSIS, {
        connection,
        defaultJobOptions,
      }),
      [QUEUE_NAMES.REPORT_GENERATION]: new Queue(QUEUE_NAMES.REPORT_GENERATION, {
        connection,
        defaultJobOptions,
      }),
      [QUEUE_NAMES.BLOCKCHAIN_REGISTRATION]: new Queue(QUEUE_NAMES.BLOCKCHAIN_REGISTRATION, {
        connection,
        defaultJobOptions,
      }),
      [QUEUE_NAMES.EMAIL_NOTIFICATIONS]: new Queue(QUEUE_NAMES.EMAIL_NOTIFICATIONS, {
        connection,
        defaultJobOptions,
      }),
    };
  }
  return queues;
}

export async function getRedisAndQueueStatus(): Promise<{
  redisConnected: boolean;
  connectionStatus: string;
  endpoint: string;
  pingLatencyMs: number | null;
  totalWorkers?: number;
  queues: Record<
    string,
    { waiting: number; active: number; completed: number; failed: number; delayed: number; workers?: number }
  >;
  error?: string;
}> {
  const endpoint = getRedisEndpointSummary();
  const conn = getRedisConnection();
  try {
    const pingLatencyMs = await verifyRedisConnection(conn, 4_000);
    if (conn.status !== "ready") {
      throw new Error(`Redis client status is '${conn.status}', expected 'ready'`);
    }
    const allQueues = getQueues();
    await Promise.all(Object.values(allQueues).map((q) => q.waitUntilReady()));
    const counts: Record<
      string,
      { waiting: number; active: number; completed: number; failed: number; delayed: number; workers: number }
    > = {};
    let totalWorkers = 0;
    for (const [name, q] of Object.entries(allQueues)) {
      const [c, activeW] = await Promise.all([
        q.getJobCounts("waiting", "active", "completed", "failed", "delayed"),
        q.getWorkers().catch(() => []),
      ]);
      const workerCount = activeW.length;
      totalWorkers += workerCount;
      counts[name] = {
        waiting: c.waiting ?? 0,
        active: c.active ?? 0,
        completed: c.completed ?? 0,
        failed: c.failed ?? 0,
        delayed: c.delayed ?? 0,
        workers: workerCount,
      };
    }

    return {
      redisConnected: true,
      connectionStatus: conn.status,
      endpoint: `${endpoint.host}:${endpoint.port}`,
      pingLatencyMs,
      totalWorkers,
      queues: counts,
    };
  } catch (err) {
    return {
      redisConnected: false,
      connectionStatus: conn.status,
      endpoint: `${endpoint.host}:${endpoint.port}`,
      pingLatencyMs: null,
      queues: {},
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function closeQueues(): Promise<void> {
  if (queues) {
    await Promise.allSettled(Object.values(queues).map((q) => q.close()));
    queues = null;
  }
  if (sharedQueueConnection) {
    await closeRedisClient(sharedQueueConnection);
    sharedQueueConnection = null;
  }
}
