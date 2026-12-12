import { Worker, Job } from "bullmq";
import { env } from "../config/env";
import { prisma } from "../db/prisma";
import { registerFingerprintOnChain } from "../services/blockchainService";
import { sendMail } from "../services/emailService";
import { getRedisConnection, QUEUE_NAMES } from "../services/queueService";
import { generateAnalysisReport } from "../services/reportService";
import { logger } from "../utils/logger";
import { processAnalysisJob } from "./analysisProcessor";

const workers: Worker[] = [];

export function startWorkers(): Worker[] {
  const connection = getRedisConnection();

  const analysisHandler = async (job: Job<{ analysisId: string; correlationId?: string }>) => {
    await job.updateProgress(20);
    const result = await processAnalysisJob({
      analysisId: job.data.analysisId,
      correlationId: job.data.correlationId,
    });
    await job.updateProgress(100);
    return { analysisId: result.id, status: result.status };
  };

  workers.push(
    new Worker(QUEUE_NAMES.IMAGE_ANALYSIS, analysisHandler, { connection, concurrency: 1 }),
    new Worker(QUEUE_NAMES.VIDEO_ANALYSIS, analysisHandler, { connection, concurrency: 1 }),
    new Worker(QUEUE_NAMES.AUDIO_ANALYSIS, analysisHandler, { connection, concurrency: 1 }),
    new Worker(
      QUEUE_NAMES.REPORT_GENERATION,
      async (job: Job<{ analysisId: string; userId?: string }>) => {
        const report = await generateAnalysisReport(job.data.analysisId, job.data.userId);
        return { reportId: report.id, reportCode: report.reportCode };
      },
      { connection, concurrency: 2 }
    ),
    new Worker(
      QUEUE_NAMES.BLOCKCHAIN_REGISTRATION,
      async (job: Job<{ recordId: string; sha256Hash: string; modality: string; mediaId: string }>) => {
        const receipt = await registerFingerprintOnChain({
          sha256Hash: job.data.sha256Hash,
          modality: job.data.modality,
          mediaRefId: job.data.mediaId,
        });
        await prisma.blockchainRecord.update({
          where: { id: job.data.recordId },
          data: {
            transactionHash: receipt.transactionHash,
            blockNumber: receipt.blockNumber,
            blockTimestamp: receipt.blockTimestamp,
            registrarAddress: receipt.registrarAddress,
            contractAddress: receipt.contractAddress,
            status: "CONFIRMED",
            verifiedOnChainAt: new Date(),
          },
        });
        return receipt;
      },
      { connection, concurrency: 1 }
    ),
    new Worker(
      QUEUE_NAMES.EMAIL_NOTIFICATIONS,
      async (job: Job<{ to: string; subject: string; text: string }>) => {
        return sendMail(job.data);
      },
      { connection, concurrency: 4 }
    )
  );

  for (const w of workers) {
    w.on("failed", (job, err) => {
      logger.error("bullmq_job_failed", {
        queue: w.name,
        jobId: job?.id,
        error: err.message,
      });
    });
  }

  logger.info("bullmq_workers_started", {
    redis: `${env.redisHost}:${env.redisPort}`,
    queues: workers.map((w) => w.name),
  });

  return workers;
}

if (require.main === module) {
  startWorkers();
  const shutdown = async () => {
    logger.info("bullmq_workers_stopping");
    await Promise.all(workers.map((w) => w.close()));
    await prisma.$disconnect();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
