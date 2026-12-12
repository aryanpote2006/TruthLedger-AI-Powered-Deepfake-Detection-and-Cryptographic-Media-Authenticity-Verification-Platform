import fs from "fs";
import path from "path";
import crypto from "crypto";
import { Router, Request, Response, NextFunction } from "express";
import multer from "multer";
import { RoleName, VerificationStatus } from "@prisma/client";
import { z } from "zod";
import { env } from "../config/env";
import { prisma } from "../db/prisma";
import { hasAnyRole, requireAuth } from "../middleware/auth";
import { AppError } from "../middleware/errorHandler";
import { recordAuditLog } from "../services/auditService";
import { sha256FileStream } from "../utils/crypto";

export const verificationRouter = Router();

const tempStorage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    const dir = path.join(env.tempProcessingDir, "hash_check");
    fs.mkdirSync(dir, { recursive: true });
    cb(null, dir);
  },
  filename: (_req, file, cb) => {
    cb(null, `${crypto.randomUUID()}${path.extname(file.originalname).slice(0, 12)}`);
  },
});

const tempUpload = multer({
  storage: tempStorage,
  limits: { fileSize: 250 * 1024 * 1024, files: 1 },
});

const shaRegex = /^[0-9a-f]{64}$/i;

verificationRouter.post(
  "/hash",
  requireAuth,
  tempUpload.single("file"),
  async (req: Request, res: Response, next: NextFunction) => {
    const tempPath = req.file?.path;
    try {
      const { mediaId, markTrustedReference, label } = z
        .object({
          mediaId: z.string().optional(),
          markTrustedReference: z.union([z.boolean(), z.string()]).optional(),
          label: z.string().max(150).optional(),
        })
        .parse(req.body || {});

      const isTrusted = markTrustedReference === true || markTrustedReference === "true";
      let computedSha256: string;
      let fileSizeBytes: number;
      let targetMediaId: string | null = null;

      if (req.file && tempPath) {
        computedSha256 = await sha256FileStream(tempPath);
        fileSizeBytes = req.file.size;
      } else if (mediaId) {
        const media = await prisma.media.findUnique({ where: { id: mediaId } });
        if (!media || media.isDeleted) {
          throw new AppError(404, "MEDIA_NOT_FOUND", "Media item not found");
        }
        const isPrivileged = hasAnyRole(req.user!.role, RoleName.ADMIN, RoleName.INVESTIGATOR);
        if (!isPrivileged && media.userId !== req.user!.id) {
          throw new AppError(403, "FORBIDDEN", "Not authorized to hash this media item");
        }
        if (!fs.existsSync(media.storagePath)) {
          throw new AppError(404, "FILE_MISSING", "Evidence file missing from storage");
        }
        computedSha256 = await sha256FileStream(media.storagePath);
        fileSizeBytes = Number(media.fileSizeBytes);
        targetMediaId = media.id;
      } else {
        throw new AppError(400, "MISSING_INPUT", "Provide either multipart 'file' or 'mediaId'");
      }

      const existingMatches = await prisma.mediaHash.findMany({
        where: { sha256Hash: computedSha256 },
        orderBy: { createdAt: "asc" },
        take: 10,
      });

      const createdHash = await prisma.mediaHash.create({
        data: {
          mediaId: targetMediaId,
          userId: req.user!.id,
          sha256Hash: computedSha256,
          fileSizeBytes: BigInt(fileSizeBytes),
          isTrustedReference: isTrusted,
          label: label || req.file?.originalname || null,
        },
      });

      await recordAuditLog({
        actorUserId: req.user!.id,
        action: "CRYPTO_HASH_GENERATED",
        resourceType: "MediaHash",
        resourceId: createdHash.id,
        correlationId: req.correlationId,
        ipAddress: req.ip,
        details: { sha256Hash: computedSha256, existingMatches: existingMatches.length },
      });

      res.status(201).json({
        hashRecord: { ...createdHash, fileSizeBytes: Number(createdHash.fileSizeBytes || 0) },
        sha256Hash: computedSha256,
        algorithm: "SHA-256",
        duplicateCount: existingMatches.length,
        note: "A SHA-256 hash uniquely identifies exact file byte content. Matching hashes prove identical bytes, not that the original file was unmanipulated when created.",
      });
    } catch (err) {
      next(err);
    } finally {
      if (tempPath && fs.existsSync(tempPath)) {
        await fs.promises.unlink(tempPath).catch(() => undefined);
      }
    }
  }
);

verificationRouter.post(
  "/compare",
  requireAuth,
  tempUpload.single("file"),
  async (req: Request, res: Response, next: NextFunction) => {
    const tempPath = req.file?.path;
    try {
      const parsed = z
        .object({
          submittedSha256: z.string().optional(),
          referenceSha256: z.string().optional(),
          mediaId: z.string().optional(),
          referenceMediaId: z.string().optional(),
        })
        .parse(req.body || {});

      let submittedSha = parsed.submittedSha256?.trim().toLowerCase();
      let mediaId = parsed.mediaId;

      if (req.file && tempPath) {
        submittedSha = await sha256FileStream(tempPath);
      } else if (!submittedSha && mediaId) {
        const media = await prisma.media.findUnique({ where: { id: mediaId } });
        if (!media || media.isDeleted) {
          throw new AppError(404, "MEDIA_NOT_FOUND", "Submitted media not found");
        }
        submittedSha = media.sha256Hash.toLowerCase();
      }

      if (!submittedSha || !shaRegex.test(submittedSha)) {
        throw new AppError(
          400,
          "INVALID_SHA256",
          "Submitted SHA-256 must be a valid 64-character hexadecimal digest"
        );
      }

      let referenceSha = parsed.referenceSha256?.trim().toLowerCase();
      if (!referenceSha && parsed.referenceMediaId) {
        const refMedia = await prisma.media.findUnique({ where: { id: parsed.referenceMediaId } });
        if (!refMedia) {
          throw new AppError(404, "REFERENCE_MEDIA_NOT_FOUND", "Reference media not found");
        }
        referenceSha = refMedia.sha256Hash.toLowerCase();
      }

      if (referenceSha && !shaRegex.test(referenceSha)) {
        throw new AppError(
          400,
          "INVALID_REFERENCE_SHA256",
          "Reference SHA-256 must be a valid 64-character hexadecimal digest"
        );
      }

      let status: VerificationStatus;
      let matched = false;
      let notes: string;

      if (referenceSha) {
        matched = crypto.timingSafeEqual(
          Buffer.from(submittedSha, "hex"),
          Buffer.from(referenceSha, "hex")
        );
        status = matched ? VerificationStatus.MATCHED : VerificationStatus.MISMATCH;
        notes = matched
          ? "Submitted file digest matches reference SHA-256 byte-for-byte."
          : "Content modification detected: SHA-256 digest differs from reference.";
      } else {
        const knownRef = await prisma.mediaHash.findFirst({
          where: { sha256Hash: submittedSha },
          orderBy: { createdAt: "asc" },
        });
        if (knownRef) {
          matched = true;
          referenceSha = knownRef.sha256Hash;
          status = VerificationStatus.MATCHED;
          notes = "Digest matches an existing TruthLedger SHA-256 record.";
        } else {
          status = VerificationStatus.NOT_FOUND;
          notes = "No matching SHA-256 fingerprint exists in TruthLedger records.";
        }
      }

      const verification = await prisma.verification.create({
        data: {
          userId: req.user!.id,
          mediaId: mediaId || null,
          submittedSha256: submittedSha,
          referenceSha256: referenceSha || null,
          matched,
          status,
          notes,
        },
      });

      await recordAuditLog({
        actorUserId: req.user!.id,
        action: "CRYPTO_VERIFICATION_COMPARED",
        resourceType: "Verification",
        resourceId: verification.id,
        correlationId: req.correlationId,
        ipAddress: req.ip,
        details: { status, matched },
      });

      res.status(201).json({ verification });
    } catch (err) {
      next(err);
    } finally {
      if (tempPath && fs.existsSync(tempPath)) {
        await fs.promises.unlink(tempPath).catch(() => undefined);
      }
    }
  }
);

verificationRouter.get("/history", requireAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const isPrivileged = hasAnyRole(req.user!.role, RoleName.ADMIN, RoleName.INVESTIGATOR);
    const items = await prisma.verification.findMany({
      where: isPrivileged ? {} : { userId: req.user!.id },
      include: {
        media: { select: { id: true, originalFilename: true, modality: true } },
      },
      orderBy: { createdAt: "desc" },
      take: 100,
    });
    res.json({ verifications: items });
  } catch (err) {
    next(err);
  }
});

verificationRouter.get("/:id", requireAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const item = await prisma.verification.findUnique({
      where: { id: String(req.params.id) },
      include: { media: { select: { id: true, originalFilename: true, modality: true } } },
    });
    if (!item) {
      throw new AppError(404, "VERIFICATION_NOT_FOUND", "Verification record not found");
    }
    const isPrivileged = hasAnyRole(req.user!.role, RoleName.ADMIN, RoleName.INVESTIGATOR);
    if (!isPrivileged && item.userId !== req.user!.id) {
      throw new AppError(403, "FORBIDDEN", "Access denied");
    }
    res.json({ verification: item });
  } catch (err) {
    next(err);
  }
});
