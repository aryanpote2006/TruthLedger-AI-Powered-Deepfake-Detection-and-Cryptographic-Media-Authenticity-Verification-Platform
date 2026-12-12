import crypto from "crypto";
import { Router, Request, Response, NextFunction } from "express";
import { CaseStatus, RoleName } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../db/prisma";
import { requireAuth, requireRoles } from "../middleware/auth";
import { AppError } from "../middleware/errorHandler";
import { recordAuditLog } from "../services/auditService";

export const casesRouter = Router();

casesRouter.use(requireAuth, requireRoles(RoleName.INVESTIGATOR, RoleName.ADMIN));

casesRouter.get("/", async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const cases = await prisma.investigationCase.findMany({
      include: {
        createdBy: { select: { id: true, fullName: true, email: true } },
        assignedTo: { select: { id: true, fullName: true, email: true } },
        _count: { select: { evidence: true } },
      },
      orderBy: { updatedAt: "desc" },
    });
    res.json({ cases });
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
    const updated = await prisma.investigationCase.update({
      where: { id: String(req.params.id) },
      data: body,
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
