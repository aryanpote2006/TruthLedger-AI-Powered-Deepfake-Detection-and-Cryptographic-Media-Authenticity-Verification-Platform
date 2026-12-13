import fs from "fs";
import path from "path";
import { Router, Request, Response, NextFunction } from "express";
import { Prisma, RoleName } from "@prisma/client";
import { z } from "zod";
import { env } from "../config/env";
import { prisma } from "../db/prisma";
import { hasAnyRole, requireAuth } from "../middleware/auth";
import { AppError } from "../middleware/errorHandler";
import { recordAuditLog } from "../services/auditService";
import { generateAnalysisReport } from "../services/reportService";
import { sha256FileStream } from "../utils/crypto";
import { stripSensitiveForensicFields } from "../utils/forensicPrivacy";
import { assertContainedFile, parsePagination } from "../utils/securityHelpers";

export const reportsRouter = Router();

function redactReportForensicsForViewer(forensicsSummaryJson: unknown, viewerRole: RoleName) {
  const canInspectSensitive = hasAnyRole(viewerRole, RoleName.INVESTIGATOR, RoleName.ADMIN);
  if (canInspectSensitive) return forensicsSummaryJson;
  return stripSensitiveForensicFields(forensicsSummaryJson);
}

const SAFE_ID_REGEX = /^[a-zA-Z0-9_-]{4,64}$/;

function assertSafeId(raw: string, label: string): string {
  const id = String(raw || "").trim();
  if (!SAFE_ID_REGEX.test(id) || id.includes("..")) {
    throw new AppError(400, "INVALID_IDENTIFIER", `Invalid ${label} format`);
  }
  return id;
}

reportsRouter.post(
  "/generate",
  requireAuth,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { analysisId } = z.object({ analysisId: z.string().min(1) }).parse(req.body);
      const safeId = assertSafeId(analysisId, "analysisId");
      const analysis = await prisma.analysis.findUnique({ where: { id: safeId } });
      if (!analysis) {
        throw new AppError(404, "ANALYSIS_NOT_FOUND", "Analysis not found");
      }
      const isPrivileged = hasAnyRole(req.user!.role, RoleName.ADMIN, RoleName.INVESTIGATOR);
      if (!isPrivileged && analysis.userId !== req.user!.id) {
        throw new AppError(403, "FORBIDDEN", "Not authorized to generate a report for this analysis");
      }

      const report = await generateAnalysisReport(safeId, req.user!.id);
      await recordAuditLog({
        actorUserId: req.user!.id,
        action: "REPORT_GENERATED",
        resourceType: "Report",
        resourceId: report.id,
        correlationId: req.correlationId,
        ipAddress: req.ip,
        details: { version: report.version, pdfSha256Hash: report.pdfSha256Hash },
      });

      res.status(201).json({
        report: {
          ...report,
          pdfPath: undefined,
          downloadUrl: `/api/v1/reports/${report.id}/download`,
        },
      });
    } catch (err) {
      next(err);
    }
  }
);

reportsRouter.post(
  "/:evidenceId/generate",
  requireAuth,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const rawId = assertSafeId(String(req.params.evidenceId), "evidenceId");
      const isPrivileged = hasAnyRole(req.user!.role, RoleName.ADMIN, RoleName.INVESTIGATOR);

      let analysisId: string | null = null;
      const directAnalysis = await prisma.analysis.findUnique({ where: { id: rawId } });
      if (directAnalysis) {
        if (!isPrivileged && directAnalysis.userId !== req.user!.id) {
          throw new AppError(403, "FORBIDDEN", "Not authorized to generate a report for this analysis");
        }
        analysisId = directAnalysis.id;
      } else {
        const evidenceRow = await prisma.evidence.findUnique({
          where: { id: rawId },
          select: { mediaId: true, analysisId: true },
        });
        const mediaId = evidenceRow?.mediaId ?? rawId;
        const media = await prisma.media.findUnique({
          where: { id: mediaId },
          include: { analyses: { orderBy: { createdAt: "desc" }, take: 1 } },
        });
        if (!media || media.isDeleted) {
          throw new AppError(404, "MEDIA_NOT_FOUND", "Evidence or media record not found");
        }
        if (!isPrivileged && media.userId !== req.user!.id) {
          throw new AppError(403, "FORBIDDEN", "Not authorized to generate a report for this evidence");
        }
        analysisId = evidenceRow?.analysisId ?? media.analyses[0]?.id ?? null;
        if (evidenceRow?.analysisId) {
          const evAna = await prisma.analysis.findUnique({ where: { id: evidenceRow.analysisId } });
          if (!evAna || (!isPrivileged && evAna.userId !== req.user!.id)) {
            throw new AppError(403, "FORBIDDEN", "Not authorized to access referenced case analysis");
          }
        }
      }

      if (!analysisId) {
        throw new AppError(404, "ANALYSIS_NOT_FOUND", "No analysis found for specified evidence");
      }

      const report = await generateAnalysisReport(analysisId, req.user!.id);
      await recordAuditLog({
        actorUserId: req.user!.id,
        action: "REPORT_GENERATED",
        resourceType: "Report",
        resourceId: report.id,
        correlationId: req.correlationId,
        ipAddress: req.ip,
        details: { version: report.version, pdfSha256Hash: report.pdfSha256Hash },
      });

      res.status(201).json({
        report: {
          ...report,
          pdfPath: undefined,
          downloadUrl: `/api/v1/reports/${report.id}/download`,
        },
      });
    } catch (err) {
      next(err);
    }
  }
);

reportsRouter.get("/", requireAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const isPrivileged = hasAnyRole(req.user!.role, RoleName.ADMIN, RoleName.INVESTIGATOR);
    const { page, limit, skip } = parsePagination(req.query, { defaultLimit: 25, maxLimit: 100 });
    const q = req.query.q ? String(req.query.q).trim().slice(0, 120) : undefined;
    const status = req.query.status ? String(req.query.status).trim().toUpperCase() : undefined;
    const modality = req.query.modality ? String(req.query.modality).trim().toUpperCase() : undefined;
    const prediction = req.query.prediction ? String(req.query.prediction).trim().toUpperCase() : undefined;
    const from = req.query.from ? new Date(String(req.query.from)) : null;
    const to = req.query.to ? new Date(String(req.query.to)) : null;

    const createdAt: Prisma.DateTimeFilter = {
      ...(from && !Number.isNaN(from.getTime()) ? { gte: from } : {}),
      ...(to && !Number.isNaN(to.getTime()) ? { lte: to } : {}),
    };

    const where: Prisma.ReportWhereInput = {
      ...(isPrivileged ? {} : { userId: req.user!.id }),
      ...(status ? { status } : {}),
      ...(Object.keys(createdAt).length > 0 ? { createdAt } : {}),
      ...(modality && ["IMAGE", "VIDEO", "AUDIO"].includes(modality)
        ? { media: { modality: modality as "IMAGE" | "VIDEO" | "AUDIO" } }
        : {}),
      ...(prediction && ["REAL", "FAKE", "UNCERTAIN", "UNSUPPORTED"].includes(prediction)
        ? { analysis: { prediction: prediction as "REAL" | "FAKE" | "UNCERTAIN" | "UNSUPPORTED" } }
        : {}),
      ...(q
        ? {
            OR: [
              { reportCode: { contains: q, mode: "insensitive" } },
              { title: { contains: q, mode: "insensitive" } },
              { media: { originalFilename: { contains: q, mode: "insensitive" } } },
              { media: { sha256Hash: { contains: q, mode: "insensitive" } } },
            ],
          }
        : {}),
    };

    const [reports, total] = await Promise.all([
      prisma.report.findMany({
        where,
        include: {
          media: { select: { id: true, originalFilename: true, modality: true, sha256Hash: true } },
          analysis: { select: { id: true, prediction: true, confidence: true, uncertaintyStatus: true } },
          blockchainRecord: { select: { status: true, network: true, transactionHash: true } },
        },
        orderBy: { createdAt: "desc" },
        skip,
        take: limit,
      }),
      prisma.report.count({ where }),
    ]);

    res.json({
      reports: reports.map((r) => ({
        ...r,
        forensicsSummaryJson: redactReportForensicsForViewer(r.forensicsSummaryJson, req.user!.role),
        pdfPath: undefined,
        downloadUrl: `/api/v1/reports/${r.id}/download`,
      })),
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
    });
  } catch (err) {
    next(err);
  }
});

reportsRouter.get("/:id", requireAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = assertSafeId(String(req.params.id), "reportId");
    const report = await prisma.report.findUnique({
      where: { id },
      include: {
        media: { select: { id: true, originalFilename: true, modality: true, sha256Hash: true } },
        analysis: true,
        blockchainRecord: true,
      },
    });
    if (!report) {
      throw new AppError(404, "REPORT_NOT_FOUND", "Report not found");
    }
    const isPrivileged = hasAnyRole(req.user!.role, RoleName.ADMIN, RoleName.INVESTIGATOR);
    if (!isPrivileged && report.userId !== req.user!.id) {
      throw new AppError(403, "FORBIDDEN", "Access denied");
    }
    res.json({
      report: {
        ...report,
        forensicsSummaryJson: redactReportForensicsForViewer(report.forensicsSummaryJson, req.user!.role),
        pdfPath: undefined,
        downloadUrl: `/api/v1/reports/${report.id}/download`,
      },
    });
  } catch (err) {
    next(err);
  }
});

reportsRouter.get("/:id/download", requireAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = assertSafeId(String(req.params.id), "reportId");
    const report = await prisma.report.findUnique({ where: { id } });
    if (!report) {
      throw new AppError(404, "REPORT_NOT_FOUND", "Report not found");
    }
    const isPrivileged = hasAnyRole(req.user!.role, RoleName.ADMIN, RoleName.INVESTIGATOR);
    if (!isPrivileged && report.userId !== req.user!.id) {
      throw new AppError(403, "FORBIDDEN", "Access denied");
    }
    if (!report.pdfPath) {
      throw new AppError(404, "REPORT_PDF_MISSING", "PDF report path unavailable");
    }

    const { resolved: resolvedPdf } = assertContainedFile(report.pdfPath, env.reportsStorageDir);

    if (!report.pdfSha256Hash) {
      throw new AppError(500, "REPORT_INTEGRITY_MISMATCH", "Stored PDF checksum missing; download blocked");
    }

    const actualSha256 = await sha256FileStream(resolvedPdf);
    if (actualSha256 !== report.pdfSha256Hash) {
      await recordAuditLog({
        actorUserId: req.user!.id,
        action: "REPORT_CHECKSUM_MISMATCH",
        resourceType: "Report",
        resourceId: report.id,
        status: "FAILURE",
        correlationId: req.correlationId,
        ipAddress: req.ip,
        details: { expected: report.pdfSha256Hash, actual: actualSha256 },
      });
      throw new AppError(
        500,
        "REPORT_INTEGRITY_MISMATCH",
        "Stored PDF checksum verification failed; download blocked"
      );
    }

    await prisma.report.update({
      where: { id: report.id },
      data: {
        downloadCount: { increment: 1 },
        lastDownloadedAt: new Date(),
      },
    });

    await recordAuditLog({
      actorUserId: req.user!.id,
      action: "REPORT_DOWNLOADED",
      resourceType: "Report",
      resourceId: report.id,
      correlationId: req.correlationId,
      ipAddress: req.ip,
      details: { reportCode: report.reportCode, pdfSha256Hash: actualSha256 },
    });

    res.setHeader("Cache-Control", "private, no-store, no-cache, must-revalidate");
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="${report.reportCode}.pdf"`);
    res.setHeader("X-Report-SHA256", actualSha256);
    res.sendFile(resolvedPdf);
  } catch (err) {
    next(err);
  }
});
