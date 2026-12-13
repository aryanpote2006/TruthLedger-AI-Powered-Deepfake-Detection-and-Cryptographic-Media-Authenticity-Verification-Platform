import { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";
import { RoleName } from "@prisma/client";
import { env } from "../config/env";
import { prisma } from "../db/prisma";
import { AppError } from "./errorHandler";

export interface AuthenticatedUser {
  id: string;
  email: string;
  fullName: string;
  role: RoleName;
  permissions: string[];
  isServiceAccount: boolean;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthenticatedUser;
    }
  }
}

export interface AccessTokenPayload {
  sub: string;
  role: RoleName;
  sid?: string;
  iatMs?: number;
  type: "access";
  iat?: number;
}

const JWT_VERIFY_OPTIONS = {
  algorithms: ["HS256"] as const,
  issuer: "truthledger",
  audience: "truthledger-api",
};

export function signAccessToken(
  userId: string,
  role: RoleName,
  sessionFamilyId?: string,
  minIssuedAtMs?: number
): string {
  const nowMs = Date.now();
  const iatMs = minIssuedAtMs && nowMs <= minIssuedAtMs ? minIssuedAtMs + 1 : nowMs;
  return jwt.sign(
    {
      sub: userId,
      role,
      ...(sessionFamilyId ? { sid: sessionFamilyId } : {}),
      iatMs,
      type: "access",
    },
    env.jwtAccessSecret,
    {
      algorithm: "HS256",
      issuer: "truthledger",
      audience: "truthledger-api",
      expiresIn: env.jwtAccessExpiresIn as jwt.SignOptions["expiresIn"],
    }
  );
}

export function signRefreshToken(userId: string, familyId: string, tokenId: string): string {
  return jwt.sign(
    { sub: userId, familyId, jti: tokenId, type: "refresh" },
    env.jwtRefreshSecret,
    {
      algorithm: "HS256",
      issuer: "truthledger",
      audience: "truthledger-api",
      expiresIn: env.jwtRefreshExpiresIn as jwt.SignOptions["expiresIn"],
    }
  );
}

export async function requireAuth(
  req: Request,
  _res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const authHeader = req.header("Authorization");
    let token: string | undefined;
    if (authHeader && authHeader.startsWith("Bearer ")) {
      token = authHeader.slice(7).trim();
    } else if (req.cookies?.accessToken) {
      token = String(req.cookies.accessToken);
    }

    if (!token) {
      throw new AppError(401, "UNAUTHORIZED", "Authentication token is required");
    }

    let decoded: AccessTokenPayload;
    try {
      decoded = jwt.verify(token, env.jwtAccessSecret, {
        algorithms: [...JWT_VERIFY_OPTIONS.algorithms],
        issuer: JWT_VERIFY_OPTIONS.issuer,
        audience: JWT_VERIFY_OPTIONS.audience,
      }) as AccessTokenPayload;
    } catch {
      throw new AppError(401, "INVALID_TOKEN", "Access token is invalid or expired");
    }

    if (decoded.type !== "access" || !decoded.sub) {
      throw new AppError(401, "INVALID_TOKEN", "Malformed access token");
    }

    const user = await prisma.user.findUnique({
      where: { id: decoded.sub },
      include: {
        role: {
          include: {
            permissions: { include: { permission: true } },
          },
        },
      },
    });

    if (!user) {
      throw new AppError(401, "USER_NOT_FOUND", "Authenticated user no longer exists");
    }

    if (user.isSuspended) {
      throw new AppError(
        403,
        "ACCOUNT_SUSPENDED",
        user.suspensionReason || "Your account has been suspended by an administrator"
      );
    }

    if (user.tokenValidAfter) {
      const issuedMs =
        typeof decoded.iatMs === "number"
          ? decoded.iatMs
          : typeof decoded.iat === "number"
            ? decoded.iat * 1000
            : 0;
      if (issuedMs < user.tokenValidAfter.getTime()) {
        throw new AppError(401, "TOKEN_REVOKED", "Session was invalidated; please sign in again");
      }
    }

    if (decoded.sid) {
      const activeSession = await prisma.refreshToken.findFirst({
        where: {
          familyId: decoded.sid,
          userId: user.id,
          revokedAt: null,
          expiresAt: { gt: new Date() },
        },
        select: { id: true },
      });
      if (!activeSession) {
        throw new AppError(401, "SESSION_REVOKED", "Session has been logged out or revoked");
      }
    }

    req.user = {
      id: user.id,
      email: user.email,
      fullName: user.fullName,
      role: user.role.name,
      permissions: user.role.permissions.map((rp) => rp.permission.code),
      isServiceAccount: user.isServiceAccount,
    };

    next();
  } catch (err) {
    next(err);
  }
}

export function hasAnyRole(role: RoleName, ...allowedRoles: RoleName[]): boolean {
  return allowedRoles.includes(role);
}

export function requireRoles(...allowedRoles: RoleName[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      next(new AppError(401, "UNAUTHORIZED", "Authentication required"));
      return;
    }
    if (!allowedRoles.includes(req.user.role)) {
      next(
        new AppError(
          403,
          "FORBIDDEN",
          `Role ${req.user.role} is not authorized to access this resource`
        )
      );
      return;
    }
    next();
  };
}

export function requirePermissions(...required: string[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      next(new AppError(401, "UNAUTHORIZED", "Authentication required"));
      return;
    }
    const missing = required.filter((p) => !req.user!.permissions.includes(p));
    if (missing.length > 0) {
      next(
        new AppError(
          403,
          "INSUFFICIENT_PERMISSIONS",
          `Missing required permission(s): ${missing.join(", ")}`
        )
      );
      return;
    }
    next();
  };
}
