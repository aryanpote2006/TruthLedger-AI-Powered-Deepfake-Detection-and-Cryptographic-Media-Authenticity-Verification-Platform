import fs from "fs";
import { env } from "./config/env";
import { prisma } from "./db/prisma";
import { closeQueues } from "./services/queueService";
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
  const app = createApp();
  const server = app.listen(env.port, () => {
    logger.info("truthledger_backend_started", {
      port: env.port,
      nodeEnv: env.nodeEnv,
      docsUrl: `${env.apiPublicUrl}/api/docs`,
    });
  });

  const shutdown = async () => {
    logger.info("truthledger_backend_shutting_down");
    server.close(async () => {
      await closeQueues();
      await prisma.$disconnect();
      process.exit(0);
    });
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((err) => {
  logger.error("truthledger_backend_fatal", {
    error: err instanceof Error ? err.message : String(err),
  });
  process.exit(1);
});
