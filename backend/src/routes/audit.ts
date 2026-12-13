import { Router, Request, Response, NextFunction } from "express";
import { Prisma, RoleName } from "@prisma/client";
import { prisma } from "../db/prisma";
import { requireAuth, requireRoles } from "../middleware/auth";
import { AppError } from "../middleware/errorHandler";
import { parsePagination } from "../utils/securityHelpers";

export const auditRouter = Router();

const INVESTIGATOR_RESOURCE_TYPES = [
  "InvestigationCase",
  "Evidence",
  "ForensicRecord",
  "BlockchainRecord",
  "Media",
  "Report",
  "Analysis",
];

auditRouter.get(
  "/",
  requireAuth,
  requireRoles(RoleName.ADMIN, RoleName.INVESTIGATOR),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const isAdmin = req.user!.role === RoleName.ADMIN;
      const { page, limit, skip } = parsePagination(req.query, { defaultLimit: 25, maxLimit: 100 });
      const action = req.query.action ? String(req.query.action).trim() : undefined;
      const resourceType = req.query.resourceType ? String(req.query.resourceType).trim() : undefined;
      const status = req.query.status ? String(req.query.status).trim().toUpperCase() : undefined;
      const q = req.query.q ? String(req.query.q).trim().slice(0, 120) : undefined;
      const from = req.query.from ? new Date(String(req.query.from)) : null;
      const to = req.query.to ? new Date(String(req.query.to)) : null;

      if (
        !isAdmin &&
        resourceType &&
        !INVESTIGATOR_RESOURCE_TYPES.some((t) => t.toLowerCase() === resourceType.toLowerCase())
      ) {
        throw new AppError(
          403,
          "FORBIDDEN",
          "Investigators may only inspect investigation, evidence, forensic, blockchain, media, analysis, or report audit logs"
        );
      }

      const createdAt: Prisma.DateTimeFilter = {
        ...(from && !Number.isNaN(from.getTime()) ? { gte: from } : {}),
        ...(to && !Number.isNaN(to.getTime()) ? { lte: to } : {}),
      };

      const where: Prisma.AuditLogWhereInput = {
        AND: [
          isAdmin ? {} : { resourceType: { in: INVESTIGATOR_RESOURCE_TYPES } },
          ...(resourceType ? [{ resourceType: { equals: resourceType, mode: "insensitive" as const } }] : []),
          ...(action ? [{ action: { contains: action, mode: "insensitive" as const } }] : []),
          ...(status ? [{ status }] : []),
          ...(Object.keys(createdAt).length > 0 ? [{ createdAt }] : []),
          ...(q
            ? [
                {
                  OR: [
                    { action: { contains: q, mode: "insensitive" as const } },
                    { resourceType: { contains: q, mode: "insensitive" as const } },
                    { resourceId: { contains: q, mode: "insensitive" as const } },
                    { correlationId: { contains: q, mode: "insensitive" as const } },
                  ],
                },
              ]
            : []),
        ],
      };

      const [auditLogs, total] = await Promise.all([
        prisma.auditLog.findMany({
          where,
          include: { actor: { select: { email: true, fullName: true } } },
          orderBy: { createdAt: "desc" },
          skip,
          take: limit,
        }),
        prisma.auditLog.count({ where }),
      ]);

      res.json({
        auditLogs,
        scopedToInvestigatorEvidence: !isAdmin,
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
  }
);
