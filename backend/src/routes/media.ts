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
import { dispatchNotification } from "../services/notificationService";
import { sha256FileStream } from "../utils/crypto";
import { detectMagicSignature } from "../utils/magicBytes";
import {
  assertContainedFile,
  hasControlOrNullByte,
  parsePagination,
  sanitizeFilename,
} from "../utils/securityHelpers";

export const mediaRouter = Router();

const SAFE_DISK_EXTS = new Set([
  ".jpg", ".jpeg", ".png", ".webp", ".tif", ".tiff", ".bmp",
  ".mp4", ".mov", ".mkv", ".avi", ".webm",
  ".wav", ".mp3", ".flac", ".m4a", ".aac", ".ogg", ".opus",
]);

const DANGEROUS_DOUBLE_EXT = /\.(exe|dll|bat|cmd|ps1|sh|php|phtml|jsp|asp|aspx|cgi|svg|html|htm|js|vbs|msi)\./i;

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    const dir = path.join(env.mediaStorageDir, "evidence");
    fs.mkdirSync(dir, { recursive: true });
    cb(null, dir);
  },
  filename: (_req, file, cb) => {
    const ext = path.extname(sanitizeFilename(file.originalname)).toLowerCase();
    const safeExt = SAFE_DISK_EXTS.has(ext) ? ext : ".bin";
    cb(null, `${crypto.randomUUID()}${safeExt}`);
  },
});

const upload = multer({
  storage,
  fileFilter: (_req, file, cb) => {
    if (!file.originalname || hasControlOrNullByte(file.originalname)) {
      cb(new AppError(400, "INVALID_FILENAME", "Filename contains illegal control or null characters"));
      return;
    }
    if (DANGEROUS_DOUBLE_EXT.test(file.originalname)) {
      cb(new AppError(400, "UNSAFE_FILENAME", "Disallowed multi-extension script or executable filename"));
      return;
    }
    cb(null, true);
  },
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
      if (!sig.valid || !sig.modality || sig.decoderSupported === false) {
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

      const safeName = sanitizeFilename(req.file.originalname);
      const stat = await fs.promises.stat(uploadedPath);
      const basicForensics = {
        fileName: safeName,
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
            originalFilename: safeName,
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

      await dispatchNotification({
        userId: req.user!.id,
        type: "UPLOAD_COMPLETED",
        category: "ANALYSIS",
        title: `Upload Verified: ${media.originalFilename}`,
        message: `${media.modality} stored in private vault. SHA-256: ${sha256Hash.slice(0, 16)}...`,
        eventKey: `media-uploaded-${media.id}`,
        metadata: { mediaId: media.id, modality: media.modality, sha256Hash },
      }).catch(() => undefined);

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
    const { page, limit, skip } = parsePagination(req.query, { defaultLimit: 50, maxLimit: 100 });
    const modalityParam = req.query.modality ? String(req.query.modality).toUpperCase() : undefined;
    const where: Prisma.MediaWhereInput = {
      isDeleted: false,
      ...(isPrivileged ? {} : { userId: req.user!.id }),
      ...(modalityParam && ["IMAGE", "VIDEO", "AUDIO"].includes(modalityParam)
        ? { modality: modalityParam as MediaModality }
        : {}),
    };

    const [items, total] = await Promise.all([
      prisma.media.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip,
        take: limit,
      }),
      prisma.media.count({ where }),
    ]);

    res.json({
      media: items.map(serializeMedia),
      pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
    });
  } catch (err) {
    next(err);
  }
});

mediaRouter.get("/:id", requireAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const item = await prisma.media.findUnique({
      where: { id: String(req.params.id) },
      include: {
        analyses: { orderBy: { createdAt: "desc" }, take: 50 },
        blockchainRecords: { orderBy: { createdAt: "desc" }, take: 25 },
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

    const { resolved } = assertContainedFile(item.storagePath, env.mediaStorageDir);
    res.setHeader("Cache-Control", "private, no-store, no-cache, must-revalidate");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Type", item.detectedMime);
    res.sendFile(resolved);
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
