import type { NextFunction, Request, Response } from "express";
import { AppError } from "../lib/errors.js";
import { getUserFromSessionToken, type AuthContext } from "../services/auth.service.js";

export const SESSION_COOKIE_NAME = "gopilot_session";

export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  if (!cookieHeader) return {};

  const result: Record<string, string> = {};
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      try {
        result[key] = decodeURIComponent(val);
      } catch {
        result[key] = val;
      }
    }
  }
  return result;
}

export function extractSessionToken(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (authHeader?.startsWith("Bearer ")) {
    const token = authHeader.slice(7).trim();
    if (token) return token;
  }

  const cookies = parseCookies(req.headers.cookie);
  return cookies[SESSION_COOKIE_NAME] || null;
}

async function resolveAuth(req: Request, res: Response): Promise<AuthContext | null> {
  const token = extractSessionToken(req);
  if (!token) return null;

  const context = await getUserFromSessionToken(token);
  if (context) {
    res.locals.auth = context;
  }
  return context;
}

/**
 * Enforces an authenticated GoPilot session before accessing protected endpoints.
 */
export async function requireAuth(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  const context = await resolveAuth(req, res);
  if (!context) {
    next(
      new AppError(
        401,
        "Authentication required. Sign in via /api/auth/github or POST /api/auth/token.",
        "UNAUTHORIZED"
      )
    );
    return;
  }
  next();
}

/**
 * Populates auth context when a valid session is present without failing anonymous requests.
 */
export async function optionalAuth(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  await resolveAuth(req, res);
  next();
}

export function getAuthContext(res: Response): AuthContext | undefined {
  return res.locals.auth as AuthContext | undefined;
}
