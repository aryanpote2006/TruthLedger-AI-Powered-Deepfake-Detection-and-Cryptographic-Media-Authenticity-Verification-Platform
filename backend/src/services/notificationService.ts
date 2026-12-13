import { Prisma } from "@prisma/client";
import { prisma } from "../db/prisma";
import { AppError } from "../middleware/errorHandler";
import { sendMail } from "./emailService";
import { EmailTemplatePayload, renderEmailTemplate } from "./emailTemplates";
import { ensureQueuesReady, QUEUE_NAMES } from "./queueService";
import { logger } from "../utils/logger";

export type NotificationCategory =
  | "ACCOUNT"
  | "ANALYSIS"
  | "FORENSICS"
  | "BLOCKCHAIN"
  | "REPORTS"
  | "SECURITY"
  | "SYSTEM";

export type PreferenceToggleKey =
  | "analysisCompleted"
  | "analysisFailed"
  | "forensicsCompleted"
  | "reportReady"
  | "blockchainUpdates"
  | "securityAlerts";

const SENSITIVE_META_KEYS = new Set([
  "storagepath",
  "privatekey",
  "password",
  "token",
  "gps",
  "latitude",
  "longitude",
  "sensitivemetadata",
]);

function sanitizeNotificationMetadata(input?: Record<string, unknown>): Record<string, unknown> {
  if (!input) return {};
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input)) {
    if (SENSITIVE_META_KEYS.has(k.toLowerCase())) continue;
    clean[k] = v;
  }
  return clean;
}

export async function getOrCreateNotificationPreferences(userId: string) {
  return prisma.notificationPreference.upsert({
    where: { userId },
    update: {},
    create: { userId },
  });
}

export async function updateNotificationPreferences(
  userId: string,
  patch: Partial<{
    emailEnabled: boolean;
    inAppEnabled: boolean;
    analysisCompleted: boolean;
    analysisFailed: boolean;
    forensicsCompleted: boolean;
    reportReady: boolean;
    blockchainUpdates: boolean;
    securityAlerts: boolean;
  }>
) {
  if (patch.securityAlerts === false) {
    throw new AppError(
      400,
      "SECURITY_ALERTS_MANDATORY",
      "Critical security alerts cannot be disabled to protect account integrity"
    );
  }
  await getOrCreateNotificationPreferences(userId);
  return prisma.notificationPreference.update({
    where: { userId },
    data: {
      ...(patch.emailEnabled !== undefined ? { emailEnabled: patch.emailEnabled } : {}),
      ...(patch.inAppEnabled !== undefined ? { inAppEnabled: patch.inAppEnabled } : {}),
      ...(patch.analysisCompleted !== undefined ? { analysisCompleted: patch.analysisCompleted } : {}),
      ...(patch.analysisFailed !== undefined ? { analysisFailed: patch.analysisFailed } : {}),
      ...(patch.forensicsCompleted !== undefined ? { forensicsCompleted: patch.forensicsCompleted } : {}),
      ...(patch.reportReady !== undefined ? { reportReady: patch.reportReady } : {}),
      ...(patch.blockchainUpdates !== undefined ? { blockchainUpdates: patch.blockchainUpdates } : {}),
      securityAlerts: true,
    },
  });
}

export async function dispatchNotification(params: {
  userId: string;
  userEmail?: string;
  type: string;
  category: NotificationCategory;
  title: string;
  message: string;
  eventKey?: string;
  metadata?: Record<string, unknown>;
  preferenceKey?: PreferenceToggleKey;
  emailTemplate?: EmailTemplatePayload;
  forceDirectEmail?: boolean;
  mandatorySecurity?: boolean;
}) {
  const isMandatory =
    Boolean(params.mandatorySecurity) ||
    params.category === "SECURITY" ||
    params.preferenceKey === "securityAlerts";

  const prefs = await getOrCreateNotificationPreferences(params.userId);
  const categoryAllowed =
    isMandatory || !params.preferenceKey ? true : Boolean(prefs[params.preferenceKey]);

  const shouldCreateInApp = isMandatory || (prefs.inAppEnabled && categoryAllowed);
  const shouldSendEmail =
    Boolean(params.emailTemplate) && (isMandatory || (prefs.emailEnabled && categoryAllowed));

  if (params.eventKey) {
    const existing = await prisma.notification.findUnique({
      where: {
        userId_eventKey: {
          userId: params.userId,
          eventKey: params.eventKey,
        },
      },
    });
    if (existing) {
      return { deduplicated: true, notification: existing };
    }
  }

  let recipientEmail = params.userEmail;
  if (!recipientEmail && shouldSendEmail) {
    const u = await prisma.user.findUnique({
      where: { id: params.userId },
      select: { email: true },
    });
    recipientEmail = u?.email;
  }

  const initialEmailStatus = params.emailTemplate
    ? shouldSendEmail
      ? "PENDING"
      : "SKIPPED_PREF"
    : "NOT_APPLICABLE";

  let notification: Awaited<ReturnType<typeof prisma.notification.create>> | null = null;

  if (shouldCreateInApp || shouldSendEmail) {
    try {
      notification = await prisma.notification.create({
        data: {
          userId: params.userId,
          type: params.type,
          category: params.category,
          channel: shouldCreateInApp ? "IN_APP" : "EMAIL",
          title: params.title,
          message: params.message,
          eventKey: params.eventKey ?? null,
          emailStatus: initialEmailStatus,
          metadataJson: sanitizeNotificationMetadata(params.metadata) as Prisma.InputJsonValue,
          sentAt: new Date(),
        },
      });
    } catch (err) {
      if (
        params.eventKey &&
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === "P2002"
      ) {
        const dup = await prisma.notification.findUnique({
          where: {
            userId_eventKey: {
              userId: params.userId,
              eventKey: params.eventKey,
            },
          },
        });
        if (dup) {
          return { deduplicated: true, notification: dup };
        }
      }
      throw err;
    }
  }

  if (shouldSendEmail && params.emailTemplate && recipientEmail) {
    const rendered = renderEmailTemplate(params.emailTemplate);
    if (!params.forceDirectEmail) {
      try {
        const queues = await ensureQueuesReady(1500);
        await queues[QUEUE_NAMES.EMAIL_NOTIFICATIONS].add(
          `email-${params.type.toLowerCase()}`,
          {
            to: recipientEmail,
            subject: rendered.subject,
            text: rendered.text,
            html: rendered.html,
            notificationId: notification?.id,
          },
          {
            jobId: notification?.id ? `notif-email-${notification.id}` : undefined,
          }
        );
        if (notification) {
          notification = await prisma.notification.update({
            where: { id: notification.id },
            data: { emailStatus: "QUEUED" },
          });
        }
        return { deduplicated: false, notification, queued: true };
      } catch (qErr) {
        logger.warn("email_queue_fallback_direct", {
          type: params.type,
          reason: qErr instanceof Error ? qErr.message : String(qErr),
        });
      }
    }

    const res = await sendMail({
      to: recipientEmail,
      subject: rendered.subject,
      text: rendered.text,
      html: rendered.html,
    });
    if (notification) {
      notification = await prisma.notification.update({
        where: { id: notification.id },
        data: {
          emailStatus: res.delivered ? "SENT" : "FAILED",
          emailError: res.delivered ? null : res.error || "SMTP send error",
          sentAt: new Date(),
        },
      });
    }
    return { deduplicated: false, notification, delivered: res.delivered };
  }

  return { deduplicated: false, notification, skippedByPreference: !shouldCreateInApp && !shouldSendEmail };
}
