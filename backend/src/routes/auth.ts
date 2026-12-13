import crypto from "crypto";
import { Router, Request, Response, NextFunction } from "express";
import jwt from "jsonwebtoken";
import { authenticator } from "otplib";
import QRCode from "qrcode";
import { RoleName } from "@prisma/client";
import { z } from "zod";
import { env } from "../config/env";
import { prisma } from "../db/prisma";
import {
  requireAuth,
  signAccessToken,
  signRefreshToken,
} from "../middleware/auth";
import { AppError } from "../middleware/errorHandler";
import { authRateLimiter } from "../middleware/rateLimit";
import { recordAuditLog } from "../services/auditService";
import { sendMail } from "../services/emailService";
import { renderEmailTemplate } from "../services/emailTemplates";
import { dispatchNotification } from "../services/notificationService";
import {
  decryptSecret,
  encryptSecret,
  generateRecoveryCodes,
  generateSecureToken,
  hashPassword,
  sha256Hex,
  verifyPassword,
} from "../utils/crypto";

export const authRouter = Router();

const registerSchema = z.object({
  email: z.string().email().max(200),
  fullName: z.string().min(2).max(120),
  password: z
    .string()
    .min(8)
    .max(128)
    .regex(/[A-Z]/, "Password must contain at least one uppercase letter")
    .regex(/[a-z]/, "Password must contain at least one lowercase letter")
    .regex(/[0-9]/, "Password must contain at least one digit"),
});

const loginSchema = z.object({
  email: z.string().email().max(200),
  password: z.string().min(1).max(128),
  totpCode: z.string().max(16).optional(),
  recoveryCode: z.string().max(32).optional(),
});

const refreshSchema = z.object({
  refreshToken: z.string().optional(),
});

const forgotSchema = z.object({
  email: z.string().email().max(200),
});

const resetSchema = z.object({
  token: z.string().min(16).max(256),
  newPassword: z
    .string()
    .min(8)
    .max(128)
    .regex(/[A-Z]/, "Must contain uppercase letter")
    .regex(/[a-z]/, "Must contain lowercase letter")
    .regex(/[0-9]/, "Must contain digit"),
});

const JWT_VERIFY_REFRESH = {
  algorithms: ["HS256"] as jwt.Algorithm[],
  issuer: "truthledger",
  audience: "truthledger-api",
};

function parseRefreshTtlMs(): number {
  const raw = env.jwtRefreshExpiresIn.trim().toLowerCase();
  const match = raw.match(/^(\d+)(m|h|d)?$/);
  if (!match) return 7 * 24 * 60 * 60 * 1000;
  const n = Number(match[1]);
  const unit = match[2] || "d";
  const mult = unit === "m" ? 60_000 : unit === "h" ? 3_600_000 : 86_400_000;
  return Math.min(30 * 86_400_000, Math.max(60_000, n * mult));
}

const MAX_SESSION_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;
let dummyPasswordHashPromise: Promise<string> | null = null;
function getDummyPasswordHash(): Promise<string> {
  if (!dummyPasswordHashPromise) {
    dummyPasswordHashPromise = hashPassword("TruthLedgerTimingGuard!2026");
  }
  return dummyPasswordHashPromise;
}

function refreshCookieOptions() {
  return {
    httpOnly: true,
    secure: env.cookieSecure,
    sameSite: "lax" as const,
    maxAge: parseRefreshTtlMs(),
    path: "/api/v1/auth",
  };
}

function refreshCookieClearOptions() {
  return {
    httpOnly: true,
    secure: env.cookieSecure,
    sameSite: "lax" as const,
    path: "/api/v1/auth",
  };
}

authRouter.post(
  "/register",
  authRateLimiter,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = registerSchema.parse(req.body);
      const email = body.email.toLowerCase().trim();

      const existing = await prisma.user.findUnique({ where: { email } });
      if (existing) {
        throw new AppError(409, "EMAIL_EXISTS", "An account with this email already exists");
      }

      const userRole = await prisma.role.findUnique({ where: { name: RoleName.USER } });
      if (!userRole) {
        throw new AppError(500, "ROLE_SEED_MISSING", "Default USER role not seeded");
      }

      const passwordHash = await hashPassword(body.password);
      const rawVerifyToken = generateSecureToken(24);
      const verifyTokenHash = sha256Hex(rawVerifyToken);

      const user = await prisma.$transaction(async (tx) => {
        const created = await tx.user.create({
          data: {
            email,
            fullName: body.fullName.trim(),
            passwordHash,
            roleId: userRole.id,
          },
          include: { role: true },
        });
        await tx.emailVerification.create({
          data: {
            userId: created.id,
            tokenHash: verifyTokenHash,
            expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
          },
        });
        return created;
      });

      const verifyUrl = `${env.appUrl}/login?verifyToken=${rawVerifyToken}`;
      const renderedVerify = renderEmailTemplate({
        kind: "email_verification",
        fullName: user.fullName,
        verifyUrl,
        token: rawVerifyToken,
      });
      await sendMail({
        to: user.email,
        subject: renderedVerify.subject,
        text: renderedVerify.text,
        html: renderedVerify.html,
      });

      await dispatchNotification({
        userId: user.id,
        userEmail: user.email,
        type: "ACCOUNT_REGISTERED",
        category: "ACCOUNT",
        title: "Welcome to TruthLedger",
        message: "Account registered. Check Mailpit/inbox to verify your email address.",
        eventKey: `account-registered-${user.id}`,
      }).catch(() => undefined);

      await recordAuditLog({
        actorUserId: user.id,
        action: "AUTH_REGISTER",
        resourceType: "User",
        resourceId: user.id,
        correlationId: req.correlationId,
        ipAddress: req.ip,
        userAgent: req.get("user-agent"),
      });

      res.status(201).json({
        message: "Registration successful. Check your email to verify your account.",
        user: {
          id: user.id,
          email: user.email,
          fullName: user.fullName,
          role: user.role.name,
          emailVerified: user.emailVerified,
        },
      });
    } catch (err) {
      next(err);
    }
  }
);

authRouter.post(
  "/verify-email",
  authRateLimiter,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { token } = z.object({ token: z.string().min(16).max(256) }).parse(req.body);
      const tokenHash = sha256Hex(token);

      const record = await prisma.emailVerification.findUnique({
        where: { tokenHash },
      });

      if (!record || record.usedAt || record.expiresAt < new Date()) {
        throw new AppError(400, "INVALID_VERIFICATION_TOKEN", "Verification token is invalid or expired");
      }

      const claimed = await prisma.$transaction(async (tx) => {
        const resUpdate = await tx.emailVerification.updateMany({
          where: { id: record.id, usedAt: null, expiresAt: { gt: new Date() } },
          data: { usedAt: new Date() },
        });
        if (resUpdate.count !== 1) {
          return false;
        }
        await tx.user.update({
          where: { id: record.userId },
          data: { emailVerified: true },
        });
        return true;
      });
      if (!claimed) {
        throw new AppError(400, "INVALID_VERIFICATION_TOKEN", "Verification token has already been used or expired");
      }

      await recordAuditLog({
        actorUserId: record.userId,
        action: "AUTH_EMAIL_VERIFIED",
        resourceType: "User",
        resourceId: record.userId,
        correlationId: req.correlationId,
        ipAddress: req.ip,
      });

      const verifiedUser = await prisma.user.findUnique({
        where: { id: record.userId },
        select: { id: true, email: true, fullName: true },
      });
      if (verifiedUser) {
        await dispatchNotification({
          userId: verifiedUser.id,
          userEmail: verifiedUser.email,
          type: "EMAIL_VERIFIED",
          category: "ACCOUNT",
          title: "Email Verified — Welcome to TruthLedger",
          message: "Your email verification succeeded and full platform tools are enabled.",
          eventKey: `email-verified-${record.id}`,
          forceDirectEmail: true,
          emailTemplate: {
            kind: "welcome",
            fullName: verifiedUser.fullName,
          },
        }).catch(() => undefined);
      }

      res.json({ message: "Email verified successfully" });
    } catch (err) {
      next(err);
    }
  }
);

authRouter.post(
  "/resend-verification",
  authRateLimiter,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { email } = forgotSchema.parse(req.body);
      const user = await prisma.user.findUnique({ where: { email: email.toLowerCase().trim() } });

      if (user && !user.emailVerified && !user.isSuspended) {
        const rawVerifyToken = generateSecureToken(24);
        const verifyTokenHash = sha256Hex(rawVerifyToken);
        await prisma.$transaction([
          prisma.emailVerification.updateMany({
            where: { userId: user.id, usedAt: null },
            data: { usedAt: new Date() },
          }),
          prisma.emailVerification.create({
            data: {
              userId: user.id,
              tokenHash: verifyTokenHash,
              expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
            },
          }),
        ]);

        const verifyUrl = `${env.appUrl}/login?verifyToken=${rawVerifyToken}`;
        const renderedVerify = renderEmailTemplate({
          kind: "email_verification",
          fullName: user.fullName,
          verifyUrl,
          token: rawVerifyToken,
        });
        await sendMail({
          to: user.email,
          subject: renderedVerify.subject,
          text: renderedVerify.text,
          html: renderedVerify.html,
        });

        await recordAuditLog({
          actorUserId: user.id,
          action: "AUTH_VERIFICATION_RESENT",
          resourceType: "User",
          resourceId: user.id,
          correlationId: req.correlationId,
          ipAddress: req.ip,
        });
      }

      res.json({
        message: "If the account exists and is unverified, a verification link has been sent.",
      });
    } catch (err) {
      next(err);
    }
  }
);

authRouter.post(
  "/login",
  authRateLimiter,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = loginSchema.parse(req.body);
      const email = body.email.toLowerCase().trim();

      const user = await prisma.user.findUnique({
        where: { email },
        include: {
          role: { include: { permissions: { include: { permission: true } } } },
        },
      });

      const hashToVerify = user ? user.passwordHash : await getDummyPasswordHash();
      const passwordOk = await verifyPassword(hashToVerify, body.password);

      if (!user || !passwordOk) {
        await recordAuditLog({
          actorUserId: user?.id ?? null,
          action: "AUTH_LOGIN_FAILED",
          resourceType: "User",
          resourceId: user?.id ?? null,
          correlationId: req.correlationId,
          ipAddress: req.ip,
          userAgent: req.get("user-agent"),
          status: "FAILURE",
          details: { email },
        });
        throw new AppError(401, "INVALID_CREDENTIALS", "Invalid email or password");
      }

      if (user.isSuspended) {
        throw new AppError(
          403,
          "ACCOUNT_SUSPENDED",
          user.suspensionReason || "Account suspended"
        );
      }

      if (env.requireEmailVerification && !user.emailVerified) {
        throw new AppError(
          403,
          "EMAIL_NOT_VERIFIED",
          "Please verify your email address before signing in"
        );
      }

      let nextTotpStep: string | undefined;
      if (user.twoFactorEnabled) {
        if (user.twoFactorLockedUntil && user.twoFactorLockedUntil > new Date()) {
          throw new AppError(
            429,
            "TWO_FACTOR_LOCKED",
            "Too many failed two-factor attempts. Try again later or use a recovery code after cooldown."
          );
        }

        let verified2fa = false;
        if (body.totpCode && user.twoFactorSecretEnc) {
          const secret = decryptSecret(user.twoFactorSecretEnc);
          const cleanCode = body.totpCode.trim();
          const currentStep = String(Math.floor(Date.now() / 30000));
          if (user.lastTotpTimeStep !== currentStep && authenticator.verify({ token: cleanCode, secret })) {
            verified2fa = true;
            nextTotpStep = currentStep;
          }
        } else if (body.recoveryCode) {
          const codes = await prisma.recoveryCode.findMany({
            where: { userId: user.id, usedAt: null },
          });
          const candidateCode = body.recoveryCode.trim().toUpperCase();
          for (const rc of codes) {
            if (await verifyPassword(rc.codeHash, candidateCode)) {
              const claimed = await prisma.recoveryCode.updateMany({
                where: { id: rc.id, usedAt: null },
                data: { usedAt: new Date() },
              });
              verified2fa = claimed.count === 1;
              if (verified2fa) {
                break;
              }
            }
          }
        } else {
          res.status(200).json({
            requiresTwoFactor: true,
            message: "Two-factor authentication code required",
          });
          return;
        }

        if (!verified2fa) {
          const nextAttempts = (user.failed2faAttempts || 0) + 1;
          const lockedUntil = nextAttempts >= 5 ? new Date(Date.now() + 15 * 60 * 1000) : null;
          await prisma.user.update({
            where: { id: user.id },
            data: {
              failed2faAttempts: nextAttempts,
              ...(lockedUntil ? { twoFactorLockedUntil: lockedUntil } : {}),
            },
          });
          await recordAuditLog({
            actorUserId: user.id,
            action: "AUTH_2FA_FAILED",
            resourceType: "User",
            resourceId: user.id,
            correlationId: req.correlationId,
            ipAddress: req.ip,
            status: "FAILURE",
            details: { attempts: nextAttempts, locked: Boolean(lockedUntil) },
          });
          throw new AppError(401, "INVALID_2FA_CODE", "Invalid two-factor or recovery code");
        }
      }

      const familyId = crypto.randomUUID();
      const tokenId = crypto.randomUUID();
      const refreshToken = signRefreshToken(user.id, familyId, tokenId);
      const accessToken = signAccessToken(
        user.id,
        user.role.name,
        familyId,
        user.tokenValidAfter?.getTime()
      );

      await prisma.$transaction([
        prisma.refreshToken.create({
          data: {
            id: tokenId,
            userId: user.id,
            tokenHash: sha256Hex(refreshToken),
            familyId,
            ipAddress: req.ip || null,
            userAgent: req.get("user-agent") || null,
            expiresAt: new Date(Date.now() + parseRefreshTtlMs()),
          },
        }),
        prisma.user.update({
          where: { id: user.id },
          data: {
            lastLoginAt: new Date(),
            failed2faAttempts: 0,
            twoFactorLockedUntil: null,
            ...(nextTotpStep ? { lastTotpTimeStep: nextTotpStep } : {}),
          },
        }),
      ]);

      await recordAuditLog({
        actorUserId: user.id,
        action: "AUTH_LOGIN_SUCCESS",
        resourceType: "User",
        resourceId: user.id,
        correlationId: req.correlationId,
        ipAddress: req.ip,
        userAgent: req.get("user-agent"),
      });

      res.cookie("refreshToken", refreshToken, refreshCookieOptions());
      res.json({
        accessToken,
        refreshToken,
        user: {
          id: user.id,
          email: user.email,
          fullName: user.fullName,
          role: user.role.name,
          permissions: user.role.permissions.map((rp) => rp.permission.code),
          emailVerified: user.emailVerified,
          twoFactorEnabled: user.twoFactorEnabled,
        },
      });
    } catch (err) {
      next(err);
    }
  }
);

authRouter.post(
  "/refresh",
  authRateLimiter,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = refreshSchema.parse(req.body || {});
      const incomingToken = parsed.refreshToken || req.cookies?.refreshToken;
      if (!incomingToken) {
        throw new AppError(401, "MISSING_REFRESH_TOKEN", "Refresh token is required");
      }

      let decoded: { sub: string; familyId: string; jti: string; type: string };
      try {
        decoded = jwt.verify(incomingToken, env.jwtRefreshSecret, JWT_VERIFY_REFRESH) as typeof decoded;
      } catch {
        throw new AppError(401, "INVALID_REFRESH_TOKEN", "Refresh token is invalid or expired");
      }

      if (decoded.type !== "refresh" || !decoded.sub || !decoded.familyId || !decoded.jti) {
        throw new AppError(401, "INVALID_REFRESH_TOKEN", "Malformed refresh token");
      }

      const incomingHash = sha256Hex(incomingToken);
      const existing = await prisma.refreshToken.findUnique({
        where: { tokenHash: incomingHash },
        include: { user: { include: { role: true } } },
      });

      if (!existing) {
        throw new AppError(401, "REFRESH_TOKEN_NOT_FOUND", "Refresh session not found");
      }

      if (
        decoded.jti !== existing.id ||
        decoded.sub !== existing.userId ||
        decoded.familyId !== existing.familyId
      ) {
        await prisma.refreshToken.updateMany({
          where: { familyId: existing.familyId, revokedAt: null },
          data: { revokedAt: new Date() },
        });
        throw new AppError(401, "INVALID_REFRESH_TOKEN", "Refresh token claims mismatch");
      }

      // Reuse detection: revoke entire token family if a previously rotated token is replayed
      if (existing.revokedAt) {
        await prisma.refreshToken.updateMany({
          where: { familyId: existing.familyId, revokedAt: null },
          data: { revokedAt: new Date() },
        });
        await recordAuditLog({
          actorUserId: existing.userId,
          action: "AUTH_REFRESH_REUSE_DETECTED",
          resourceType: "RefreshToken",
          resourceId: existing.id,
          correlationId: req.correlationId,
          ipAddress: req.ip,
          status: "BLOCKED",
        });
        throw new AppError(401, "REFRESH_TOKEN_REUSED", "Refresh token reuse detected; session revoked");
      }

      const familyAnchor = await prisma.refreshToken.findFirst({
        where: { familyId: existing.familyId },
        orderBy: { createdAt: "asc" },
        select: { createdAt: true },
      });
      const absExpired =
        familyAnchor && Date.now() - familyAnchor.createdAt.getTime() > MAX_SESSION_LIFETIME_MS;

      if (existing.expiresAt < new Date() || absExpired) {
        await prisma.refreshToken.updateMany({
          where: { familyId: existing.familyId, revokedAt: null },
          data: { revokedAt: new Date() },
        });
        throw new AppError(401, "REFRESH_TOKEN_EXPIRED", "Refresh session expired; please sign in again");
      }

      if (existing.user.isSuspended) {
        throw new AppError(403, "ACCOUNT_SUSPENDED", "Account suspended");
      }

      if (
        existing.user.tokenValidAfter &&
        existing.createdAt < existing.user.tokenValidAfter
      ) {
        await prisma.refreshToken.updateMany({
          where: { familyId: existing.familyId, revokedAt: null },
          data: { revokedAt: new Date() },
        });
        throw new AppError(401, "REFRESH_TOKEN_REVOKED", "Session was invalidated after security event");
      }

      const nextTokenId = crypto.randomUUID();
      const nextRefreshToken = signRefreshToken(existing.userId, existing.familyId, nextTokenId);
      const nextAccessToken = signAccessToken(
        existing.userId,
        existing.user.role.name,
        existing.familyId,
        existing.user.tokenValidAfter?.getTime()
      );
      const maxCapDate = familyAnchor
        ? new Date(familyAnchor.createdAt.getTime() + MAX_SESSION_LIFETIME_MS)
        : new Date(Date.now() + MAX_SESSION_LIFETIME_MS);
      const nextExpiresAt = new Date(
        Math.min(Date.now() + parseRefreshTtlMs(), maxCapDate.getTime())
      );

      const rotated = await prisma.$transaction(async (tx) => {
        const resUpdate = await tx.refreshToken.updateMany({
          where: { id: existing.id, revokedAt: null },
          data: { revokedAt: new Date(), replacedById: nextTokenId, lastUsedAt: new Date() },
        });
        if (resUpdate.count !== 1) {
          return false;
        }
        await tx.refreshToken.create({
          data: {
            id: nextTokenId,
            userId: existing.userId,
            tokenHash: sha256Hex(nextRefreshToken),
            familyId: existing.familyId,
            ipAddress: req.ip || null,
            userAgent: req.get("user-agent") || null,
            expiresAt: nextExpiresAt,
          },
        });
        return true;
      });

      if (!rotated) {
        await prisma.refreshToken.updateMany({
          where: { familyId: existing.familyId, revokedAt: null },
          data: { revokedAt: new Date() },
        });
        await recordAuditLog({
          actorUserId: existing.userId,
          action: "AUTH_REFRESH_REUSE_DETECTED",
          resourceType: "RefreshToken",
          resourceId: existing.id,
          correlationId: req.correlationId,
          ipAddress: req.ip,
          status: "BLOCKED",
        });
        throw new AppError(401, "REFRESH_TOKEN_REUSED", "Refresh token reuse detected; session revoked");
      }

      res.cookie("refreshToken", nextRefreshToken, refreshCookieOptions());
      res.json({
        accessToken: nextAccessToken,
        refreshToken: nextRefreshToken,
      });
    } catch (err) {
      next(err);
    }
  }
);

authRouter.post("/logout", authRateLimiter, async (req: Request, res: Response, next: NextFunction) => {
  try {
    let actorId: string | null = null;
    const incomingToken = req.body?.refreshToken || req.cookies?.refreshToken;
    if (incomingToken) {
      const tokenHash = sha256Hex(String(incomingToken));
      const row = await prisma.refreshToken.findUnique({ where: { tokenHash } });
      if (row) {
        actorId = row.userId;
        await prisma.refreshToken.updateMany({
          where: { familyId: row.familyId, revokedAt: null },
          data: { revokedAt: new Date() },
        });
      }
    } else {
      const authHeader = req.header("Authorization");
      const rawJwt = authHeader?.startsWith("Bearer ") ? authHeader.slice(7).trim() : undefined;
      if (rawJwt) {
        try {
          const decoded = jwt.verify(rawJwt, env.jwtAccessSecret, {
            algorithms: ["HS256"],
            issuer: "truthledger",
            audience: "truthledger-api",
          }) as { sub?: string; sid?: string };
          if (decoded.sub) actorId = decoded.sub;
          if (decoded.sub && decoded.sid) {
            await prisma.refreshToken.updateMany({
              where: { familyId: decoded.sid, userId: decoded.sub, revokedAt: null },
              data: { revokedAt: new Date() },
            });
          } else if (decoded.sub) {
            await prisma.user.update({
              where: { id: decoded.sub },
              data: { tokenValidAfter: new Date() },
            });
          }
        } catch {
          // Ignore expired Bearer token during logout
        }
      }
    }

    if (actorId) {
      await recordAuditLog({
        actorUserId: actorId,
        action: "AUTH_LOGOUT",
        resourceType: "User",
        resourceId: actorId,
        correlationId: req.correlationId,
        ipAddress: req.ip,
      });
    }

    res.clearCookie("refreshToken", refreshCookieClearOptions());
    res.json({ message: "Logged out successfully" });
  } catch (err) {
    next(err);
  }
});

authRouter.post(
  "/forgot-password",
  authRateLimiter,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { email } = forgotSchema.parse(req.body);
      const user = await prisma.user.findUnique({ where: { email: email.toLowerCase().trim() } });

      if (user) {
        const rawToken = generateSecureToken(24);
        await prisma.$transaction([
          prisma.passwordReset.updateMany({
            where: { userId: user.id, usedAt: null },
            data: { usedAt: new Date() },
          }),
          prisma.passwordReset.create({
            data: {
              userId: user.id,
              tokenHash: sha256Hex(rawToken),
              expiresAt: new Date(Date.now() + 60 * 60 * 1000),
            },
          }),
        ]);
        const resetUrl = `${env.appUrl}/forgot-password?resetToken=${rawToken}`;
        const renderedReset = renderEmailTemplate({
          kind: "password_reset",
          fullName: user.fullName,
          resetUrl,
          token: rawToken,
        });
        await sendMail({
          to: user.email,
          subject: renderedReset.subject,
          text: renderedReset.text,
          html: renderedReset.html,
        });
        await recordAuditLog({
          actorUserId: user.id,
          action: "AUTH_PASSWORD_RESET_REQUESTED",
          resourceType: "User",
          resourceId: user.id,
          correlationId: req.correlationId,
          ipAddress: req.ip,
        });
      }

      res.json({
        message: "If an account exists for that email, password reset instructions have been dispatched.",
      });
    } catch (err) {
      next(err);
    }
  }
);

authRouter.post(
  "/reset-password",
  authRateLimiter,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { token, newPassword } = resetSchema.parse(req.body);
      const tokenHash = sha256Hex(token);

      const record = await prisma.passwordReset.findUnique({ where: { tokenHash } });
      if (!record || record.usedAt || record.expiresAt < new Date()) {
        throw new AppError(400, "INVALID_RESET_TOKEN", "Password reset token is invalid or expired");
      }

      const passwordHash = await hashPassword(newPassword);
      const claimedReset = await prisma.$transaction(async (tx) => {
        const resReset = await tx.passwordReset.updateMany({
          where: { id: record.id, usedAt: null, expiresAt: { gt: new Date() } },
          data: { usedAt: new Date() },
        });
        if (resReset.count !== 1) return false;
        await tx.user.update({
          where: { id: record.userId },
          data: { passwordHash, tokenValidAfter: new Date() },
        });
        await tx.refreshToken.updateMany({
          where: { userId: record.userId, revokedAt: null },
          data: { revokedAt: new Date() },
        });
        return true;
      });
      if (!claimedReset) {
        throw new AppError(400, "INVALID_RESET_TOKEN", "Password reset token has already been used or expired");
      }

      await recordAuditLog({
        actorUserId: record.userId,
        action: "AUTH_PASSWORD_RESET_COMPLETED",
        resourceType: "User",
        resourceId: record.userId,
        correlationId: req.correlationId,
        ipAddress: req.ip,
      });

      const resetUser = await prisma.user.findUnique({
        where: { id: record.userId },
        select: { id: true, email: true, fullName: true },
      });
      if (resetUser) {
        await dispatchNotification({
          userId: resetUser.id,
          userEmail: resetUser.email,
          type: "PASSWORD_RESET_COMPLETED",
          category: "SECURITY",
          preferenceKey: "securityAlerts",
          mandatorySecurity: true,
          forceDirectEmail: true,
          title: "Security Alert: Password Updated",
          message: "Your TruthLedger password was reset and active refresh sessions were revoked.",
          eventKey: `pw-reset-${record.id}`,
          emailTemplate: {
            kind: "security_alert",
            fullName: resetUser.fullName,
            eventSummary: "Password updated via recovery token",
            actionTimeIso: new Date().toISOString(),
          },
        }).catch(() => undefined);
      }

      res.json({ message: "Password updated successfully. Please log in again." });
    } catch (err) {
      next(err);
    }
  }
);

authRouter.get("/me", requireAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const user = await prisma.user.findUnique({
      where: { id: req.user!.id },
      include: { role: true },
    });
    if (!user) {
      throw new AppError(404, "USER_NOT_FOUND", "User not found");
    }
    res.json({
      user: {
        id: user.id,
        email: user.email,
        fullName: user.fullName,
        role: user.role.name,
        permissions: req.user!.permissions,
        emailVerified: user.emailVerified,
        twoFactorEnabled: user.twoFactorEnabled,
        lastLoginAt: user.lastLoginAt,
        createdAt: user.createdAt,
      },
    });
  } catch (err) {
    next(err);
  }
});

authRouter.post("/2fa/setup", authRateLimiter, requireAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const body = z
      .object({
        password: z.string().min(1).max(128),
        currentTotpCode: z.string().min(6).max(8).optional(),
      })
      .parse(req.body);

    const user = await prisma.user.findUnique({ where: { id: req.user!.id } });
    if (!user || !(await verifyPassword(user.passwordHash, body.password))) {
      throw new AppError(401, "INVALID_PASSWORD", "Current password verification failed");
    }

    if (user.twoFactorEnabled) {
      if (!user.twoFactorSecretEnc || !body.currentTotpCode) {
        throw new AppError(
          401,
          "CURRENT_2FA_REQUIRED",
          "Current two-factor code is required before rotating your authenticator secret"
        );
      }
      const existingSecret = decryptSecret(user.twoFactorSecretEnc);
      if (!authenticator.verify({ token: body.currentTotpCode.trim(), secret: existingSecret })) {
        throw new AppError(401, "INVALID_2FA_CODE", "Current two-factor verification failed");
      }
    }

    const secret = authenticator.generateSecret();
    const otpauthUrl = authenticator.keyuri(req.user!.email, "TruthLedger", secret);
    const qrDataUrl = await QRCode.toDataURL(otpauthUrl);

    await prisma.user.update({
      where: { id: req.user!.id },
      data: { pendingTwoFactorSecretEnc: encryptSecret(secret) },
    });

    await recordAuditLog({
      actorUserId: req.user!.id,
      action: "AUTH_2FA_SETUP_INITIATED",
      resourceType: "User",
      resourceId: req.user!.id,
      correlationId: req.correlationId,
      ipAddress: req.ip,
    });

    res.json({ secret, otpauthUrl, qrDataUrl });
  } catch (err) {
    next(err);
  }
});

authRouter.post("/2fa/enable", authRateLimiter, requireAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { totpCode } = z.object({ totpCode: z.string().min(6).max(8) }).parse(req.body);
    const user = await prisma.user.findUnique({
      where: { id: req.user!.id },
      include: { role: true },
    });
    const encryptedCandidate = user?.pendingTwoFactorSecretEnc || (!user?.twoFactorEnabled ? user?.twoFactorSecretEnc : null);
    if (!user || !encryptedCandidate) {
      throw new AppError(400, "TWO_FACTOR_NOT_INITIALIZED", "Run 2FA setup first");
    }

    const secret = decryptSecret(encryptedCandidate);
    const cleanCode = totpCode.trim();
    const currentStep = String(Math.floor(Date.now() / 30000));
    if (user.lastTotpTimeStep === currentStep || !authenticator.verify({ token: cleanCode, secret })) {
      throw new AppError(400, "INVALID_2FA_CODE", "Invalid verification code");
    }

    const plainRecoveryCodes = generateRecoveryCodes(8);
    const hashedCodes = await Promise.all(
      plainRecoveryCodes.map(async (c) => ({
        userId: user.id,
        codeHash: await hashPassword(c),
      }))
    );

    const nextFamilyId = crypto.randomUUID();
    const nextTokenId = crypto.randomUUID();
    const nowTime = new Date();
    const nextRefreshToken = signRefreshToken(user.id, nextFamilyId, nextTokenId);
    const nextAccessToken = signAccessToken(user.id, user.role.name, nextFamilyId, nowTime.getTime());

    await prisma.$transaction([
      prisma.recoveryCode.deleteMany({ where: { userId: user.id } }),
      prisma.recoveryCode.createMany({ data: hashedCodes }),
      prisma.refreshToken.updateMany({
        where: { userId: user.id, revokedAt: null },
        data: { revokedAt: nowTime },
      }),
      prisma.refreshToken.create({
        data: {
          id: nextTokenId,
          userId: user.id,
          tokenHash: sha256Hex(nextRefreshToken),
          familyId: nextFamilyId,
          ipAddress: req.ip || null,
          userAgent: req.get("user-agent") || null,
          expiresAt: new Date(Date.now() + parseRefreshTtlMs()),
        },
      }),
      prisma.user.update({
        where: { id: user.id },
        data: {
          twoFactorEnabled: true,
          twoFactorSecretEnc: encryptedCandidate,
          pendingTwoFactorSecretEnc: null,
          lastTotpTimeStep: currentStep,
          failed2faAttempts: 0,
          twoFactorLockedUntil: null,
          tokenValidAfter: nowTime,
        },
      }),
    ]);

    await recordAuditLog({
      actorUserId: user.id,
      action: "AUTH_2FA_ENABLED",
      resourceType: "User",
      resourceId: user.id,
      correlationId: req.correlationId,
      ipAddress: req.ip,
    });

    await dispatchNotification({
      userId: user.id,
      userEmail: user.email,
      type: "TWO_FACTOR_ENABLED",
      category: "SECURITY",
      preferenceKey: "securityAlerts",
      mandatorySecurity: true,
      forceDirectEmail: true,
      title: "Security Alert: 2FA Enabled",
      message: "TOTP two-factor authentication was enabled on your account.",
      emailTemplate: {
        kind: "security_alert",
        fullName: user.fullName,
        eventSummary: "TOTP Two-Factor Authentication Enabled",
        actionTimeIso: new Date().toISOString(),
      },
    }).catch(() => undefined);

    res.cookie("refreshToken", nextRefreshToken, refreshCookieOptions());
    res.json({
      message: "Two-factor authentication enabled; prior sessions were revoked",
      recoveryCodes: plainRecoveryCodes,
      accessToken: nextAccessToken,
      refreshToken: nextRefreshToken,
    });
  } catch (err) {
    next(err);
  }
});

authRouter.post("/2fa/disable", authRateLimiter, requireAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { password } = z.object({ password: z.string().min(1).max(128) }).parse(req.body);
    const user = await prisma.user.findUnique({ where: { id: req.user!.id } });
    if (!user || !(await verifyPassword(user.passwordHash, password))) {
      throw new AppError(401, "INVALID_PASSWORD", "Password verification failed");
    }

    const nowTime = new Date();
    await prisma.$transaction([
      prisma.recoveryCode.deleteMany({ where: { userId: user.id } }),
      prisma.refreshToken.updateMany({
        where: { userId: user.id, revokedAt: null },
        data: { revokedAt: nowTime },
      }),
      prisma.user.update({
        where: { id: user.id },
        data: {
          twoFactorEnabled: false,
          twoFactorSecretEnc: null,
          pendingTwoFactorSecretEnc: null,
          failed2faAttempts: 0,
          twoFactorLockedUntil: null,
          tokenValidAfter: nowTime,
        },
      }),
    ]);

    await recordAuditLog({
      actorUserId: user.id,
      action: "AUTH_2FA_DISABLED",
      resourceType: "User",
      resourceId: user.id,
      correlationId: req.correlationId,
      ipAddress: req.ip,
    });

    await dispatchNotification({
      userId: user.id,
      userEmail: user.email,
      type: "TWO_FACTOR_DISABLED",
      category: "SECURITY",
      preferenceKey: "securityAlerts",
      mandatorySecurity: true,
      forceDirectEmail: true,
      title: "Security Alert: 2FA Disabled",
      message: "TOTP two-factor authentication was removed from your account.",
      emailTemplate: {
        kind: "security_alert",
        fullName: user.fullName,
        eventSummary: "TOTP Two-Factor Authentication Disabled",
        actionTimeIso: new Date().toISOString(),
      },
    }).catch(() => undefined);

    res.clearCookie("refreshToken", refreshCookieClearOptions());
    res.json({ message: "Two-factor authentication disabled; sessions invalidated" });
  } catch (err) {
    next(err);
  }
});

authRouter.get("/sessions", requireAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sessions = await prisma.refreshToken.findMany({
      where: { userId: req.user!.id, revokedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { lastUsedAt: "desc" },
      take: 50,
      select: {
        id: true,
        ipAddress: true,
        userAgent: true,
        lastUsedAt: true,
        createdAt: true,
        expiresAt: true,
      },
    });
    res.json({ sessions });
  } catch (err) {
    next(err);
  }
});

authRouter.delete("/sessions/:id", requireAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = String(req.params.id);
    const session = await prisma.refreshToken.findUnique({ where: { id } });
    if (!session || session.userId !== req.user!.id) {
      throw new AppError(404, "SESSION_NOT_FOUND", "Session not found");
    }
    await prisma.refreshToken.updateMany({
      where: { familyId: session.familyId, userId: req.user!.id, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    await recordAuditLog({
      actorUserId: req.user!.id,
      action: "AUTH_SESSION_REVOKED",
      resourceType: "RefreshToken",
      resourceId: id,
      correlationId: req.correlationId,
      ipAddress: req.ip,
    });
    res.json({ message: "Session revoked" });
  } catch (err) {
    next(err);
  }
});
