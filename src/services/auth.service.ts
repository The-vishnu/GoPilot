import { prisma } from "../lib/prisma.js";
import { AppError } from "../lib/errors.js";
import {
  decryptSecret,
  encryptSecret,
  generateRandomToken,
  hashToken
} from "../lib/crypto.js";

const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 10_000;

export interface AuthenticatedUser {
  id: string;
  githubId: number;
  username: string;
  name: string | null;
  avatarUrl: string | null;
}

export interface AuthContext {
  user: AuthenticatedUser;
  githubToken: string;
}

/**
 * Builds the GitHub OAuth authorization URL for user login.
 */
export function buildGitHubOAuthUrl(state: string): string {
  const clientId = process.env.GITHUB_CLIENT_ID?.trim();
  if (!clientId) {
    throw new AppError(
      500,
      "GitHub OAuth is not configured (missing GITHUB_CLIENT_ID). Use POST /api/auth/token with a GitHub PAT or set GITHUB_CLIENT_ID.",
      "OAUTH_NOT_CONFIGURED"
    );
  }

  const port = process.env.PORT || "5000";
  const redirectUri =
    process.env.GITHUB_CALLBACK_URL?.trim() ||
    `http://localhost:${port}/api/auth/github/callback`;

  const url = new URL("https://github.com/login/oauth/authorize");
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("scope", "repo read:user");
  url.searchParams.set("state", state);

  return url.toString();
}

/**
 * Exchanges a GitHub OAuth authorization code for a user access token.
 */
export async function exchangeGitHubOAuthCode(code: string): Promise<string> {
  const clientId = process.env.GITHUB_CLIENT_ID?.trim();
  const clientSecret = process.env.GITHUB_CLIENT_SECRET?.trim();

  if (!clientId || !clientSecret) {
    throw new AppError(
      500,
      "GitHub OAuth requires GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET",
      "OAUTH_NOT_CONFIGURED"
    );
  }

  const response = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
      "User-Agent": "GoPilot-Platform"
    },
    body: JSON.stringify({
      client_id: clientId,
      client_secret: clientSecret,
      code
    }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  });

  if (!response.ok) {
    throw new AppError(502, "Failed to exchange GitHub OAuth code", "GITHUB_OAUTH_ERROR");
  }

  const data = (await response.json()) as {
    access_token?: string;
    error?: string;
    error_description?: string;
  };

  if (!data.access_token) {
    throw new AppError(
      401,
      data.error_description || data.error || "GitHub OAuth authorization failed",
      "GITHUB_OAUTH_ERROR"
    );
  }

  return data.access_token;
}

/**
 * Verifies a GitHub access token (OAuth or PAT) by fetching the GitHub user profile.
 */
export async function fetchAuthenticatedGitHubUser(accessToken: string): Promise<{
  githubId: number;
  username: string;
  name: string | null;
  avatarUrl: string | null;
}> {
  const response = await fetch("https://api.github.com/user", {
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${accessToken}`,
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "GoPilot-Platform"
    },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  });

  if (response.status === 401) {
    throw new AppError(401, "Invalid or expired GitHub token", "INVALID_GITHUB_TOKEN");
  }

  if (!response.ok) {
    throw new AppError(
      502,
      `Failed to verify GitHub user (status ${response.status})`,
      "GITHUB_API_ERROR"
    );
  }

  const data = (await response.json()) as {
    id: number;
    login: string;
    name?: string | null;
    avatar_url?: string | null;
  };

  return {
    githubId: data.id,
    username: data.login,
    name: data.name ?? null,
    avatarUrl: data.avatar_url ?? null
  };
}

/**
 * Authenticates a user using a verified GitHub token, upserts User, and issues a Session.
 */
export async function loginWithGitHubToken(githubAccessToken: string): Promise<{
  user: AuthenticatedUser;
  sessionToken: string;
  expiresAt: Date;
}> {
  const profile = await fetchAuthenticatedGitHubUser(githubAccessToken);
  const encryptedToken = encryptSecret(githubAccessToken);
  const rawSessionToken = generateRandomToken(32);
  const tokenHash = hashToken(rawSessionToken);
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);

  const user = await prisma.$transaction(async (tx) => {
    const upserted = await tx.user.upsert({
      where: { githubId: profile.githubId },
      update: {
        username: profile.username,
        name: profile.name,
        avatarUrl: profile.avatarUrl,
        githubToken: encryptedToken
      },
      create: {
        githubId: profile.githubId,
        username: profile.username,
        name: profile.name,
        avatarUrl: profile.avatarUrl,
        githubToken: encryptedToken
      },
      select: {
        id: true,
        githubId: true,
        username: true,
        name: true,
        avatarUrl: true
      }
    });

    await tx.session.create({
      data: {
        userId: upserted.id,
        tokenHash,
        expiresAt
      }
    });

    return upserted;
  });

  return { user, sessionToken: rawSessionToken, expiresAt };
}

/**
 * Resolves an active Session token into the authenticated user and decrypted GitHub token.
 */
export async function getUserFromSessionToken(
  rawSessionToken: string
): Promise<AuthContext | null> {
  const tokenHash = hashToken(rawSessionToken);

  const session = await prisma.session.findUnique({
    where: { tokenHash },
    include: {
      user: {
        select: {
          id: true,
          githubId: true,
          username: true,
          name: true,
          avatarUrl: true,
          githubToken: true
        }
      }
    }
  });

  if (!session) {
    return null;
  }

  if (session.expiresAt.getTime() <= Date.now()) {
    await prisma.session.delete({ where: { id: session.id } }).catch(() => undefined);
    return null;
  }

  return {
    user: {
      id: session.user.id,
      githubId: session.user.githubId,
      username: session.user.username,
      name: session.user.name,
      avatarUrl: session.user.avatarUrl
    },
    githubToken: decryptSecret(session.user.githubToken)
  };
}

/**
 * Revokes a session token on logout.
 */
export async function revokeSession(rawSessionToken: string): Promise<void> {
  const tokenHash = hashToken(rawSessionToken);
  await prisma.session.deleteMany({
    where: { tokenHash }
  });
}
