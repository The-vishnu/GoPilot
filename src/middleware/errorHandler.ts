import type { NextFunction, Request, Response } from "express";
import { AppError, isPrismaKnownError } from "../lib/errors.js";

/**
 * Handles unmatched routes with a consistent JSON 404 payload.
 */
export function notFoundHandler(req: Request, res: Response): void {
  res.status(404).json({
    error: `Route not found: ${req.method} ${req.originalUrl}`,
    code: "NOT_FOUND"
  });
}

/**
 * Centralized Express error handler normalizing AppError, Prisma errors, and unexpected failures.
 */
export function errorHandler(
  err: unknown,
  _req: Request,
  res: Response,
  _next: NextFunction
): void {
  if (err instanceof AppError) {
    res.status(err.statusCode).json({
      error: err.message,
      code: err.code,
      ...(err.details !== undefined ? { details: err.details } : {})
    });
    return;
  }

  if (isPrismaKnownError(err)) {
    if (err.code === "P2002") {
      res.status(409).json({
        error: "Resource already exists",
        code: "CONFLICT",
        details: err.meta
      });
      return;
    }

    if (err.code === "P2025") {
      res.status(404).json({
        error: "Requested resource was not found",
        code: "NOT_FOUND"
      });
      return;
    }

    if (err.code === "P2003") {
      res.status(400).json({
        error: "Invalid foreign key reference",
        code: "INVALID_REFERENCE"
      });
      return;
    }
  }

  if (err instanceof SyntaxError && "body" in err) {
    res.status(400).json({
      error: "Malformed JSON request body",
      code: "INVALID_JSON"
    });
    return;
  }

  const message =
    process.env.NODE_ENV === "production"
      ? "Internal server error"
      : err instanceof Error
        ? err.message
        : "Internal server error";

  if (process.env.NODE_ENV !== "test") {
    console.error("[GoPilot Error]", err);
  }

  res.status(500).json({
    error: message,
    code: "INTERNAL_ERROR"
  });
}
