import { Router, Request, Response, NextFunction } from "express";
import { Prisma, RoleName } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../db/prisma";
import { requireAuth, requireRoles } from "../middleware/auth";
import { AppError } from "../middleware/errorHandler";
import { recordAuditLog } from "../services/auditService";
import {
  getOrCreateNotificationPreferences,
  updateNotificationPreferences,
} from "../services/notificationService";
import { parsePagination } from "../utils/securityHelpers";

export const notificationsRouter = Router();

const preferencesPatchSchema = z.object({
  emailEnabled: z.boolean().optional(),
  inAppEnabled: z.boolean().optional(),
  analysisCompleted: z.boolean().optional(),
  analysisFailed: z.boolean().optional(),
  forensicsCompleted: z.boolean().optional(),
  reportReady: z.boolean().optional(),
  blockchainUpdates: z.boolean().optional(),
  securityAlerts: z.boolean().optional(),
});

notificationsRouter.get("/", requireAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { page, limit, skip } = parsePagination(req.query, { defaultLimit: 20, maxLimit: 50 });
    const category = req.query.category ? String(req.query.category).toUpperCase() : undefined;
    const unreadOnly = req.query.unreadOnly === "true";
    const q = req.query.q ? String(req.query.q).trim().slice(0, 120) : undefined;

    const where: Prisma.NotificationWhereInput = {
      userId: req.user!.id,
      ...(category &&
      ["ACCOUNT", "ANALYSIS", "FORENSICS", "BLOCKCHAIN", "REPORTS", "SECURITY", "SYSTEM"].includes(
        category
      )
        ? { category }
        : {}),
      ...(unreadOnly ? { isRead: false } : {}),
      ...(q
        ? {
            OR: [
              { title: { contains: q, mode: "insensitive" } },
              { message: { contains: q, mode: "insensitive" } },
              { type: { contains: q, mode: "insensitive" } },
            ],
          }
        : {}),
    };

    const [notifications, total, unreadCount] = await Promise.all([
      prisma.notification.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip,
        take: limit,
      }),
      prisma.notification.count({ where }),
      prisma.notification.count({ where: { userId: req.user!.id, isRead: false } }),
    ]);

    res.json({
      notifications,
      unreadCount,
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

notificationsRouter.get(
  "/unread-count",
  requireAuth,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const unreadCount = await prisma.notification.count({
        where: { userId: req.user!.id, isRead: false },
      });
      res.json({ unreadCount });
    } catch (err) {
      next(err);
    }
  }
);

notificationsRouter.patch(
  "/read-all",
  requireAuth,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const result = await prisma.notification.updateMany({
        where: { userId: req.user!.id, isRead: false },
        data: { isRead: true, readAt: new Date() },
      });

      await recordAuditLog({
        actorUserId: req.user!.id,
        action: "NOTIFICATIONS_MARKED_ALL_READ",
        resourceType: "Notification",
        correlationId: req.correlationId,
        ipAddress: req.ip,
        details: { updatedCount: result.count },
      });

      res.json({ ok: true, updatedCount: result.count });
    } catch (err) {
      next(err);
    }
  }
);

notificationsRouter.get(
  "/preferences",
  requireAuth,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const preferences = await getOrCreateNotificationPreferences(req.user!.id);
      res.json({
        preferences,
        policyNote: "Critical security notifications remain active at all times for account protection.",
      });
    } catch (err) {
      next(err);
    }
  }
);

notificationsRouter.patch(
  "/preferences",
  requireAuth,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = preferencesPatchSchema.parse(req.body || {});
      const preferences = await updateNotificationPreferences(req.user!.id, body);

      await recordAuditLog({
        actorUserId: req.user!.id,
        action: "NOTIFICATION_PREFERENCES_UPDATED",
        resourceType: "NotificationPreference",
        resourceId: preferences.id,
        correlationId: req.correlationId,
        ipAddress: req.ip,
        details: body,
      });

      res.json({ preferences });
    } catch (err) {
      next(err);
    }
  }
);

notificationsRouter.get(
  "/admin/delivery",
  requireAuth,
  requireRoles(RoleName.ADMIN),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { page, limit, skip } = parsePagination(req.query, { defaultLimit: 25, maxLimit: 50 });
      const emailStatus = req.query.emailStatus ? String(req.query.emailStatus).toUpperCase() : undefined;

      const where: Prisma.NotificationWhereInput = {
        ...(emailStatus ? { emailStatus } : {}),
      };

      const [items, total, byStatus] = await Promise.all([
        prisma.notification.findMany({
          where,
          orderBy: { createdAt: "desc" },
          skip,
          take: limit,
          select: {
            id: true,
            userId: true,
            type: true,
            category: true,
            channel: true,
            title: true,
            emailStatus: true,
            emailError: true,
            isRead: true,
            sentAt: true,
            createdAt: true,
            user: { select: { email: true, role: { select: { name: true } } } },
          },
        }),
        prisma.notification.count({ where }),
        prisma.notification.groupBy({ by: ["emailStatus"], _count: { _all: true } }),
      ]);

      res.json({
        deliveries: items,
        summary: byStatus.map((s) => ({
          emailStatus: s.emailStatus ?? "NOT_APPLICABLE",
          count: s._count._all,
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
  }
);

notificationsRouter.patch(
  "/:id/read",
  requireAuth,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const id = String(req.params.id);
      const existing = await prisma.notification.findUnique({ where: { id } });
      if (!existing) {
        throw new AppError(404, "NOTIFICATION_NOT_FOUND", "Notification not found");
      }
      if (existing.userId !== req.user!.id) {
        throw new AppError(403, "FORBIDDEN", "Not authorized to modify this notification");
      }

      const updated = await prisma.notification.update({
        where: { id },
        data: { isRead: true, readAt: existing.readAt ?? new Date() },
      });

      await recordAuditLog({
        actorUserId: req.user!.id,
        action: "NOTIFICATION_MARKED_READ",
        resourceType: "Notification",
        resourceId: id,
        correlationId: req.correlationId,
        ipAddress: req.ip,
      });

      res.json({ ok: true, notification: updated });
    } catch (err) {
      next(err);
    }
  }
);
