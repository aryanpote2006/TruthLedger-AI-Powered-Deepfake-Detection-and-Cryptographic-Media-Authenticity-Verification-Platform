import crypto from "crypto";
import fs from "fs";
import path from "path";
import { Router, Request, Response, NextFunction } from "express";
import multer from "multer";
import { AnalysisStatus, MediaModality, Prisma, RoleName } from "@prisma/client";
import { z } from "zod";
import { env } from "../config/env";
import { prisma } from "../db/prisma";
import { hasAnyRole, requireAuth } from "../middleware/auth";
import { AppError } from "../middleware/errorHandler";
import { uploadRateLimiter } from "../middleware/rateLimit";
import { recordAuditLog } from "../services/auditService";
import { ensureQueuesReady, QUEUE_NAMES } from "../services/queueService";
import { generateAnalysisReport, renderStandaloneForensicPdf } from "../services/reportService";
import { sha256FileStream } from "../utils/crypto";
import { sanitizeForensicRecordForViewer } from "../utils/forensicPrivacy";
import { detectMagicSignature } from "../utils/magicBytes";
import {
  assertContainedFile,
  hasControlOrNullByte,
  parsePagination,
  sanitizeFilename,
} from "../utils/securityHelpers";
import { processForensicJob } from "../workers/forensicsProcessor";

export const forensicsRouter = Router();

const SAFE_DISK_EXTS = new Set([
  ".jpg", ".jpeg", ".png", ".webp", ".tif", ".tiff", ".bmp",
  ".mp4", ".mov", ".mkv", ".avi", ".webm",
  ".wav", ".mp3", ".flac", ".m4a", ".aac", ".ogg", ".opus",
]);
const DANGEROUS_DOUBLE_EXT = /\.(exe|dll|bat|cmd|ps1|sh|php|phtml|jsp|asp|aspx|cgi|svg|html|htm|js|vbs|msi)\./i;
let activeSyncForensics = 0;

const tempDiskStorage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    const dir = path.join(env.mediaStorageDir, "evidence");
    fs.mkdirSync(dir, { recursive: true });
    cb(null, dir);
  },
  filename: (_req, file, cb) => {
    const ext = path.extname(sanitizeFilename(file.originalname)).toLowerCase();
    cb(null, `${crypto.randomUUID()}${SAFE_DISK_EXTS.has(ext) ? ext : ".bin"}`);
  },
});

const forensicUpload = multer({
  storage: tempDiskStorage,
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
  limits: { fileSize: 250 * 1024 * 1024, files: 1 },
});

const triggerSchema = z.object({
  mediaId: z.string().min(1).optional(),
  analysisId: z.string().min(1).optional(),
  sync: z.union([z.boolean(), z.string()]).optional(),
});

function parseSyncFlag(val: unknown): boolean {
  if (typeof val === "boolean") return val;
  if (typeof val === "string") return val.toLowerCase() === "true" || val === "1";
  return false;
}

async function resolveRecordForViewer(idOrRef: string, userId: string, role: RoleName) {
  if (!/^[a-zA-Z0-9_-]{4,64}$/.test(idOrRef) || idOrRef.includes("..")) {
    throw new AppError(400, "INVALID_IDENTIFIER", "Invalid forensic record identifier format");
  }
  let rec = await prisma.forensicRecord.findUnique({
    where: { id: idOrRef },
    include: { media: true },
  });

  if (!rec) {
    rec = await prisma.forensicRecord.findFirst({
      where: { analysisId: idOrRef },
      include: { media: true },
      orderBy: { createdAt: "desc" },
    });
  }

  if (!rec) {
    rec = await prisma.forensicRecord.findFirst({
      where: { mediaId: idOrRef },
      include: { media: true },
      orderBy: { createdAt: "desc" },
    });
  }

  if (!rec || rec.media?.isDeleted) {
    throw new AppError(404, "FORENSIC_RECORD_NOT_FOUND", "Forensic inspection record not found");
  }

  const isPrivileged = hasAnyRole(role, RoleName.ADMIN, RoleName.INVESTIGATOR);
  if (!isPrivileged && rec.userId !== userId) {
    throw new AppError(403, "FORBIDDEN", "Not authorized to access this forensic evidence record");
  }

  return rec;
}

async function handleForensicDispatch(
  modality: MediaModality,
  req: Request,
  res: Response,
  next: NextFunction
) {
  const uploadedPath = req.file?.path;
  let mediaPersistedInDb = false;
  try {
    const body = triggerSchema.parse(req.body || {});
    const isSync = parseSyncFlag(body.sync);
    let mediaId = body.mediaId;

    if (req.file && uploadedPath) {
      const sig = await detectMagicSignature(uploadedPath, req.file.originalname);
      if (!sig.valid || !sig.modality || sig.decoderSupported === false) {
        await fs.promises.unlink(uploadedPath).catch(() => undefined);
        throw new AppError(
          415,
          "UNSUPPORTED_MEDIA_SIGNATURE",
          sig.reason || "Unsupported or invalid media container signature"
        );
      }
      if (sig.modality !== modality) {
        await fs.promises.unlink(uploadedPath).catch(() => undefined);
        throw new AppError(
          400,
          "MODALITY_MISMATCH",
          `Uploaded file is ${sig.modality}, cannot run ${modality} forensic pipeline`
        );
      }
      const maxCap =
        modality === MediaModality.IMAGE
          ? 25 * 1024 * 1024
          : modality === MediaModality.AUDIO
            ? 50 * 1024 * 1024
            : 250 * 1024 * 1024;
      if (req.file.size > maxCap) {
        await fs.promises.unlink(uploadedPath).catch(() => undefined);
        throw new AppError(413, `${modality}_TOO_LARGE`, `${modality} exceeds upload size limit`);
      }

      const safeName = sanitizeFilename(req.file.originalname);
      const sha256Hash = await sha256FileStream(uploadedPath);
      const claimedExt = path.extname(safeName).toLowerCase() || null;
      const createdMedia = await prisma.$transaction(async (tx) => {
        const m = await tx.media.create({
          data: {
            userId: req.user!.id,
            originalFilename: safeName,
            storagePath: uploadedPath,
            modality: sig.modality!,
            detectedMime: sig.detectedMime,
            claimedExtension: claimedExt,
            fileSizeBytes: BigInt(req.file!.size),
            sha256Hash,
            forensicsJson: {
              fileName: safeName,
              detectedMime: sig.detectedMime,
              fileSizeBytes: req.file!.size,
            },
            metadataInconsistencies: [],
          },
        });
        await tx.mediaHash.create({
          data: {
            mediaId: m.id,
            userId: req.user!.id,
            sha256Hash,
            fileSizeBytes: BigInt(req.file!.size),
            isTrustedReference: false,
            label: m.originalFilename,
          },
        });
        return m;
      });
      mediaId = createdMedia.id;
      mediaPersistedInDb = true;
    }

    if (!mediaId) {
      throw new AppError(400, "MEDIA_ID_OR_FILE_REQUIRED", "Provide 'mediaId' or multipart 'file'");
    }

    const media = await prisma.media.findUnique({ where: { id: mediaId } });
    if (!media || media.isDeleted) {
      throw new AppError(404, "MEDIA_NOT_FOUND", "Media item not found");
    }

    const isPrivileged = hasAnyRole(req.user!.role, RoleName.ADMIN, RoleName.INVESTIGATOR);
    if (!isPrivileged && media.userId !== req.user!.id) {
      throw new AppError(403, "FORBIDDEN", "Not authorized to inspect this media item");
    }

    if (media.modality !== modality) {
      throw new AppError(
        400,
        "MODALITY_MISMATCH",
        `Uploaded media is ${media.modality}, cannot run ${modality} forensic analyzer`
      );
    }

    if (body.analysisId) {
      const targetAnalysis = await prisma.analysis.findUnique({ where: { id: body.analysisId } });
      if (!targetAnalysis || targetAnalysis.mediaId !== media.id) {
        throw new AppError(400, "INVALID_ANALYSIS_REFERENCE", "Referenced analysis does not match target media");
      }
      if (!isPrivileged && targetAnalysis.userId !== req.user!.id) {
        throw new AppError(403, "FORBIDDEN", "Not authorized to link this analysis record");
      }
    }

    const activeExisting = await prisma.forensicRecord.findFirst({
      where: {
        mediaId: media.id,
        modality,
        status: { in: [AnalysisStatus.PENDING, AnalysisStatus.QUEUED, AnalysisStatus.PROCESSING] },
      },
      include: { media: true },
    });
    if (activeExisting) {
      res.status(200).json({
        forensicRecord: sanitizeForensicRecordForViewer(activeExisting, req.user!.role),
        deduplicated: true,
        message: "A forensic inspection job for this media item is already active",
      });
      return;
    }

    const record = await prisma.forensicRecord.create({
      data: {
        mediaId: media.id,
        userId: req.user!.id,
        analysisId: body.analysisId || null,
        modality,
        status: isSync ? AnalysisStatus.PROCESSING : AnalysisStatus.QUEUED,
        progress: isSync ? 15 : 5,
        originalSha256: media.sha256Hash,
      },
      include: { media: true },
    });

    await recordAuditLog({
      actorUserId: req.user!.id,
      action: `FORENSICS_${modality}_TRIGGERED`,
      resourceType: "ForensicRecord",
      resourceId: record.id,
      correlationId: req.correlationId,
      ipAddress: req.ip,
      details: { mediaId: media.id, sync: isSync },
    });

    if (isSync) {
      if (activeSyncForensics >= 3) {
        throw new AppError(503, "FORENSICS_BUSY", "Synchronous forensic slots saturated; retry asynchronously");
      }
      activeSyncForensics += 1;
      try {
        const done = await processForensicJob({
          forensicRecordId: record.id,
          correlationId: req.correlationId,
        });
        res.status(200).json({
          forensicRecord: sanitizeForensicRecordForViewer(done, req.user!.role),
        });
        return;
      } finally {
        activeSyncForensics = Math.max(0, activeSyncForensics - 1);
      }
    }

    const queueName =
      modality === MediaModality.IMAGE
        ? QUEUE_NAMES.IMAGE_ANALYSIS
        : modality === MediaModality.VIDEO
          ? QUEUE_NAMES.VIDEO_ANALYSIS
          : QUEUE_NAMES.AUDIO_ANALYSIS;

    try {
      const queues = await ensureQueuesReady();
      const job = await queues[queueName].add(
        `forensics-${modality.toLowerCase()}`,
        {
          forensicRecordId: record.id,
          mediaId: media.id,
          userId: req.user!.id,
          correlationId: req.correlationId,
        },
        { jobId: `forensics-${record.id}` }
      );
      const updated = await prisma.forensicRecord.update({
        where: { id: record.id },
        data: { queueJobId: String(job.id) },
        include: { media: true },
      });
      res.status(202).json({
        forensicRecord: sanitizeForensicRecordForViewer(updated, req.user!.role),
        queue: queueName,
        jobId: String(job.id),
      });
    } catch (queueErr) {
      await prisma.forensicRecord.update({
        where: { id: record.id },
        data: {
          status: AnalysisStatus.FAILED,
          errorMessage: `Queue dispatch failed: ${queueErr instanceof Error ? queueErr.message : String(queueErr)}`,
        },
      });
      throw new AppError(
        503,
        "QUEUE_UNAVAILABLE",
        "Background processing queue (Redis/BullMQ) is unavailable"
      );
    }
  } catch (err) {
    if (uploadedPath && !mediaPersistedInDb && fs.existsSync(uploadedPath)) {
      await fs.promises.unlink(uploadedPath).catch(() => undefined);
    }
    next(err);
  }
}

forensicsRouter.post(
  "/image",
  requireAuth,
  uploadRateLimiter,
  forensicUpload.single("file"),
  (req, res, next) => handleForensicDispatch(MediaModality.IMAGE, req, res, next)
);

forensicsRouter.post(
  "/video",
  requireAuth,
  uploadRateLimiter,
  forensicUpload.single("file"),
  (req, res, next) => handleForensicDispatch(MediaModality.VIDEO, req, res, next)
);

forensicsRouter.post(
  "/audio",
  requireAuth,
  uploadRateLimiter,
  forensicUpload.single("file"),
  (req, res, next) => handleForensicDispatch(MediaModality.AUDIO, req, res, next)
);

forensicsRouter.get("/", requireAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const isPrivileged = hasAnyRole(req.user!.role, RoleName.ADMIN, RoleName.INVESTIGATOR);
    const { page, limit, skip } = parsePagination(req.query, { defaultLimit: 50, maxLimit: 100 });
    const modality = req.query.modality ? String(req.query.modality).toUpperCase() : undefined;
    const where: Prisma.ForensicRecordWhereInput = {
      media: { isDeleted: false },
      ...(isPrivileged ? {} : { userId: req.user!.id }),
      ...(modality && ["IMAGE", "VIDEO", "AUDIO"].includes(modality)
        ? { modality: modality as MediaModality }
        : {}),
    };
    const [records, total] = await Promise.all([
      prisma.forensicRecord.findMany({
        where,
        include: { media: true },
        orderBy: { createdAt: "desc" },
        skip,
        take: limit,
      }),
      prisma.forensicRecord.count({ where }),
    ]);
    res.json({
      forensicRecords: records.map((r) => sanitizeForensicRecordForViewer(r, req.user!.role)),
      pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
    });
  } catch (err) {
    next(err);
  }
});

forensicsRouter.get("/:id", requireAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const rec = await resolveRecordForViewer(
      String(req.params.id),
      req.user!.id,
      req.user!.role
    );
    await recordAuditLog({
      actorUserId: req.user!.id,
      action: "FORENSIC_RECORD_VIEWED",
      resourceType: "ForensicRecord",
      resourceId: rec.id,
      correlationId: req.correlationId,
      ipAddress: req.ip,
      details: { sensitiveGranted: hasAnyRole(req.user!.role, RoleName.ADMIN, RoleName.INVESTIGATOR) },
    });
    res.json({ forensicRecord: sanitizeForensicRecordForViewer(rec, req.user!.role) });
  } catch (err) {
    next(err);
  }
});

forensicsRouter.get(
  "/:id/timeline",
  requireAuth,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const rec = await resolveRecordForViewer(
        String(req.params.id),
        req.user!.id,
        req.user!.role
      );
      const sanitized = sanitizeForensicRecordForViewer(rec, req.user!.role);
      res.json({
        forensicRecordId: sanitized.id,
        mediaId: sanitized.mediaId,
        modality: sanitized.modality,
        timeline: sanitized.timeline,
        sampledFrames:
          (sanitized.metadata?.sampled_frames as unknown[]) ?? [],
        evidenceIntegrity: sanitized.evidenceIntegrity,
      });
    } catch (err) {
      next(err);
    }
  }
);

forensicsRouter.get(
  "/:id/metadata",
  requireAuth,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const rec = await resolveRecordForViewer(
        String(req.params.id),
        req.user!.id,
        req.user!.role
      );
      await recordAuditLog({
        actorUserId: req.user!.id,
        action: "FORENSIC_RECORD_VIEWED",
        resourceType: "ForensicRecord",
        resourceId: rec.id,
        correlationId: req.correlationId,
        ipAddress: req.ip,
        details: { endpoint: "metadata", sensitiveGranted: hasAnyRole(req.user!.role, RoleName.ADMIN, RoleName.INVESTIGATOR) },
      });
      const sanitized = sanitizeForensicRecordForViewer(rec, req.user!.role);
      res.json({
        forensicRecordId: sanitized.id,
        mediaId: sanitized.mediaId,
        modality: sanitized.modality,
        metadataClassification: sanitized.metadataClassification,
        metadata: sanitized.metadata,
        sensitiveMetadata: sanitized.sensitiveMetadata,
        sensitiveAccessGranted: sanitized.sensitiveAccessGranted,
        toolVersions: sanitized.toolVersions,
      });
    } catch (err) {
      next(err);
    }
  }
);

forensicsRouter.post(
  "/:id/report",
  requireAuth,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const rec = await resolveRecordForViewer(
        String(req.params.id),
        req.user!.id,
        req.user!.role
      );
      if (rec.analysisId) {
        const report = await generateAnalysisReport(rec.analysisId, req.user!.id);
        await recordAuditLog({
          actorUserId: req.user!.id,
          action: "FORENSIC_REPORT_GENERATED",
          resourceType: "Report",
          resourceId: report.id,
          correlationId: req.correlationId,
          ipAddress: req.ip,
        });
        res.status(201).json({
          report: {
            ...report,
            pdfPath: undefined,
            downloadUrl: `/api/v1/reports/${report.id}/download`,
          },
        });
        return;
      }

      if (!rec.media) {
        throw new AppError(404, "MEDIA_NOT_FOUND", "Media linked to forensic record not found");
      }
      const { reportCode, pdfPath } = await renderStandaloneForensicPdf({
        forensicRecord: {
          ...rec,
          media: rec.media,
        },
        viewerRole: req.user!.role,
      });
      await recordAuditLog({
        actorUserId: req.user!.id,
        action: "STANDALONE_FORENSIC_PDF_EXPORTED",
        resourceType: "ForensicRecord",
        resourceId: rec.id,
        correlationId: req.correlationId,
        ipAddress: req.ip,
      });
      const { resolved } = assertContainedFile(pdfPath, env.reportsStorageDir);
      res.setHeader("Cache-Control", "private, no-store, no-cache, must-revalidate");
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `attachment; filename="${reportCode}.pdf"`);
      res.sendFile(resolved, () => {
        fs.promises.unlink(resolved).catch(() => undefined);
      });
    } catch (err) {
      next(err);
    }
  }
);
