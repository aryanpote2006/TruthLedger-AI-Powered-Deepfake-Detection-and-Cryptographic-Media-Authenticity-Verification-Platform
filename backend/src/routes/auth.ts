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
  email: z.string().email(),
  password: z.string().min(1),
  totpCode: z.string().optional(),
  recoveryCode: z.string().optional(),
});

const refreshSchema = z.object({
  refreshToken: z.string().optional(),
});

const forgotSchema = z.object({
  email: z.string().email(),
});

const resetSchema = z.object({
  token: z.string().min(16),
  newPassword: z
    .string()
    .min(8)
    .max(128)
    .regex(/[A-Z]/, "Must contain uppercase letter")
    .regex(/[a-z]/, "Must contain lowercase letter")
    .regex(/[0-9]/, "Must contain digit"),
});

function refreshCookieOptions() {
  return {
    httpOnly: true,
    secure: env.cookieSecure,
    sameSite: "lax" as const,
    maxAge: 7 * 24 * 60 * 60 * 1000,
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
      await sendMail({
        to: user.email,
        subject: "Verify your TruthLedger account",
        text: `Welcome to TruthLedger, ${user.fullName}.\n\nVerify your email by opening: ${verifyUrl}\nOr use token: ${rawVerifyToken}\n\nThis link expires in 24 hours.`,
      });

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
      const { token } = z.object({ token: z.string().min(16) }).parse(req.body);
      const tokenHash = sha256Hex(token);

      const record = await prisma.emailVerification.findUnique({
        where: { tokenHash },
      });

      if (!record || record.usedAt || record.expiresAt < new Date()) {
        throw new AppError(400, "INVALID_VERIFICATION_TOKEN", "Verification token is invalid or expired");
      }

      await prisma.$transaction([
        prisma.emailVerification.update({
          where: { id: record.id },
          data: { usedAt: new Date() },
        }),
        prisma.user.update({
          where: { id: record.userId },
          data: { emailVerified: true },
        }),
      ]);

      await recordAuditLog({
        actorUserId: record.userId,
        action: "AUTH_EMAIL_VERIFIED",
        resourceType: "User",
        resourceId: record.userId,
        correlationId: req.correlationId,
        ipAddress: req.ip,
      });

      res.json({ message: "Email verified successfully" });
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

      if (!user || !(await verifyPassword(user.passwordHash, body.password))) {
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

      if (user.twoFactorEnabled) {
        let verified2fa = false;
        if (body.totpCode && user.twoFactorSecretEnc) {
          const secret = decryptSecret(user.twoFactorSecretEnc);
          verified2fa = authenticator.verify({ token: body.totpCode.trim(), secret });
        } else if (body.recoveryCode) {
          const codes = await prisma.recoveryCode.findMany({
            where: { userId: user.id, usedAt: null },
          });
          for (const rc of codes) {
            if (await verifyPassword(rc.codeHash, body.recoveryCode.trim().toUpperCase())) {
              await prisma.recoveryCode.update({
                where: { id: rc.id },
                data: { usedAt: new Date() },
              });
              verified2fa = true;
              break;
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
          throw new AppError(401, "INVALID_2FA_CODE", "Invalid two-factor or recovery code");
        }
      }

      const familyId = crypto.randomUUID();
      const tokenId = crypto.randomUUID();
      const refreshToken = signRefreshToken(user.id, familyId, tokenId);
      const accessToken = signAccessToken(user.id, user.role.name);

      await prisma.$transaction([
        prisma.refreshToken.create({
          data: {
            id: tokenId,
            userId: user.id,
            tokenHash: sha256Hex(refreshToken),
            familyId,
            ipAddress: req.ip || null,
            userAgent: req.get("user-agent") || null,
            expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
          },
        }),
        prisma.user.update({
          where: { id: user.id },
          data: { lastLoginAt: new Date() },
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
        decoded = jwt.verify(incomingToken, env.jwtRefreshSecret) as typeof decoded;
      } catch {
        throw new AppError(401, "INVALID_REFRESH_TOKEN", "Refresh token is invalid or expired");
      }

      if (decoded.type !== "refresh") {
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

      if (existing.expiresAt < new Date()) {
        throw new AppError(401, "REFRESH_TOKEN_EXPIRED", "Refresh token expired");
      }

      if (existing.user.isSuspended) {
        throw new AppError(403, "ACCOUNT_SUSPENDED", "Account suspended");
      }

      const nextTokenId = crypto.randomUUID();
      const nextRefreshToken = signRefreshToken(existing.userId, existing.familyId, nextTokenId);
      const nextAccessToken = signAccessToken(existing.userId, existing.user.role.name);

      await prisma.$transaction([
        prisma.refreshToken.update({
          where: { id: existing.id },
          data: { revokedAt: new Date(), replacedById: nextTokenId, lastUsedAt: new Date() },
        }),
        prisma.refreshToken.create({
          data: {
            id: nextTokenId,
            userId: existing.userId,
            tokenHash: sha256Hex(nextRefreshToken),
            familyId: existing.familyId,
            ipAddress: req.ip || null,
            userAgent: req.get("user-agent") || null,
            expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
          },
        }),
      ]);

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

authRouter.post("/logout", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const incomingToken = req.body?.refreshToken || req.cookies?.refreshToken;
    if (incomingToken) {
      const tokenHash = sha256Hex(String(incomingToken));
      await prisma.refreshToken.updateMany({
        where: { tokenHash, revokedAt: null },
        data: { revokedAt: new Date() },
      });
    }
    res.clearCookie("refreshToken", { path: "/api/v1/auth" });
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
        await prisma.passwordReset.create({
          data: {
            userId: user.id,
            tokenHash: sha256Hex(rawToken),
            expiresAt: new Date(Date.now() + 60 * 60 * 1000),
          },
        });
        const resetUrl = `${env.appUrl}/forgot-password?resetToken=${rawToken}`;
        await sendMail({
          to: user.email,
          subject: "TruthLedger Password Reset",
          text: `Reset your password at: ${resetUrl}\nReset token: ${rawToken}\nExpires in 1 hour.`,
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
      await prisma.$transaction([
        prisma.passwordReset.update({
          where: { id: record.id },
          data: { usedAt: new Date() },
        }),
        prisma.user.update({
          where: { id: record.userId },
          data: { passwordHash },
        }),
        prisma.refreshToken.updateMany({
          where: { userId: record.userId, revokedAt: null },
          data: { revokedAt: new Date() },
        }),
      ]);

      await recordAuditLog({
        actorUserId: record.userId,
        action: "AUTH_PASSWORD_RESET_COMPLETED",
        resourceType: "User",
        resourceId: record.userId,
        correlationId: req.correlationId,
        ipAddress: req.ip,
      });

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

authRouter.post("/2fa/setup", requireAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const secret = authenticator.generateSecret();
    const otpauthUrl = authenticator.keyuri(req.user!.email, "TruthLedger", secret);
    const qrDataUrl = await QRCode.toDataURL(otpauthUrl);

    await prisma.user.update({
      where: { id: req.user!.id },
      data: { twoFactorSecretEnc: encryptSecret(secret) },
    });

    res.json({ secret, otpauthUrl, qrDataUrl });
  } catch (err) {
    next(err);
  }
});

authRouter.post("/2fa/enable", requireAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { totpCode } = z.object({ totpCode: z.string().min(6).max(8) }).parse(req.body);
    const user = await prisma.user.findUnique({ where: { id: req.user!.id } });
    if (!user?.twoFactorSecretEnc) {
      throw new AppError(400, "TWO_FACTOR_NOT_INITIALIZED", "Run 2FA setup first");
    }

    const secret = decryptSecret(user.twoFactorSecretEnc);
    if (!authenticator.verify({ token: totpCode.trim(), secret })) {
      throw new AppError(400, "INVALID_2FA_CODE", "Invalid verification code");
    }

    const plainRecoveryCodes = generateRecoveryCodes(8);
    const hashedCodes = await Promise.all(
      plainRecoveryCodes.map(async (c) => ({
        userId: user.id,
        codeHash: await hashPassword(c),
      }))
    );

    await prisma.$transaction([
      prisma.recoveryCode.deleteMany({ where: { userId: user.id } }),
      prisma.recoveryCode.createMany({ data: hashedCodes }),
      prisma.user.update({
        where: { id: user.id },
        data: { twoFactorEnabled: true },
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

    res.json({
      message: "Two-factor authentication enabled",
      recoveryCodes: plainRecoveryCodes,
    });
  } catch (err) {
    next(err);
  }
});

authRouter.post("/2fa/disable", requireAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { password } = z.object({ password: z.string().min(1) }).parse(req.body);
    const user = await prisma.user.findUnique({ where: { id: req.user!.id } });
    if (!user || !(await verifyPassword(user.passwordHash, password))) {
      throw new AppError(401, "INVALID_PASSWORD", "Password verification failed");
    }

    await prisma.$transaction([
      prisma.recoveryCode.deleteMany({ where: { userId: user.id } }),
      prisma.user.update({
        where: { id: user.id },
        data: { twoFactorEnabled: false, twoFactorSecretEnc: null },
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

    res.json({ message: "Two-factor authentication disabled" });
  } catch (err) {
    next(err);
  }
});

authRouter.get("/sessions", requireAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sessions = await prisma.refreshToken.findMany({
      where: { userId: req.user!.id, revokedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { lastUsedAt: "desc" },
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
    await prisma.refreshToken.update({
      where: { id },
      data: { revokedAt: new Date() },
    });
    res.json({ message: "Session revoked" });
  } catch (err) {
    next(err);
  }
});
