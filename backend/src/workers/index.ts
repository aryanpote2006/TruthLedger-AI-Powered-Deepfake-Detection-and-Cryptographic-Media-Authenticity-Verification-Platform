import { Job, UnrecoverableError, Worker } from "bullmq";
import IORedis from "ioredis";
import {
  attachRedisLifecycleListeners,
  closeRedisClient,
  createRedisClient,
  getRedisEndpointSummary,
  verifyRedisConnection,
} from "../config/redis";
import { AnalysisStatus, BlockchainStatus } from "@prisma/client";
import { prisma } from "../db/prisma";
import { reconcileBlockchainRecords } from "../services/blockchainReconciliation";
import { BlockchainOperationError, registerFingerprintOnChain } from "../services/blockchainService";
import { sanitizeSecretText } from "../services/blockchainSigner";
import { sendMail } from "../services/emailService";
import { dispatchNotification } from "../services/notificationService";
import { QUEUE_NAMES } from "../services/queueService";
import { generateAnalysisReport } from "../services/reportService";
import { logger } from "../utils/logger";
import { processAnalysisJob } from "./analysisProcessor";
import { processForensicJob } from "./forensicsProcessor";

const activeWorkers: Worker[] = [];
const workerConnections: IORedis[] = [];
const attachedWorkerListeners = new WeakSet<Worker>();
let shuttingDownPromise: Promise<void> | null = null;

function attachWorkerListeners(worker: Worker): void {
  if (attachedWorkerListeners.has(worker)) {
    return;
  }
  attachedWorkerListeners.add(worker);

  worker.on("ready", () => {
    logger.info("bullmq_worker_ready", { queue: worker.name, workerId: worker.id });
  });

  worker.on("error", (err) => {
    logger.error("bullmq_worker_error", {
      queue: worker.name,
      workerId: worker.id,
      error: err.message,
    });
  });

  worker.on("closed", () => {
    logger.info("bullmq_worker_closed", { queue: worker.name, workerId: worker.id });
  });

  worker.on("completed", (job) => {
    logger.info("bullmq_job_completed", {
      queue: worker.name,
      jobId: job?.id,
    });
  });

  worker.on("failed", (job, err) => {
    logger.error("bullmq_job_failed", {
      queue: worker.name,
      jobId: job?.id,
      attemptsMade: job?.attemptsMade,
      error: err.message,
    });
    const analysisId =
      job && job.data && typeof job.data === "object" && "analysisId" in job.data
        ? String((job.data as { analysisId?: string }).analysisId || "")
        : "";
    const forensicRecordId =
      job && job.data && typeof job.data === "object" && "forensicRecordId" in job.data
        ? String((job.data as { forensicRecordId?: string }).forensicRecordId || "")
        : "";
    const maxAttempts = job?.opts?.attempts ?? 1;
    const exhausted = Boolean(job && job.attemptsMade >= maxAttempts);
    if (analysisId && (exhausted || err.name === "UnrecoverableError")) {
      void prisma.analysis
        .updateMany({
          where: { id: analysisId, status: { not: AnalysisStatus.COMPLETED } },
          data: {
            status: AnalysisStatus.FAILED,
            errorMessage: sanitizeSecretText(err.message),
            completedAt: new Date(),
          },
        })
        .then(async (updated) => {
          if (updated.count === 0) return;
          const a = await prisma.analysis.findUnique({
            where: { id: analysisId },
            include: { media: { select: { originalFilename: true } } },
          });
          if (!a) return;
          await dispatchNotification({
            userId: a.userId,
            type: "ANALYSIS_FAILED",
            category: "ANALYSIS",
            preferenceKey: "analysisFailed",
            title: `Analysis Failed (${a.modality})`,
            message: `${a.media?.originalFilename || a.mediaId} analysis halted: ${sanitizeSecretText(err.message)}`,
            eventKey: `analysis-failed-${a.id}`,
          }).catch(() => undefined);
        })
        .catch(() => undefined);
    }
    if (forensicRecordId && (exhausted || err.name === "UnrecoverableError")) {
      void prisma.forensicRecord
        .updateMany({
          where: { id: forensicRecordId, status: { not: AnalysisStatus.COMPLETED } },
          data: {
            status: AnalysisStatus.FAILED,
            errorMessage: sanitizeSecretText(err.message),
            completedAt: new Date(),
          },
        })
        .then(async (updated) => {
          if (updated.count === 0) return;
          const fr = await prisma.forensicRecord.findUnique({
            where: { id: forensicRecordId },
            include: { media: { select: { originalFilename: true, userId: true } } },
          });
          if (!fr?.media?.userId) return;
          await dispatchNotification({
            userId: fr.media.userId,
            type: "FORENSICS_FAILED",
            category: "FORENSICS",
            preferenceKey: "analysisFailed",
            title: "Digital Forensics Failed",
            message: `${fr.media.originalFilename} forensic inspection halted: ${sanitizeSecretText(err.message)}`,
            eventKey: `forensics-failed-${fr.id}`,
          }).catch(() => undefined);
        })
        .catch(() => undefined);
    }
  });
}

function attachBlockingConnectionListeners(worker: Worker): void {
  const blockingClient = (
    worker as unknown as { blockingConnection?: { _client?: IORedis } }
  ).blockingConnection?._client;
  if (blockingClient) {
    attachRedisLifecycleListeners(blockingClient, `worker:${worker.name}:blocking`);
  }
}

export function getActiveWorkers(): Worker[] {
  return [...activeWorkers];
}

export async function startWorkers(options?: {
  connectTimeoutMs?: number;
  maxReconnectAttempts?: number;
}): Promise<Worker[]> {
  if (activeWorkers.length > 0) {
    return activeWorkers;
  }

  const endpoint = getRedisEndpointSummary();
  const connectTimeoutMs = options?.connectTimeoutMs ?? 5_000;

  // Fail loudly at startup if Redis cannot answer PING before spawning workers
  const preflight = createRedisClient("worker-preflight", {
    lazyConnect: true,
    enableOfflineQueue: false,
    connectTimeoutMs,
    maxAttempts: 2,
  });

  try {
    const pingMs = await verifyRedisConnection(preflight, connectTimeoutMs);
    logger.info("redis_preflight_ok", {
      host: endpoint.host,
      port: endpoint.port,
      pingLatencyMs: pingMs,
    });
  } catch (err) {
    logger.error("bullmq_workers_init_failed", {
      host: endpoint.host,
      port: endpoint.port,
      error: err instanceof Error ? err.message : String(err),
    });
    throw err;
  } finally {
    await closeRedisClient(preflight);
  }

  const analysisHandler = async (
    job: Job<{
      analysisId?: string;
      forensicRecordId?: string;
      correlationId?: string;
      detectorProfile?: string;
    }>
  ) => {
    await job.updateProgress(20);
    if (job.name.startsWith("forensics-") || job.data.forensicRecordId) {
      const fResult = await processForensicJob({
        forensicRecordId: String(job.data.forensicRecordId),
        correlationId: job.data.correlationId,
        rethrowTransient: true,
      });
      await job.updateProgress(100);
      return { forensicRecordId: fResult.id, status: fResult.status };
    }
    const result = await processAnalysisJob({
      analysisId: String(job.data.analysisId),
      correlationId: job.data.correlationId,
      detectorProfile: job.data.detectorProfile,
      rethrowTransient: true,
    });
    await job.updateProgress(100);
    return { analysisId: result.id, status: result.status };
  };

  const workerSpecs: Array<{
    queueName: string;
    concurrency: number;
    processor: (job: Job<any>) => Promise<unknown>;
  }> = [
    {
      queueName: QUEUE_NAMES.IMAGE_ANALYSIS,
      concurrency: 1,
      processor: analysisHandler,
    },
    {
      queueName: QUEUE_NAMES.VIDEO_ANALYSIS,
      concurrency: 1,
      processor: analysisHandler,
    },
    {
      queueName: QUEUE_NAMES.AUDIO_ANALYSIS,
      concurrency: 1,
      processor: analysisHandler,
    },
    {
      queueName: QUEUE_NAMES.REPORT_GENERATION,
      concurrency: 2,
      processor: async (job: Job<{ analysisId: string; userId?: string }>) => {
        const report = await generateAnalysisReport(job.data.analysisId, job.data.userId);
        return { reportId: report.id, reportCode: report.reportCode };
      },
    },
    {
      queueName: QUEUE_NAMES.BLOCKCHAIN_REGISTRATION,
      concurrency: 1,
      processor: async (
        job: Job<{ recordId?: string; sha256Hash?: string; modality?: string; mediaId?: string; userId?: string }>
      ) => {
        if (job.name === "reconcile-records") {
          return reconcileBlockchainRecords(job.data.userId);
        }
        const recordId = String(job.data.recordId || "");
        try {
          const receipt = await registerFingerprintOnChain({
            sha256Hash: String(job.data.sha256Hash),
            modality: String(job.data.modality),
            mediaRefId: String(job.data.mediaId),
            onStatusUpdate: async (u) => {
              if (!recordId) return;
              await prisma.blockchainRecord.update({
                where: { id: recordId },
                data: {
                  status: u.status,
                  ...(u.transactionHash ? { transactionHash: u.transactionHash } : {}),
                  ...(u.registrarAddress ? { registrarAddress: u.registrarAddress } : {}),
                  ...(u.contractAddress ? { contractAddress: u.contractAddress } : {}),
                  ...(u.chainId ? { chainId: u.chainId } : {}),
                  ...(u.network ? { network: u.network } : {}),
                  ...(u.submittedAt ? { submittedAt: u.submittedAt } : {}),
                },
              });
            },
          });
          const now = new Date();
          await prisma.blockchainRecord.update({
            where: { id: recordId },
            data: {
              transactionHash: receipt.transactionHash,
              blockNumber: receipt.blockNumber,
              blockHash: receipt.blockHash,
              blockTimestamp: receipt.blockTimestamp,
              registrarAddress: receipt.registrarAddress,
              contractAddress: receipt.contractAddress,
              chainId: receipt.chainId,
              network: receipt.network,
              gasUsed: receipt.gasUsed,
              effectiveGasPrice: receipt.effectiveGasPrice,
              confirmations: receipt.confirmations,
              eventVerified: receipt.eventVerified,
              verificationStatus: receipt.verificationStatus,
              failureCode: null,
              errorMessage: null,
              status: BlockchainStatus.CONFIRMED,
              verifiedOnChainAt: now,
              lastVerifiedAt: now,
            },
          });
          if (job.data.userId) {
            await dispatchNotification({
              userId: String(job.data.userId),
              type: "BLOCKCHAIN_CONFIRMED",
              category: "BLOCKCHAIN",
              preferenceKey: "blockchainUpdates",
              title: `Blockchain Confirmed (${receipt.network})`,
              message: `Fingerprint verified on-chain at block #${receipt.blockNumber} (Tx ${receipt.transactionHash.slice(0, 18)}...).`,
              eventKey: `bc-confirmed-${recordId}`,
              metadata: { recordId, transactionHash: receipt.transactionHash, blockNumber: receipt.blockNumber },
              emailTemplate: {
                kind: "blockchain_update",
                filename: String(job.data.mediaId || "Evidence"),
                sha256Hash: String(job.data.sha256Hash || ""),
                status: "CONFIRMED",
                network: receipt.network,
                chainId: receipt.chainId,
                transactionHash: receipt.transactionHash,
              },
            }).catch(() => undefined);
          }
          return receipt;
        } catch (err) {
          const opErr = err instanceof BlockchainOperationError ? err : null;
          const msg = sanitizeSecretText(err instanceof Error ? err.message : String(err));
          if (recordId) {
            await prisma.blockchainRecord
              .update({
                where: { id: recordId },
                data: {
                  status: opErr?.failureStatus ?? BlockchainStatus.FAILED,
                  ...(opErr?.details?.transactionHash ? { transactionHash: opErr.details.transactionHash } : {}),
                  failureCode: opErr?.code ?? "BLOCKCHAIN_TX_FAILED",
                  verificationStatus: opErr?.code ?? "TRANSACTION_FAILED",
                  errorMessage: msg,
                },
              })
              .catch(() => undefined);
          }
          const permanentCodes = new Set([
            "WRONG_NETWORK",
            "WRONG_CONTRACT",
            "SIGNER_UNAVAILABLE",
            "EVENT_MISMATCH",
            "INVALID_INPUT",
            "CONFIG_INVALID",
          ]);
          if (opErr && (permanentCodes.has(opErr.code) || opErr.failureStatus === BlockchainStatus.REVERTED)) {
            if (job.data.userId) {
              await dispatchNotification({
                userId: String(job.data.userId),
                type: "BLOCKCHAIN_FAILED",
                category: "BLOCKCHAIN",
                preferenceKey: "blockchainUpdates",
                title: "Blockchain Registration Failed",
                message: `Registration halted [${opErr.code}]: ${msg}`,
                eventKey: `bc-failed-${recordId}`,
              }).catch(() => undefined);
            }
            throw new UnrecoverableError(`Unrecoverable blockchain failure [${opErr.code}]: ${msg}`);
          }
          throw err;
        }
      },
    },
    {
      queueName: QUEUE_NAMES.EMAIL_NOTIFICATIONS,
      concurrency: 4,
      processor: async (
        job: Job<{ to: string; subject: string; text: string; html?: string; notificationId?: string }>
      ) => {
        const res = await sendMail({
          to: job.data.to,
          subject: job.data.subject,
          text: job.data.text,
          html: job.data.html,
        });
        if (job.data.notificationId) {
          await prisma.notification
            .updateMany({
              where: { id: job.data.notificationId },
              data: {
                emailStatus: res.delivered ? "SENT" : "FAILED",
                emailError: res.delivered ? null : res.error || "SMTP delivery failed",
                sentAt: new Date(),
              },
            })
            .catch(() => undefined);
        }
        if (!res.delivered) {
          throw new Error(res.error || "Transient SMTP email delivery failure");
        }
        return res;
      },
    },
  ];

  const recoverStaleProcessingJobs = async () => {
    const staleBefore = new Date(Date.now() - 10 * 60_000);
    const [staleAnalyses, staleForensics] = await Promise.all([
      prisma.analysis
        .updateMany({
          where: {
            status: AnalysisStatus.PROCESSING,
            updatedAt: { lt: staleBefore },
          },
          data: {
            status: AnalysisStatus.FAILED,
            errorMessage: "Interrupted during worker restart; safe to resubmit analysis.",
            completedAt: new Date(),
          },
        })
        .catch(() => ({ count: 0 })),
      prisma.forensicRecord
        .updateMany({
          where: {
            status: AnalysisStatus.PROCESSING,
            updatedAt: { lt: staleBefore },
          },
          data: {
            status: AnalysisStatus.FAILED,
            errorMessage: "Forensic worker interrupted during restart; safe to rerun inspection.",
            completedAt: new Date(),
          },
        })
        .catch(() => ({ count: 0 })),
    ]);
    if (staleAnalyses.count > 0 || staleForensics.count > 0) {
      logger.warn("worker_stale_processing_recovered", {
        staleAnalyses: staleAnalyses.count,
        staleForensics: staleForensics.count,
      });
    }
  };

  try {
    await recoverStaleProcessingJobs();
    for (const spec of workerSpecs) {
      // Dedicated non-shared, non-lazy connection per Worker prevents BullMQ lazyConnect/closed races
      const conn = createRedisClient(`worker:${spec.queueName}`, {
        lazyConnect: false,
        maxRetriesPerRequest: null,
        connectTimeoutMs,
        maxAttempts: options?.maxReconnectAttempts,
      });
      workerConnections.push(conn);

      const worker = new Worker(spec.queueName, spec.processor, {
        connection: conn,
        concurrency: spec.concurrency,
        lockDuration: 240_000,
        stalledInterval: 60_000,
      });
      attachWorkerListeners(worker);
      activeWorkers.push(worker);
    }

    await Promise.all(
      activeWorkers.map(async (worker) => {
        await worker.waitUntilReady();
        attachBlockingConnectionListeners(worker);
      })
    );

    logger.info("bullmq_workers_ready", {
      redis: `${endpoint.host}:${endpoint.port}`,
      workerCount: activeWorkers.length,
      queues: activeWorkers.map((w) => w.name),
    });

    return activeWorkers;
  } catch (err) {
    logger.error("bullmq_workers_ready_failed", {
      redis: `${endpoint.host}:${endpoint.port}`,
      error: err instanceof Error ? err.message : String(err),
    });
    await stopWorkers();
    throw err;
  }
}

export async function stopWorkers(): Promise<void> {
  if (shuttingDownPromise) {
    return shuttingDownPromise;
  }

  shuttingDownPromise = (async () => {
    logger.info("bullmq_workers_stopping", { count: activeWorkers.length });
    const workersToClose = activeWorkers.splice(0, activeWorkers.length);
    await Promise.allSettled(workersToClose.map((w) => w.close()));

    const connectionsToClose = workerConnections.splice(0, workerConnections.length);
    await Promise.allSettled(connectionsToClose.map((c) => closeRedisClient(c)));
    logger.info("bullmq_workers_stopped");
  })().finally(() => {
    shuttingDownPromise = null;
  });

  return shuttingDownPromise;
}

if (require.main === module) {
  let exitTriggered = false;
  const shutdown = async (signal: string) => {
    if (exitTriggered) return;
    exitTriggered = true;
    logger.info("bullmq_workers_signal_received", { signal });
    await stopWorkers();
    await prisma.$disconnect();
    process.exit(0);
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGBREAK", () => void shutdown("SIGBREAK"));

  startWorkers().catch(async (err) => {
    logger.error("bullmq_workers_fatal", {
      error: err instanceof Error ? err.message : String(err),
    });
    await stopWorkers().catch(() => undefined);
    await prisma.$disconnect().catch(() => undefined);
    process.exit(1);
  });
}
