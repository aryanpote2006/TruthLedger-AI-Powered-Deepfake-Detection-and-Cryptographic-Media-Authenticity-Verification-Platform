import fs from "fs";
import { env } from "./config/env";
import { getRedisEndpointSummary } from "./config/redis";
import { prisma } from "./db/prisma";
import { closeQueues, ensureQueuesReady } from "./services/queueService";
import { logger } from "./utils/logger";
import { createApp } from "./app";

function ensureDataDirs() {
  for (const dir of [
    env.mediaStorageDir,
    env.tempProcessingDir,
    env.reportsStorageDir,
    env.logsDir,
  ]) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

async function main() {
  ensureDataDirs();

  const redisEndpoint = getRedisEndpointSummary();
  try {
    const initializedQueues = await ensureQueuesReady(5_000);
    logger.info("truthledger_api_redis_ready", {
      host: redisEndpoint.host,
      port: redisEndpoint.port,
      queues: Object.keys(initializedQueues),
    });
  } catch (err) {
    logger.error("truthledger_api_redis_init_failed", {
      host: redisEndpoint.host,
      port: redisEndpoint.port,
      error: err instanceof Error ? err.message : String(err),
    });
  }

  const app = createApp();
  const server = app.listen(env.port, () => {
    logger.info("truthledger_backend_started", {
      port: env.port,
      nodeEnv: env.nodeEnv,
      docsUrl: `${env.apiPublicUrl}/api/docs`,
    });
  });

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info("truthledger_backend_shutting_down", { signal });
    server.close(async () => {
      await closeQueues();
      await prisma.$disconnect();
      logger.info("truthledger_backend_stopped");
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 5000).unref();
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGBREAK", () => void shutdown("SIGBREAK"));
}

main().catch((err) => {
  logger.error("truthledger_backend_fatal", {
    error: err instanceof Error ? err.message : String(err),
  });
  process.exit(1);
});
