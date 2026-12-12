import crypto from "crypto";
import fs from "fs";
import path from "path";
import { Router, Request, Response, NextFunction } from "express";
import multer from "multer";
import { MediaModality, Prisma, RoleName } from "@prisma/client";
import { env } from "../config/env";
import { prisma } from "../db/prisma";
import { hasAnyRole, requireAuth } from "../middleware/auth";
import { AppError } from "../middleware/errorHandler";
import { uploadRateLimiter } from "../middleware/rateLimit";
import { recordAuditLog } from "../services/auditService";
import { sha256FileStream } from "../utils/crypto";
import { detectMagicSignature } from "../utils/magicBytes";

export const mediaRouter = Router();

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    const dir = path.join(env.mediaStorageDir, "evidence");
    fs.mkdirSync(dir, { recursive: true });
    cb(null, dir);
  },
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase().slice(0, 12).replace(/[^a-z0-9.]/g, "");
    cb(null, `${crypto.randomUUID()}${ext}`);
  },
});

const upload = multer({
  storage,
  limits: {
    fileSize: 250 * 1024 * 1024, // 250 MB ceiling (video)
    files: 1,
  },
});

function serializeMedia(m: {
  id: string;
  userId: string;
  originalFilename: string;
  modality: MediaModality;
  detectedMime: string;
  claimedExtension: string | null;
  fileSizeBytes: bigint;
  sha256Hash: string;
  forensicsJson: unknown;
  metadataInconsistencies: unknown;
  createdAt: Date;
}) {
  return {
    id: m.id,
    userId: m.userId,
    originalFilename: m.originalFilename,
    modality: m.modality,
    detectedMime: m.detectedMime,
    claimedExtension: m.claimedExtension,
    fileSizeBytes: Number(m.fileSizeBytes),
    sha256Hash: m.sha256Hash,
    forensics: m.forensicsJson,
    metadataInconsistencies: m.metadataInconsistencies,
    createdAt: m.createdAt,
  };
}

mediaRouter.post(
  "/upload",
  requireAuth,
  uploadRateLimiter,
  upload.single("file"),
  async (req: Request, res: Response, next: NextFunction) => {
    const uploadedPath = req.file?.path;
    try {
      if (!req.file || !uploadedPath) {
        throw new AppError(400, "NO_FILE", "Multipart 'file' field is required");
      }

      const sig = await detectMagicSignature(uploadedPath, req.file.originalname);
      if (!sig.valid || !sig.modality) {
        await fs.promises.unlink(uploadedPath).catch(() => undefined);
        throw new AppError(
          415,
          "UNSUPPORTED_MEDIA_SIGNATURE",
          sig.reason || "Unsupported or invalid media file contents"
        );
      }

      // Per-modality size checks
      const size = req.file.size;
      if (sig.modality === MediaModality.IMAGE && size > 25 * 1024 * 1024) {
        await fs.promises.unlink(uploadedPath).catch(() => undefined);
        throw new AppError(413, "IMAGE_TOO_LARGE", "Image exceeds 25 MB limit");
      }
      if (sig.modality === MediaModality.AUDIO && size > 50 * 1024 * 1024) {
        await fs.promises.unlink(uploadedPath).catch(() => undefined);
        throw new AppError(413, "AUDIO_TOO_LARGE", "Audio exceeds 50 MB limit");
      }

      const sha256Hash = await sha256FileStream(uploadedPath);
      const claimedExtension = path.extname(req.file.originalname).toLowerCase() || null;

      const inconsistencies: Array<{ code: string; severity: string; message: string }> = [];
      if (sig.extensionMismatch) {
        inconsistencies.push({
          code: "EXTENSION_MIME_MISMATCH",
          severity: "MEDIUM",
          message: `Magic-byte type (${sig.detectedMime}) differs from filename extension (${claimedExtension ?? "none"}).`,
        });
      }

      const stat = await fs.promises.stat(uploadedPath);
      const basicForensics = {
        fileName: path.basename(req.file.originalname),
        detectedMime: sig.detectedMime,
        claimedExtension,
        fileSizeBytes: size,
        uploadedAtUtc: new Date().toISOString(),
        fsCreatedAt: stat.birthtime.toISOString(),
        fsModifiedAt: stat.mtime.toISOString(),
      };

      const media = await prisma.$transaction(async (tx) => {
        const created = await tx.media.create({
          data: {
            userId: req.user!.id,
            originalFilename: path.basename(req.file!.originalname),
            storagePath: uploadedPath,
            modality: sig.modality!,
            detectedMime: sig.detectedMime,
            claimedExtension,
            fileSizeBytes: BigInt(size),
            sha256Hash,
            forensicsJson: basicForensics,
            metadataInconsistencies: inconsistencies as Prisma.InputJsonValue,
          },
        });
        await tx.mediaHash.create({
          data: {
            mediaId: created.id,
            userId: req.user!.id,
            sha256Hash,
            fileSizeBytes: BigInt(size),
            isTrustedReference: false,
            label: created.originalFilename,
          },
        });
        return created;
      });

      await recordAuditLog({
        actorUserId: req.user!.id,
        action: "MEDIA_UPLOADED",
        resourceType: "Media",
        resourceId: media.id,
        correlationId: req.correlationId,
        ipAddress: req.ip,
        details: { modality: media.modality, sha256Hash, size },
      });

      res.status(201).json({ media: serializeMedia(media) });
    } catch (err) {
      if (uploadedPath && fs.existsSync(uploadedPath)) {
        await fs.promises.unlink(uploadedPath).catch(() => undefined);
      }
      next(err);
    }
  }
);

mediaRouter.get("/", requireAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const isPrivileged = hasAnyRole(req.user!.role, RoleName.ADMIN, RoleName.INVESTIGATOR);
    const modalityParam = req.query.modality ? String(req.query.modality).toUpperCase() : undefined;
    const where: Prisma.MediaWhereInput = {
      isDeleted: false,
      ...(isPrivileged ? {} : { userId: req.user!.id }),
      ...(modalityParam && ["IMAGE", "VIDEO", "AUDIO"].includes(modalityParam)
        ? { modality: modalityParam as MediaModality }
        : {}),
    };

    const items = await prisma.media.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: 100,
    });

    res.json({ media: items.map(serializeMedia) });
  } catch (err) {
    next(err);
  }
});

mediaRouter.get("/:id", requireAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const item = await prisma.media.findUnique({
      where: { id: String(req.params.id) },
      include: {
        analyses: { orderBy: { createdAt: "desc" } },
        blockchainRecords: { orderBy: { createdAt: "desc" } },
      },
    });
    if (!item || item.isDeleted) {
      throw new AppError(404, "MEDIA_NOT_FOUND", "Media item not found");
    }
    const isPrivileged = hasAnyRole(req.user!.role, RoleName.ADMIN, RoleName.INVESTIGATOR);
    if (!isPrivileged && item.userId !== req.user!.id) {
      throw new AppError(403, "FORBIDDEN", "You do not have access to this media item");
    }

    res.json({
      media: serializeMedia(item),
      analyses: item.analyses,
      blockchainRecords: item.blockchainRecords,
    });
  } catch (err) {
    next(err);
  }
});

mediaRouter.get("/:id/preview", requireAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const item = await prisma.media.findUnique({ where: { id: String(req.params.id) } });
    if (!item || item.isDeleted) {
      throw new AppError(404, "MEDIA_NOT_FOUND", "Media item not found");
    }
    const isPrivileged = hasAnyRole(req.user!.role, RoleName.ADMIN, RoleName.INVESTIGATOR);
    if (!isPrivileged && item.userId !== req.user!.id) {
      throw new AppError(403, "FORBIDDEN", "Not authorized to stream private evidence");
    }

    if (!fs.existsSync(item.storagePath)) {
      throw new AppError(404, "FILE_MISSING", "Evidence file missing from private storage");
    }

    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Type", item.detectedMime);
    res.sendFile(path.resolve(item.storagePath));
  } catch (err) {
    next(err);
  }
});

mediaRouter.delete("/:id", requireAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const item = await prisma.media.findUnique({
      where: { id: String(req.params.id) },
      include: { evidence: true },
    });
    if (!item || item.isDeleted) {
      throw new AppError(404, "MEDIA_NOT_FOUND", "Media item not found");
    }
    if (req.user!.role !== RoleName.ADMIN && item.userId !== req.user!.id) {
      throw new AppError(403, "FORBIDDEN", "Not authorized to delete this media item");
    }
    if (item.evidence.length > 0) {
      throw new AppError(
        409,
        "EVIDENCE_LOCKED",
        "Media linked to an investigation case cannot be deleted"
      );
    }

    await prisma.media.update({
      where: { id: item.id },
      data: { isDeleted: true },
    });

    await recordAuditLog({
      actorUserId: req.user!.id,
      action: "MEDIA_DELETED",
      resourceType: "Media",
      resourceId: item.id,
      correlationId: req.correlationId,
      ipAddress: req.ip,
    });

    res.json({ message: "Media archived/deleted successfully" });
  } catch (err) {
    next(err);
  }
});
