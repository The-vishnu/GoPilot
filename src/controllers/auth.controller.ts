import type { Request, Response } from "express";
import { generateRandomToken, safeEqualStrings } from "../lib/crypto.js";
import { AppError } from "../lib/errors.js";
import {
  extractSessionToken,
  getAuthContext,
  parseCookies,
  SESSION_COOKIE_NAME
} from "../middleware/auth.js";
import { getValidated } from "../middleware/validate.js";
import {
  buildGitHubOAuthUrl,
  exchangeGitHubOAuthCode,
  loginWithGitHubToken,
  revokeSession
} from "../services/auth.service.js";

const OAUTH_STATE_COOKIE = "gopilot_oauth_state";
const SESSION_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

function setSessionCookie(res: Response, sessionToken: string): void {
  res.cookie(SESSION_COOKIE_NAME, sessionToken, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    maxAge: SESSION_MAX_AGE_MS,
    path: "/"
  });
}

export function startGitHubOAuthHandler(_req: Request, res: Response): void {
  const state = generateRandomToken(24);
  const url = buildGitHubOAuthUrl(state);

  res.cookie(OAUTH_STATE_COOKIE, state, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    maxAge: 10 * 60 * 1000,
    path: "/"
  });

  res.redirect(url);
}

export async function githubOAuthCallbackHandler(
  req: Request,
  res: Response
): Promise<void> {
  const { code, state } = getValidated<{ code: string; state: string }>(res, "query");
  const cookies = parseCookies(req.headers.cookie);
  const expectedState = cookies[OAUTH_STATE_COOKIE];

  res.clearCookie(OAUTH_STATE_COOKIE, { path: "/" });

  if (!expectedState || !safeEqualStrings(expectedState, state)) {
    throw new AppError(400, "Invalid or expired OAuth state", "INVALID_OAUTH_STATE");
  }

  const githubAccessToken = await exchangeGitHubOAuthCode(code);
  const { user, sessionToken, expiresAt } =
    await loginWithGitHubToken(githubAccessToken);

  setSessionCookie(res, sessionToken);

  const frontendUrl = process.env.FRONTEND_URL?.trim();
  if (frontendUrl) {
    res.redirect(frontendUrl);
    return;
  }

  res.json({
    authenticated: true,
    user,
    expiresAt
  });
}

export async function loginWithTokenHandler(_req: Request, res: Response): Promise<void> {
  const { token } = getValidated<{ token: string }>(res, "body");
  const { user, sessionToken, expiresAt } = await loginWithGitHubToken(token);

  setSessionCookie(res, sessionToken);

  res.status(200).json({
    authenticated: true,
    user,
    sessionToken,
    expiresAt
  });
}

export function getMeHandler(_req: Request, res: Response): void {
  const auth = getAuthContext(res);
  res.json({ user: auth?.user });
}

export async function logoutHandler(req: Request, res: Response): Promise<void> {
  const token = extractSessionToken(req);
  if (token) {
    await revokeSession(token);
  }
  res.clearCookie(SESSION_COOKIE_NAME, { path: "/" });
  res.json({ authenticated: false });
}
