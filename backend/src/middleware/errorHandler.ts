import { NextFunction, Request, Response } from "express";
import { ZodError } from "zod";
import { logger } from "../utils/logger";

export class AppError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly details?: unknown;

  constructor(statusCode: number, code: string, message: string, details?: unknown) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export function notFoundHandler(req: Request, res: Response): void {
  res.status(404).json({
    error: {
      code: "NOT_FOUND",
      message: `Route ${req.method} ${req.originalUrl} not found`,
      correlationId: req.correlationId,
    },
  });
}

export function errorHandler(
  err: unknown,
  req: Request,
  res: Response,
  _next: NextFunction
): void {
  if (err instanceof AppError) {
    res.status(err.statusCode).json({
      error: {
        code: err.code,
        message: err.message,
        details: err.details,
        correlationId: req.correlationId,
      },
    });
    return;
  }

  if (err instanceof ZodError) {
    res.status(400).json({
      error: {
        code: "VALIDATION_ERROR",
        message: "Request validation failed",
        details: err.flatten(),
        correlationId: req.correlationId,
      },
    });
    return;
  }

  if (err instanceof SyntaxError && "status" in err && (err as { status?: number }).status === 400) {
    res.status(400).json({
      error: {
        code: "INVALID_JSON",
        message: "Malformed JSON request payload",
        correlationId: req.correlationId,
      },
    });
    return;
  }

  if (err && typeof err === "object" && "type" in err && (err as { type?: string }).type === "entity.too.large") {
    res.status(413).json({
      error: {
        code: "PAYLOAD_TOO_LARGE",
        message: "Request body exceeds allowed size limit",
        correlationId: req.correlationId,
      },
    });
    return;
  }

  if (err && typeof err === "object" && "name" in err && (err as { name?: string }).name === "MulterError") {
    const mCode = (err as { code?: string }).code;
    if (mCode === "LIMIT_FILE_SIZE") {
      res.status(413).json({
        error: {
          code: "FILE_TOO_LARGE",
          message: "Uploaded file exceeds permitted size limit",
          correlationId: req.correlationId,
        },
      });
      return;
    }
    res.status(400).json({
      error: {
        code: "UPLOAD_VALIDATION_ERROR",
        message: "Multipart upload rejected by server constraints",
        correlationId: req.correlationId,
      },
    });
    return;
  }

  if (err && typeof err === "object" && "name" in err && (err as { name?: string }).name === "PrismaClientKnownRequestError") {
    const pCode = (err as { code?: string }).code;
    if (pCode === "P2025") {
      res.status(404).json({
        error: { code: "NOT_FOUND", message: "Requested record was not found", correlationId: req.correlationId },
      });
      return;
    }
    if (pCode === "P2002") {
      res.status(409).json({
        error: { code: "CONFLICT", message: "Resource already exists or violates uniqueness constraint", correlationId: req.correlationId },
      });
      return;
    }
    if (pCode === "P2003") {
      res.status(400).json({
        error: { code: "INVALID_REFERENCE", message: "Referenced record does not exist", correlationId: req.correlationId },
      });
      return;
    }
  }

  if (err && typeof err === "object" && "name" in err && (err as { name?: string }).name === "PrismaClientValidationError") {
    res.status(400).json({
      error: { code: "VALIDATION_ERROR", message: "Invalid query parameters", correlationId: req.correlationId },
    });
    return;
  }

  logger.error("unhandled_error", {
    correlationId: req.correlationId,
    error: err instanceof Error ? err.message : String(err),
  });

  res.status(500).json({
    error: {
      code: "INTERNAL_SERVER_ERROR",
      message: "An unexpected server error occurred",
      correlationId: req.correlationId,
    },
  });
}
