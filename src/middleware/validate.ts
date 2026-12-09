import type { NextFunction, Request, Response } from "express";
import type { ZodType } from "zod";
import { AppError } from "../lib/errors.js";

export interface ValidationSchemas {
  body?: ZodType;
  params?: ZodType;
  query?: ZodType;
}

/**
 * Validates request body, route params, and query parameters using Zod schemas.
 * Validated values are stored on `res.locals.validated` to avoid mutating read-only Express 5 getters.
 */
export function validate(schemas: ValidationSchemas) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const validated: Record<string, unknown> =
      (res.locals.validated as Record<string, unknown> | undefined) ?? {};

    if (schemas.params) {
      const result = schemas.params.safeParse(req.params);
      if (!result.success) {
        next(
          new AppError(400, "Invalid route parameters", "VALIDATION_ERROR", result.error.issues)
        );
        return;
      }
      validated.params = result.data;
    }

    if (schemas.query) {
      const result = schemas.query.safeParse(req.query);
      if (!result.success) {
        next(
          new AppError(400, "Invalid query parameters", "VALIDATION_ERROR", result.error.issues)
        );
        return;
      }
      validated.query = result.data;
    }

    if (schemas.body) {
      const result = schemas.body.safeParse(req.body);
      if (!result.success) {
        next(
          new AppError(400, "Invalid request body", "VALIDATION_ERROR", result.error.issues)
        );
        return;
      }
      validated.body = result.data;
    }

    res.locals.validated = validated;
    next();
  };
}

/**
 * Retrieves validated request data populated by the `validate` middleware.
 */
export function getValidated<T>(res: Response, part: "body" | "params" | "query"): T {
  const store = res.locals.validated as Record<string, unknown> | undefined;
  return store?.[part] as T;
}
