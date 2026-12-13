import crypto from "crypto";
import { Router, Request, Response, NextFunction } from "express";
import { CaseStatus, RoleName } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../db/prisma";
import { requireAuth, requireRoles } from "../middleware/auth";
import { AppError } from "../middleware/errorHandler";
import { recordAuditLog } from "../services/auditService";
import { parsePagination } from "../utils/securityHelpers";

export const casesRouter = Router();

casesRouter.use(requireAuth, requireRoles(RoleName.INVESTIGATOR, RoleName.ADMIN));

casesRouter.get("/", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { page, limit, skip } = parsePagination(req.query, { defaultLimit: 50, maxLimit: 100 });
    const assignedToMe = req.query.assignedToMe === "true";
    const status = req.query.status ? String(req.query.status).toUpperCase() : undefined;
    const priority = req.query.priority ? String(req.query.priority).toUpperCase() : undefined;
    const q = req.query.q ? String(req.query.q).trim().slice(0, 120) : undefined;
    const isAdmin = req.user!.role === RoleName.ADMIN;

    const where = {
      ...(!isAdmin && assignedToMe ? { OR: [{ assignedToId: req.user!.id }, { createdById: req.user!.id }] } : {}),
      ...(status && ["OPEN", "IN_REVIEW", "ESCALATED", "CLOSED"].includes(status)
        ? { status: status as CaseStatus }
        : {}),
      ...(priority && ["LOW", "MEDIUM", "HIGH", "CRITICAL"].includes(priority) ? { priority } : {}),
      ...(q
        ? {
            OR: [
              { caseNumber: { contains: q, mode: "insensitive" as const } },
              { title: { contains: q, mode: "insensitive" as const } },
              { description: { contains: q, mode: "insensitive" as const } },
            ],
          }
        : {}),
    };

    const [cases, total] = await Promise.all([
      prisma.investigationCase.findMany({
        where,
        include: {
          createdBy: { select: { id: true, fullName: true, email: true } },
          assignedTo: { select: { id: true, fullName: true, email: true } },
          _count: { select: { evidence: true } },
        },
        orderBy: { updatedAt: "desc" },
        skip,
        take: limit,
      }),
      prisma.investigationCase.count({ where }),
    ]);
    res.json({
      cases,
      pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
    });
  } catch (err) {
    next(err);
  }
});

casesRouter.post("/", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const body = z
      .object({
        title: z.string().min(3).max(200),
        description: z.string().min(5).max(2000),
        priority: z.enum(["LOW", "MEDIUM", "HIGH", "CRITICAL"]).default("MEDIUM"),
      })
      .parse(req.body);

    const caseNumber = `TL-CASE-${new Date().getFullYear()}-${crypto.randomBytes(2).toString("hex").toUpperCase()}`;
    const created = await prisma.investigationCase.create({
      data: {
        caseNumber,
        title: body.title.trim(),
        description: body.description.trim(),
        priority: body.priority,
        createdById: req.user!.id,
        assignedToId: req.user!.id,
      },
    });

    await recordAuditLog({
      actorUserId: req.user!.id,
      action: "INVESTIGATION_CASE_CREATED",
      resourceType: "InvestigationCase",
      resourceId: created.id,
      correlationId: req.correlationId,
      ipAddress: req.ip,
    });

    res.status(201).json({ investigationCase: created });
  } catch (err) {
    next(err);
  }
});

casesRouter.get("/timeline/all", async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const [evidence, analyses, verifications, chainRecords] = await Promise.all([
      prisma.evidence.findMany({
        take: 40,
        orderBy: { collectedAt: "desc" },
        include: {
          investigationCase: { select: { caseNumber: true, title: true } },
          media: { select: { originalFilename: true, modality: true, sha256Hash: true } },
          addedBy: { select: { fullName: true } },
        },
      }),
      prisma.analysis.findMany({
        take: 40,
        orderBy: { createdAt: "desc" },
        include: { media: { select: { originalFilename: true, modality: true } } },
      }),
      prisma.verification.findMany({
        take: 40,
        orderBy: { createdAt: "desc" },
      }),
      prisma.blockchainRecord.findMany({
        take: 40,
        orderBy: { createdAt: "desc" },
      }),
    ]);

    const events = [
      ...evidence.map((e) => ({
        id: `ev-${e.id}`,
        timestamp: e.collectedAt.toISOString(),
        category: "EVIDENCE",
        title: `Evidence attached to ${e.investigationCase.caseNumber}`,
        detail: `${e.media.originalFilename} (${e.media.modality}) - ${e.chainOfCustodyNote}`,
      })),
      ...analyses.map((a) => ({
        id: `an-${a.id}`,
        timestamp: a.createdAt.toISOString(),
        category: "ANALYSIS",
        title: `AI ${a.modality} analysis (${a.prediction ?? a.status})`,
        detail: `${a.media.originalFilename} | Confidence: ${a.confidence ?? "N/A"}`,
      })),
      ...verifications.map((v) => ({
        id: `ver-${v.id}`,
        timestamp: v.createdAt.toISOString(),
        category: "CRYPTO",
        title: `SHA-256 verification: ${v.status}`,
        detail: `${v.submittedSha256.slice(0, 16)}...`,
      })),
      ...chainRecords.map((b) => ({
        id: `bc-${b.id}`,
        timestamp: b.createdAt.toISOString(),
        category: "BLOCKCHAIN",
        title: `Blockchain anchor (${b.status}) on ${b.network}`,
        detail: b.transactionHash ? `Tx: ${b.transactionHash}` : b.sha256Hash,
      })),
    ].sort((a, b) => (a.timestamp < b.timestamp ? 1 : -1));

    res.json({ timeline: events.slice(0, 80) });
  } catch (err) {
    next(err);
  }
});

casesRouter.get("/:id", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const item = await prisma.investigationCase.findUnique({
      where: { id: String(req.params.id) },
      include: {
        createdBy: { select: { id: true, fullName: true, email: true } },
        assignedTo: { select: { id: true, fullName: true, email: true } },
        evidence: {
          include: {
            media: {
              select: {
                id: true,
                originalFilename: true,
                modality: true,
                detectedMime: true,
                sha256Hash: true,
                fileSizeBytes: true,
              },
            },
            analysis: true,
            blockchainRecord: true,
            addedBy: { select: { fullName: true, email: true } },
          },
          orderBy: { collectedAt: "desc" },
        },
      },
    });
    if (!item) {
      throw new AppError(404, "CASE_NOT_FOUND", "Investigation case not found");
    }

    await recordAuditLog({
      actorUserId: req.user!.id,
      action: "EVIDENCE_ACCESSED",
      resourceType: "InvestigationCase",
      resourceId: item.id,
      correlationId: req.correlationId,
      ipAddress: req.ip,
      details: { caseNumber: item.caseNumber, evidenceCount: item.evidence.length },
    });

    res.json({
      investigationCase: {
        ...item,
        evidence: item.evidence.map((e) => ({
          ...e,
          media: { ...e.media, fileSizeBytes: Number(e.media.fileSizeBytes) },
        })),
      },
    });
  } catch (err) {
    next(err);
  }
});

casesRouter.patch("/:id", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const body = z
      .object({
        status: z.nativeEnum(CaseStatus).optional(),
        priority: z.enum(["LOW", "MEDIUM", "HIGH", "CRITICAL"]).optional(),
      })
      .parse(req.body);
    const existingCase = await prisma.investigationCase.findUnique({ where: { id: String(req.params.id) } });
    if (!existingCase) {
      throw new AppError(404, "CASE_NOT_FOUND", "Case not found");
    }
    const isAdmin = req.user!.role === RoleName.ADMIN;
    if (
      !isAdmin &&
      existingCase.createdById !== req.user!.id &&
      existingCase.assignedToId !== req.user!.id
    ) {
      throw new AppError(403, "FORBIDDEN", "Only the case creator, assignee, or an admin may update this case");
    }
    const updated = await prisma.investigationCase.update({
      where: { id: existingCase.id },
      data: body,
    });
    await recordAuditLog({
      actorUserId: req.user!.id,
      action: "INVESTIGATION_CASE_UPDATED",
      resourceType: "InvestigationCase",
      resourceId: existingCase.id,
      correlationId: req.correlationId,
      ipAddress: req.ip,
      details: body,
    });
    res.json({ investigationCase: updated });
  } catch (err) {
    next(err);
  }
});

casesRouter.post("/:id/evidence", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const body = z
      .object({
        mediaId: z.string().min(1),
        analysisId: z.string().optional(),
        blockchainRecordId: z.string().optional(),
        chainOfCustodyNote: z.string().min(3).max(1000),
      })
      .parse(req.body);

    const existingCase = await prisma.investigationCase.findUnique({ where: { id: String(req.params.id) } });
    if (!existingCase) {
      throw new AppError(404, "CASE_NOT_FOUND", "Case not found");
    }

    const media = await prisma.media.findUnique({ where: { id: body.mediaId } });
    if (!media || media.isDeleted) {
      throw new AppError(404, "MEDIA_NOT_FOUND", "Referenced media item does not exist");
    }

    if (body.analysisId) {
      const analysis = await prisma.analysis.findUnique({ where: { id: body.analysisId } });
      if (!analysis || analysis.mediaId !== media.id) {
        throw new AppError(400, "INVALID_ANALYSIS_REFERENCE", "Referenced analysis does not belong to target media");
      }
    }

    if (body.blockchainRecordId) {
      const bc = await prisma.blockchainRecord.findUnique({ where: { id: body.blockchainRecordId } });
      if (!bc || (bc.mediaId !== media.id && bc.sha256Hash !== media.sha256Hash)) {
        throw new AppError(400, "INVALID_BLOCKCHAIN_REFERENCE", "Referenced blockchain record does not match target media");
      }
    }

    const ev = await prisma.evidence.create({
      data: {
        caseId: existingCase.id,
        mediaId: body.mediaId,
        analysisId: body.analysisId || null,
        blockchainRecordId: body.blockchainRecordId || null,
        addedById: req.user!.id,
        chainOfCustodyNote: body.chainOfCustodyNote.trim(),
      },
    });

    await recordAuditLog({
      actorUserId: req.user!.id,
      action: "EVIDENCE_ADDED_TO_CASE",
      resourceType: "Evidence",
      resourceId: ev.id,
      correlationId: req.correlationId,
      ipAddress: req.ip,
      details: { caseId: existingCase.id, mediaId: body.mediaId },
    });

    res.status(201).json({ evidence: ev });
  } catch (err) {
    next(err);
  }
});
