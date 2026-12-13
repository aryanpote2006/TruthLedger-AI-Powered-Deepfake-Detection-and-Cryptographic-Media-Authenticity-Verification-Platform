import { Router, Request, Response, NextFunction } from "express";
import { BlockchainStatus, RoleName } from "@prisma/client";
import { z } from "zod";
import { env } from "../config/env";
import { prisma } from "../db/prisma";
import { hasAnyRole, requireAuth, requireRoles } from "../middleware/auth";
import { AppError } from "../middleware/errorHandler";
import { blockchainRateLimiter } from "../middleware/rateLimit";
import { recordAuditLog } from "../services/auditService";
import { reconcileBlockchainRecords } from "../services/blockchainReconciliation";
import {
  BlockchainOperationError,
  getBlockchainHealth,
  getNetworkClassification,
  registerFingerprintOnChain,
  resolveContractAddress,
  verifyFingerprintOnChain,
  verifyTransactionByHash,
} from "../services/blockchainService";
import { sanitizeSecretText } from "../services/blockchainSigner";
import { dispatchNotification } from "../services/notificationService";
import { ensureQueuesReady, QUEUE_NAMES } from "../services/queueService";

export const blockchainRouter = Router();

const registerSchema = z.object({
  mediaId: z.string().min(1),
  async: z.boolean().optional(),
});

const verifyBodySchema = z.object({
  mediaId: z.string().min(1).optional(),
  sha256Hash: z.string().min(1).optional(),
  transactionHash: z.string().min(1).optional(),
});

const pendingUserRegistrations = new Map<string, Promise<void>>();

const sanitizeChainMediaRef = <T extends { mediaRefId?: string | null } | null>(
  obj: T,
  canSeeOwnerRef: boolean
): T => {
  if (!obj || canSeeOwnerRef) return obj;
  return { ...obj, mediaRefId: null };
};

async function resolveEvidenceMediaId(evidenceOrMediaId: string): Promise<string> {
  const directMedia = await prisma.media.findUnique({ where: { id: evidenceOrMediaId }, select: { id: true } });
  if (directMedia) return directMedia.id;
  const ev = await prisma.evidence.findUnique({ where: { id: evidenceOrMediaId }, select: { mediaId: true } });
  if (ev) return ev.mediaId;
  return evidenceOrMediaId;
}

blockchainRouter.get("/status", requireAuth, async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const health = await getBlockchainHealth();
    res.json(health);
  } catch (err) {
    next(err);
  }
});

blockchainRouter.get("/network", requireAuth, async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const [health, counts] = await Promise.all([
      getBlockchainHealth(),
      prisma.blockchainRecord.groupBy({ by: ["status"], _count: { _all: true } }),
    ]);
    res.json({
      ...health,
      countsByStatus: counts.map((c) => ({ status: c.status, count: c._count._all })),
    });
  } catch (err) {
    next(err);
  }
});

blockchainRouter.get("/records", requireAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const isPrivileged = hasAnyRole(req.user!.role, RoleName.ADMIN, RoleName.INVESTIGATOR);
    const records = await prisma.blockchainRecord.findMany({
      where: isPrivileged ? {} : { userId: req.user!.id },
      include: {
        media: { select: { id: true, originalFilename: true, modality: true, sha256Hash: true } },
      },
      orderBy: { createdAt: "desc" },
      take: 100,
    });
    res.json({ records });
  } catch (err) {
    next(err);
  }
});

blockchainRouter.get(
  "/records/:evidenceId",
  requireAuth,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const targetMediaId = await resolveEvidenceMediaId(String(req.params.evidenceId));
      const media = await prisma.media.findUnique({ where: { id: targetMediaId } });
      if (!media || media.isDeleted) {
        throw new AppError(404, "MEDIA_NOT_FOUND", "Evidence media item not found");
      }
      const isPrivileged = hasAnyRole(req.user!.role, RoleName.ADMIN, RoleName.INVESTIGATOR);
      if (!isPrivileged && media.userId !== req.user!.id) {
        throw new AppError(403, "FORBIDDEN", "Not authorized to access blockchain records for this evidence");
      }
      const records = await prisma.blockchainRecord.findMany({
        where: { mediaId: media.id },
        orderBy: { createdAt: "desc" },
      });
      res.json({
        mediaId: media.id,
        sha256Hash: media.sha256Hash,
        latestRecord: records[0] ?? null,
        records,
        networkInfo: getNetworkClassification(),
      });
    } catch (err) {
      next(err);
    }
  }
);

blockchainRouter.get(
  "/history/:evidenceId",
  requireAuth,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const targetMediaId = await resolveEvidenceMediaId(String(req.params.evidenceId));
      const media = await prisma.media.findUnique({ where: { id: targetMediaId } });
      if (!media || media.isDeleted) {
        throw new AppError(404, "MEDIA_NOT_FOUND", "Evidence media item not found");
      }
      const isPrivileged = hasAnyRole(req.user!.role, RoleName.ADMIN, RoleName.INVESTIGATOR);
      if (!isPrivileged && media.userId !== req.user!.id) {
        throw new AppError(403, "FORBIDDEN", "Not authorized to inspect blockchain history for this evidence");
      }
      const history = await prisma.blockchainRecord.findMany({
        where: isPrivileged
          ? { OR: [{ mediaId: media.id }, { sha256Hash: media.sha256Hash }] }
          : { mediaId: media.id, userId: req.user!.id },
        orderBy: { createdAt: "desc" },
      });
      res.json({
        mediaId: media.id,
        sha256Hash: media.sha256Hash,
        history,
      });
    } catch (err) {
      next(err);
    }
  }
);

blockchainRouter.post(
  "/register",
  requireAuth,
  blockchainRateLimiter,
  async (req: Request, res: Response, next: NextFunction) => {
    const lockHolder: { release?: () => void } = {};
    const lockKey = `${req.user!.id}:${String(req.body?.mediaId || "")}`;
    try {
      const priorLock = pendingUserRegistrations.get(lockKey);
      if (priorLock) {
        await priorLock.catch(() => undefined);
      }
      const nextLock = new Promise<void>((resolve) => {
        lockHolder.release = resolve;
      });
      pendingUserRegistrations.set(lockKey, nextLock);

      const { mediaId, async: useAsyncQueue } = registerSchema.parse(req.body);
      const media = await prisma.media.findUnique({ where: { id: mediaId } });
      if (!media || media.isDeleted) {
        throw new AppError(404, "MEDIA_NOT_FOUND", "Media item not found");
      }

      const isPrivileged = hasAnyRole(req.user!.role, RoleName.ADMIN, RoleName.INVESTIGATOR);
      if (!isPrivileged && media.userId !== req.user!.id) {
        throw new AppError(403, "FORBIDDEN", "Not authorized to register this media item");
      }

      // Idempotent duplicate check scoped to caller's records (never leaks cross-tenant records)
      const existingActiveOrConfirmed = await prisma.blockchainRecord.findFirst({
        where: {
          sha256Hash: media.sha256Hash,
          ...(isPrivileged ? {} : { userId: req.user!.id }),
          status: {
            in: [
              BlockchainStatus.CONFIRMED,
              BlockchainStatus.PENDING,
              BlockchainStatus.SUBMITTED,
              BlockchainStatus.CONFIRMING,
            ],
          },
        },
        orderBy: { createdAt: "desc" },
      });

      if (existingActiveOrConfirmed) {
        if (existingActiveOrConfirmed.status === BlockchainStatus.CONFIRMED) {
          res.status(200).json({
            record: existingActiveOrConfirmed,
            alreadyRegistered: true,
            message: "Fingerprint already confirmed on-chain",
          });
          return;
        }
        res.status(202).json({
          record: existingActiveOrConfirmed,
          alreadyPending: true,
          message: "Blockchain registration is already pending confirmation.",
        });
        return;
      }

      const contractAddress = resolveContractAddress() || "unconfigured";
      const pending = await prisma.blockchainRecord.create({
        data: {
          mediaId: media.id,
          userId: req.user!.id,
          sha256Hash: media.sha256Hash,
          network: env.blockchainNetwork,
          chainId: env.blockchainChainId,
          contractAddress,
          status: BlockchainStatus.PENDING,
        },
      });

      if (useAsyncQueue) {
        try {
          const queues = await ensureQueuesReady();
          const job = await queues[QUEUE_NAMES.BLOCKCHAIN_REGISTRATION].add(
            "register-fingerprint",
            {
              recordId: pending.id,
              sha256Hash: media.sha256Hash,
              modality: media.modality,
              mediaId: media.id,
              userId: req.user!.id,
            },
            { jobId: `blockchain-reg-${pending.id}` }
          );
          await dispatchNotification({
            userId: req.user!.id,
            type: "BLOCKCHAIN_SUBMITTED",
            category: "BLOCKCHAIN",
            preferenceKey: "blockchainUpdates",
            title: `Blockchain Anchor Queued: ${media.originalFilename}`,
            message: `SHA-256 registration queued for ${env.blockchainNetwork} (Chain ${env.blockchainChainId}).`,
            eventKey: `bc-queued-${pending.id}`,
            metadata: { recordId: pending.id, mediaId: media.id, sha256Hash: media.sha256Hash },
            emailTemplate: {
              kind: "blockchain_update",
              filename: media.originalFilename,
              sha256Hash: media.sha256Hash,
              status: "SUBMITTED",
              network: env.blockchainNetwork,
              chainId: env.blockchainChainId,
            },
          }).catch(() => undefined);
          res.status(202).json({
            record: pending,
            queued: true,
            jobId: String(job.id),
            message: "Blockchain registration queued cleanly.",
          });
          return;
        } catch (qErr) {
          const msg = sanitizeSecretText(qErr instanceof Error ? qErr.message : String(qErr));
          await prisma.blockchainRecord.update({
            where: { id: pending.id },
            data: { status: BlockchainStatus.FAILED, failureCode: "QUEUE_UNAVAILABLE", errorMessage: msg },
          });
          throw new AppError(503, "QUEUE_UNAVAILABLE", "Blockchain registration queue is unavailable", msg);
        }
      }

      try {
        const receipt = await registerFingerprintOnChain({
          sha256Hash: media.sha256Hash,
          modality: media.modality,
          mediaRefId: media.id,
          onStatusUpdate: async (u) => {
            await prisma.blockchainRecord.update({
              where: { id: pending.id },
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
        const confirmed = await prisma.blockchainRecord.update({
          where: { id: pending.id },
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

        await recordAuditLog({
          actorUserId: req.user!.id,
          action: "BLOCKCHAIN_FINGERPRINT_REGISTERED",
          resourceType: "BlockchainRecord",
          resourceId: confirmed.id,
          correlationId: req.correlationId,
          ipAddress: req.ip,
          details: {
            sha256Hash: media.sha256Hash,
            transactionHash: receipt.transactionHash,
            blockNumber: receipt.blockNumber,
            blockHash: receipt.blockHash,
            eventVerified: receipt.eventVerified,
          },
        });

        await dispatchNotification({
          userId: req.user!.id,
          type: "BLOCKCHAIN_CONFIRMED",
          category: "BLOCKCHAIN",
          preferenceKey: "blockchainUpdates",
          title: `Blockchain Confirmed: ${media.originalFilename}`,
          message: `SHA-256 anchored on ${receipt.network} at block #${receipt.blockNumber}.`,
          eventKey: `bc-confirmed-${confirmed.id}`,
          metadata: {
            recordId: confirmed.id,
            mediaId: media.id,
            transactionHash: receipt.transactionHash,
            blockNumber: receipt.blockNumber,
          },
          emailTemplate: {
            kind: "blockchain_update",
            filename: media.originalFilename,
            sha256Hash: media.sha256Hash,
            status: "CONFIRMED",
            network: receipt.network,
            chainId: receipt.chainId,
            transactionHash: receipt.transactionHash,
          },
        }).catch(() => undefined);

        res.status(201).json({ record: confirmed, networkInfo: getNetworkClassification(receipt.chainId) });
      } catch (chainErr) {
        const opErr = chainErr instanceof BlockchainOperationError ? chainErr : null;
        const errMsg = sanitizeSecretText(chainErr instanceof Error ? chainErr.message : String(chainErr));
        const newStatus = opErr?.failureStatus ?? BlockchainStatus.FAILED;
        const updatedFail = await prisma.blockchainRecord.update({
          where: { id: pending.id },
          data: {
            status: newStatus,
            ...(opErr?.details?.transactionHash ? { transactionHash: opErr.details.transactionHash } : {}),
            ...(opErr?.details?.blockNumber != null ? { blockNumber: opErr.details.blockNumber } : {}),
            ...(opErr?.details?.blockHash ? { blockHash: opErr.details.blockHash } : {}),
            ...(opErr?.details?.gasUsed ? { gasUsed: opErr.details.gasUsed } : {}),
            failureCode: opErr?.code ?? "TRANSACTION_FAILED",
            verificationStatus: opErr?.code ?? "TRANSACTION_FAILED",
            errorMessage: errMsg,
            eventVerified: false,
          },
        });

        await recordAuditLog({
          actorUserId: req.user!.id,
          action: "BLOCKCHAIN_FINGERPRINT_FAILED",
          resourceType: "BlockchainRecord",
          resourceId: updatedFail.id,
          status: "FAILURE",
          correlationId: req.correlationId,
          ipAddress: req.ip,
          details: {
            sha256Hash: media.sha256Hash,
            code: opErr?.code ?? "BLOCKCHAIN_TX_FAILED",
          },
        });

        await dispatchNotification({
          userId: req.user!.id,
          type: opErr?.code === "TRANSACTION_PENDING" ? "BLOCKCHAIN_SUBMITTED" : "BLOCKCHAIN_FAILED",
          category: "BLOCKCHAIN",
          preferenceKey: "blockchainUpdates",
          title:
            opErr?.code === "TRANSACTION_PENDING"
              ? `Blockchain Pending: ${media.originalFilename}`
              : `Blockchain Registration Failed: ${media.originalFilename}`,
          message: errMsg || "Blockchain registration status update.",
          eventKey: `bc-fail-${updatedFail.id}`,
          metadata: { recordId: updatedFail.id, status: updatedFail.status },
          emailTemplate: {
            kind: "blockchain_update",
            filename: media.originalFilename,
            sha256Hash: media.sha256Hash,
            status: updatedFail.status,
            network: env.blockchainNetwork,
            chainId: env.blockchainChainId,
            transactionHash: updatedFail.transactionHash,
            reason: errMsg,
          },
        }).catch(() => undefined);

        if (opErr?.code === "TRANSACTION_PENDING") {
          res.status(202).json({
            record: updatedFail,
            pendingConfirmation: true,
            message: "Blockchain registration is pending confirmation.",
          });
          return;
        }

        throw new AppError(
          opErr?.httpStatus ?? 502,
          opErr?.code ?? "BLOCKCHAIN_TX_FAILED",
          errMsg || "Blockchain registration failed; no fake confirmation recorded",
          { recordId: updatedFail.id, status: updatedFail.status }
        );
      }
    } catch (err) {
      next(err);
    } finally {
      lockHolder.release?.();
      pendingUserRegistrations.delete(lockKey);
    }
  }
);

blockchainRouter.post(
  "/verify",
  requireAuth,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = verifyBodySchema.parse(req.body || {});
      if (!body.mediaId && !body.sha256Hash && !body.transactionHash) {
        throw new AppError(400, "MISSING_INPUT", "Provide 'mediaId', 'sha256Hash', or 'transactionHash'");
      }

      const isPrivileged = hasAnyRole(req.user!.role, RoleName.ADMIN, RoleName.INVESTIGATOR);
      let authoritativeSha: string | null = body.sha256Hash
        ? body.sha256Hash.toLowerCase().replace(/^0x/, "").trim()
        : null;
      let ownedMediaId: string | null = null;

      if (body.mediaId) {
        const media = await prisma.media.findUnique({ where: { id: body.mediaId } });
        if (!media || media.isDeleted) {
          throw new AppError(404, "MEDIA_NOT_FOUND", "Media item not found");
        }
        if (!isPrivileged && media.userId !== req.user!.id) {
          throw new AppError(403, "FORBIDDEN", "Not authorized to verify this media item");
        }
        // Always treat DB sha256Hash as authoritative reference for the media item
        ownedMediaId = media.id;
        authoritativeSha = media.sha256Hash;
      }

      if (authoritativeSha && !/^[0-9a-f]{64}$/.test(authoritativeSha)) {
        throw new AppError(400, "INVALID_SHA256", "Hash must be 64 hexadecimal characters");
      }

      const txVerification = body.transactionHash
        ? await verifyTransactionByHash({
            txHash: body.transactionHash,
            expectedSha256: authoritativeSha,
          })
        : null;

      const chainVerification = authoritativeSha
        ? await verifyFingerprintOnChain(authoritativeSha, body.mediaId ? body.sha256Hash : null)
        : null;

      const dbRecord = authoritativeSha
        ? await prisma.blockchainRecord.findFirst({
            where: {
              sha256Hash: authoritativeSha,
              ...(isPrivileged ? {} : { userId: req.user!.id }),
            },
            orderBy: { createdAt: "desc" },
          })
        : null;

      const outcome = txVerification
        ? txVerification.outcome
        : chainVerification!.outcome;

      if (dbRecord && chainVerification && chainVerification.outcome === "REGISTERED_AND_VERIFIED") {
        await prisma.blockchainRecord.update({
          where: { id: dbRecord.id },
          data: { lastVerifiedAt: new Date(), verificationStatus: chainVerification.outcome },
        });
      }

      await recordAuditLog({
        actorUserId: req.user!.id,
        action: "BLOCKCHAIN_FINGERPRINT_VERIFIED",
        resourceType: "BlockchainRecord",
        resourceId: dbRecord?.id ?? ownedMediaId ?? null,
        correlationId: req.correlationId,
        ipAddress: req.ip,
        details: { outcome, sha256Hash: authoritativeSha, transactionHash: body.transactionHash },
      });

      res.json({
        outcome,
        sha256Hash: authoritativeSha,
        onChain: sanitizeChainMediaRef(chainVerification, Boolean(isPrivileged || dbRecord || ownedMediaId)),
        transactionInspection: txVerification,
        databaseRecord: dbRecord,
        mismatchDetected: outcome === "FINGERPRINT_MISMATCH" || outcome === "EVENT_MISMATCH" || Boolean(dbRecord?.status === BlockchainStatus.CONFIRMED && chainVerification && !chainVerification.exists),
        note: "Blockchain registration demonstrates that a particular cryptographic fingerprint was recorded on the specified blockchain network. It does not establish that the media is genuine, truthful, or free from manipulation.",
      });
    } catch (err) {
      next(err);
    }
  }
);

blockchainRouter.get(
  "/verify/:hash",
  requireAuth,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const hash = String(req.params.hash).toLowerCase().replace(/^0x/, "").trim();
      if (!/^[0-9a-f]{64}$/.test(hash)) {
        throw new AppError(400, "INVALID_SHA256", "Hash must be 64 hex characters");
      }

      const isPrivileged = hasAnyRole(req.user!.role, RoleName.ADMIN, RoleName.INVESTIGATOR);
      const [onChain, dbRecord] = await Promise.all([
        verifyFingerprintOnChain(hash),
        prisma.blockchainRecord.findFirst({
          where: {
            sha256Hash: hash,
            status: BlockchainStatus.CONFIRMED,
            ...(isPrivileged ? {} : { userId: req.user!.id }),
          },
          orderBy: { createdAt: "desc" },
        }),
      ]);

      const mismatchDetected = Boolean(dbRecord && !onChain.exists && onChain.outcome === "NOT_REGISTERED");

      await recordAuditLog({
        actorUserId: req.user!.id,
        action: "BLOCKCHAIN_VERIFICATION_REQUESTED",
        resourceType: "BlockchainRecord",
        resourceId: dbRecord?.id ?? null,
        correlationId: req.correlationId,
        ipAddress: req.ip,
        details: { sha256Hash: hash, outcome: onChain.outcome, mismatchDetected },
      });

      res.json({
        outcome: onChain.outcome,
        sha256Hash: hash,
        onChain: sanitizeChainMediaRef(onChain, Boolean(isPrivileged || dbRecord)),
        databaseRecord: dbRecord,
        mismatchDetected,
        note: "Blockchain registration demonstrates that a particular cryptographic fingerprint was recorded on the specified blockchain network. It does not establish that the media is genuine, truthful, or free from manipulation.",
      });
    } catch (err) {
      next(err);
    }
  }
);

blockchainRouter.get(
  "/transactions/:txHash",
  requireAuth,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const txHash = String(req.params.txHash).trim();
      const dbRecord = await prisma.blockchainRecord.findFirst({
        where: { transactionHash: txHash },
        include: { media: { select: { id: true, originalFilename: true, modality: true, sha256Hash: true } } },
      });
      const isPrivileged = hasAnyRole(req.user!.role, RoleName.ADMIN, RoleName.INVESTIGATOR);
      if (dbRecord && !isPrivileged && dbRecord.userId !== req.user!.id) {
        throw new AppError(403, "FORBIDDEN", "Not authorized to inspect this blockchain transaction");
      }
      if (!dbRecord && !isPrivileged) {
        throw new AppError(404, "BLOCKCHAIN_RECORD_NOT_FOUND", "Blockchain transaction record not found for current user");
      }

      const onChain = await verifyTransactionByHash({
        txHash,
        expectedSha256: dbRecord?.sha256Hash ?? null,
        expectedContractAddress: dbRecord?.contractAddress !== "unconfigured" ? dbRecord?.contractAddress : null,
      });

      res.json({
        outcome: onChain.outcome,
        onChain,
        databaseRecord: dbRecord,
      });
    } catch (err) {
      next(err);
    }
  }
);

blockchainRouter.get(
  "/transaction/:id",
  requireAuth,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const param = String(req.params.id);
      const record = await prisma.blockchainRecord.findFirst({
        where: param.startsWith("0x") ? { transactionHash: param } : { id: param },
        include: {
          media: { select: { id: true, originalFilename: true, modality: true, sha256Hash: true } },
        },
      });
      if (!record) {
        throw new AppError(404, "BLOCKCHAIN_RECORD_NOT_FOUND", "Blockchain record not found");
      }
      const isPrivileged = hasAnyRole(req.user!.role, RoleName.ADMIN, RoleName.INVESTIGATOR);
      if (!isPrivileged && record.userId !== req.user!.id) {
        throw new AppError(403, "FORBIDDEN", "Not authorized to inspect this record");
      }
      const onChain = record.transactionHash
        ? await verifyTransactionByHash({
            txHash: record.transactionHash,
            expectedSha256: record.sha256Hash,
            expectedContractAddress: record.contractAddress !== "unconfigured" ? record.contractAddress : null,
          })
        : null;
      res.json({ record, onChainVerification: onChain });
    } catch (err) {
      next(err);
    }
  }
);

blockchainRouter.post(
  "/reconcile",
  requireAuth,
  requireRoles(RoleName.ADMIN, RoleName.INVESTIGATOR),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const summary = await reconcileBlockchainRecords(req.user!.id);
      res.json({ summary });
    } catch (err) {
      next(err);
    }
  }
);
