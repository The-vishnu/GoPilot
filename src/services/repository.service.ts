import { prisma } from "../lib/prisma.js";
import { AppError } from "../lib/errors.js";
import { fetchRepositoryMetadata, parseGitHubUrl } from "./github.service.js";

export interface RegisterRepositoryInput {
  url: string;
  name?: string;
  defaultBranch?: string;
  syncFromGitHub?: boolean;
  userId?: string;
  githubToken?: string;
}

/**
 * Normalizes a GitHub repository URL to `https://github.com/owner/repo`.
 */
export function normalizeGitHubUrl(url: string): {
  owner: string;
  repo: string;
  canonicalUrl: string;
} {
  const { owner, repo } = parseGitHubUrl(url);
  return {
    owner,
    repo,
    canonicalUrl: `https://github.com/${owner}/${repo}`
  };
}

/**
 * Registers a repository in the database, optionally syncing metadata from GitHub.
 */
export async function registerRepository(input: RegisterRepositoryInput) {
  const { owner, repo, canonicalUrl } = normalizeGitHubUrl(input.url);

  const existing = await prisma.repository.findUnique({
    where: { url: canonicalUrl }
  });

  if (existing) {
    throw new AppError(
      409,
      `Repository ${owner}/${repo} is already registered`,
      "CONFLICT",
      { repositoryId: existing.id }
    );
  }

  let name = input.name?.trim() || `${owner}/${repo}`;
  let defaultBranch = input.defaultBranch?.trim() || "main";

  if (input.syncFromGitHub !== false && (!input.name || !input.defaultBranch)) {
    try {
      const metadata = await fetchRepositoryMetadata(owner, repo, input.githubToken);
      if (!input.name) name = metadata.fullName;
      if (!input.defaultBranch) defaultBranch = metadata.defaultBranch;
    } catch (error) {
      // Allow offline/unauthenticated registration when GitHub metadata cannot be fetched,
      // unless the repo explicitly returned 404.
      if (error instanceof AppError && error.statusCode === 404) {
        throw error;
      }
    }
  }

  return prisma.repository.create({
    data: {
      name,
      url: canonicalUrl,
      defaultBranch,
      ...(input.userId ? { userId: input.userId } : {})
    }
  });
}

/**
 * Lists all registered repositories with their task counts.
 */
export async function listRepositories(userId?: string) {
  return prisma.repository.findMany({
    ...(userId ? { where: { OR: [{ userId }, { userId: null }] } } : {}),
    orderBy: { createdAt: "desc" },
    include: {
      _count: {
        select: { tasks: true }
      }
    }
  });
}

/**
 * Fetches a single registered repository along with its recent tasks.
 */
export async function getRepositoryById(id: string) {
  const repo = await prisma.repository.findUnique({
    where: { id },
    include: {
      tasks: {
        orderBy: { createdAt: "desc" },
        take: 25
      },
      _count: {
        select: { tasks: true }
      }
    }
  });

  if (!repo) {
    throw new AppError(404, "Repository not found", "NOT_FOUND");
  }

  return repo;
}

/**
 * Deletes a registered repository and its cascaded tasks.
 */
export async function deleteRepository(id: string) {
  await prisma.repository.delete({
    where: { id }
  });
}
