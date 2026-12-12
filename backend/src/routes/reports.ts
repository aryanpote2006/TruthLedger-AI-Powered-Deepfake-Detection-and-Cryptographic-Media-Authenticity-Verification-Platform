import fs from "fs";
import path from "path";
import { Router, Request, Response, NextFunction } from "express";
import { RoleName } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../db/prisma";
import { hasAnyRole, requireAuth } from "../middleware/auth";
import { AppError } from "../middleware/errorHandler";
import { recordAuditLog } from "../services/auditService";
import { generateAnalysisReport } from "../services/reportService";

export const reportsRouter = Router();

reportsRouter.post(
  "/generate",
  requireAuth,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { analysisId } = z.object({ analysisId: z.string().min(1) }).parse(req.body);
      const analysis = await prisma.analysis.findUnique({ where: { id: analysisId } });
      if (!analysis) {
        throw new AppError(404, "ANALYSIS_NOT_FOUND", "Analysis not found");
      }
      const isPrivileged = hasAnyRole(req.user!.role, RoleName.ADMIN, RoleName.INVESTIGATOR, RoleName.RESEARCHER);
      if (!isPrivileged && analysis.userId !== req.user!.id) {
        throw new AppError(403, "FORBIDDEN", "Not authorized to generate a report for this analysis");
      }

      const report = await generateAnalysisReport(analysisId, req.user!.id);
      await recordAuditLog({
        actorUserId: req.user!.id,
        action: "REPORT_GENERATED",
        resourceType: "Report",
        resourceId: report.id,
        correlationId: req.correlationId,
        ipAddress: req.ip,
      });

      res.status(201).json({ report });
    } catch (err) {
      next(err);
    }
  }
);

reportsRouter.get("/", requireAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const isPrivileged = hasAnyRole(req.user!.role, RoleName.ADMIN, RoleName.INVESTIGATOR, RoleName.RESEARCHER);
    const reports = await prisma.report.findMany({
      where: isPrivileged ? {} : { userId: req.user!.id },
      include: {
        media: { select: { id: true, originalFilename: true, modality: true, sha256Hash: true } },
        analysis: { select: { id: true, prediction: true, confidence: true, uncertaintyStatus: true } },
      },
      orderBy: { createdAt: "desc" },
      take: 100,
    });
    res.json({ reports });
  } catch (err) {
    next(err);
  }
});

reportsRouter.get("/:id", requireAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const report = await prisma.report.findUnique({
      where: { id: String(req.params.id) },
      include: {
        media: { select: { id: true, originalFilename: true, modality: true, sha256Hash: true } },
        analysis: true,
      },
    });
    if (!report) {
      throw new AppError(404, "REPORT_NOT_FOUND", "Report not found");
    }
    const isPrivileged = hasAnyRole(req.user!.role, RoleName.ADMIN, RoleName.INVESTIGATOR, RoleName.RESEARCHER);
    if (!isPrivileged && report.userId !== req.user!.id) {
      throw new AppError(403, "FORBIDDEN", "Access denied");
    }
    res.json({
      report: {
        ...report,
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
    const report = await prisma.report.findUnique({ where: { id: String(req.params.id) } });
    if (!report) {
      throw new AppError(404, "REPORT_NOT_FOUND", "Report not found");
    }
    const isPrivileged = hasAnyRole(req.user!.role, RoleName.ADMIN, RoleName.INVESTIGATOR, RoleName.RESEARCHER);
    if (!isPrivileged && report.userId !== req.user!.id) {
      throw new AppError(403, "FORBIDDEN", "Access denied");
    }
    if (!report.pdfPath || !fs.existsSync(report.pdfPath)) {
      throw new AppError(404, "REPORT_PDF_MISSING", "PDF report file not found on disk");
    }
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="${report.reportCode}.pdf"`);
    res.sendFile(path.resolve(report.pdfPath));
  } catch (err) {
    next(err);
  }
});
