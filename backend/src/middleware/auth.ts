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
  type: "access";
}

export function signAccessToken(userId: string, role: RoleName): string {
  return jwt.sign({ sub: userId, role, type: "access" }, env.jwtAccessSecret, {
    expiresIn: env.jwtAccessExpiresIn as jwt.SignOptions["expiresIn"],
  });
}

export function signRefreshToken(userId: string, familyId: string, tokenId: string): string {
  return jwt.sign({ sub: userId, familyId, jti: tokenId, type: "refresh" }, env.jwtRefreshSecret, {
    expiresIn: env.jwtRefreshExpiresIn as jwt.SignOptions["expiresIn"],
  });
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
      decoded = jwt.verify(token, env.jwtAccessSecret) as AccessTokenPayload;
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
