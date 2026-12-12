import { Router, Request, Response, NextFunction } from "express";
import { BlockchainStatus, RoleName } from "@prisma/client";
import { z } from "zod";
import { env } from "../config/env";
import { prisma } from "../db/prisma";
import { hasAnyRole, requireAuth } from "../middleware/auth";
import { AppError } from "../middleware/errorHandler";
import { recordAuditLog } from "../services/auditService";
import {
  getBlockchainHealth,
  registerFingerprintOnChain,
  resolveContractAddress,
  verifyFingerprintOnChain,
} from "../services/blockchainService";

export const blockchainRouter = Router();

const registerSchema = z.object({
  mediaId: z.string().min(1),
});

blockchainRouter.get("/status", requireAuth, async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const health = await getBlockchainHealth();
    res.json(health);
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
        media: { select: { id: true, originalFilename: true, modality: true } },
      },
      orderBy: { createdAt: "desc" },
      take: 100,
    });
    res.json({ records });
  } catch (err) {
    next(err);
  }
});

blockchainRouter.post(
  "/register",
  requireAuth,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { mediaId } = registerSchema.parse(req.body);
      const media = await prisma.media.findUnique({ where: { id: mediaId } });
      if (!media || media.isDeleted) {
        throw new AppError(404, "MEDIA_NOT_FOUND", "Media item not found");
      }

      const isPrivileged = hasAnyRole(req.user!.role, RoleName.ADMIN, RoleName.INVESTIGATOR);
      if (!isPrivileged && media.userId !== req.user!.id) {
        throw new AppError(403, "FORBIDDEN", "Not authorized to register this media item");
      }

      const existingConfirmed = await prisma.blockchainRecord.findFirst({
        where: { sha256Hash: media.sha256Hash, status: BlockchainStatus.CONFIRMED },
      });
      if (existingConfirmed) {
        res.status(200).json({
          record: existingConfirmed,
          alreadyRegistered: true,
          message: "Fingerprint already confirmed on-chain",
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

      try {
        const receipt = await registerFingerprintOnChain({
          sha256Hash: media.sha256Hash,
          modality: media.modality,
          mediaRefId: media.id,
        });

        const confirmed = await prisma.blockchainRecord.update({
          where: { id: pending.id },
          data: {
            transactionHash: receipt.transactionHash,
            blockNumber: receipt.blockNumber,
            blockTimestamp: receipt.blockTimestamp,
            registrarAddress: receipt.registrarAddress,
            contractAddress: receipt.contractAddress,
            chainId: receipt.chainId,
            network: receipt.network,
            status: BlockchainStatus.CONFIRMED,
            verifiedOnChainAt: new Date(),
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
          },
        });

        res.status(201).json({ record: confirmed });
      } catch (chainErr) {
        const errMsg = chainErr instanceof Error ? chainErr.message : String(chainErr);
        await prisma.blockchainRecord.update({
          where: { id: pending.id },
          data: { status: BlockchainStatus.FAILED, errorMessage: errMsg },
        });
        throw new AppError(
          502,
          "BLOCKCHAIN_TX_FAILED",
          "Blockchain registration failed; no fake confirmation recorded",
          errMsg
        );
      }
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

      const [onChain, dbRecord] = await Promise.all([
        verifyFingerprintOnChain(hash),
        prisma.blockchainRecord.findFirst({
          where: { sha256Hash: hash, status: BlockchainStatus.CONFIRMED },
          orderBy: { createdAt: "desc" },
        }),
      ]);

      const mismatchDetected = Boolean(dbRecord && !onChain.exists);

      res.json({
        sha256Hash: hash,
        onChain,
        databaseRecord: dbRecord,
        mismatchDetected,
        note: "On-chain verification confirms that this SHA-256 fingerprint was anchored at the recorded block timestamp. It does not validate original media truthfulness.",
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
      res.json({ record });
    } catch (err) {
      next(err);
    }
  }
);
