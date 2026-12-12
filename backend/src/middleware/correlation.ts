import crypto from "crypto";
import { NextFunction, Request, Response } from "express";
import { logger } from "../utils/logger";

declare global {
  namespace Express {
    interface Request {
      correlationId?: string;
    }
  }
}

export function correlationMiddleware(req: Request, res: Response, next: NextFunction): void {
  const incoming = req.header("X-Correlation-ID");
  const correlationId = incoming && incoming.length <= 128 ? incoming : crypto.randomUUID();
  req.correlationId = correlationId;
  res.setHeader("X-Correlation-ID", correlationId);

  const startedAt = Date.now();
  res.on("finish", () => {
    logger.info("http_request", {
      correlationId,
      method: req.method,
      path: req.originalUrl,
      statusCode: res.statusCode,
      durationMs: Date.now() - startedAt,
    });
  });

  next();
}
