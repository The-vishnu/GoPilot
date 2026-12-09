import type { Request, Response } from "express";
import { getAuthContext } from "../middleware/auth.js";
import { getValidated } from "../middleware/validate.js";
import {
  fetchIssueDetails,
  fetchRepositoryIssues,
  fetchUserRepositories
} from "../services/github.service.js";
import {
  deleteRepository,
  getRepositoryById,
  listRepositories,
  registerRepository
} from "../services/repository.service.js";

export async function listMyGitHubRepositoriesHandler(
  _req: Request,
  res: Response
): Promise<void> {
  const auth = getAuthContext(res);
  const query = getValidated<{ page?: number; perPage?: number }>(res, "query");

  const repositories = await fetchUserRepositories(auth!.githubToken, query);
  res.json({
    username: auth!.user.username,
    count: repositories.length,
    repositories
  });
}

export async function getRepositoryIssues(_req: Request, res: Response): Promise<void> {
  const auth = getAuthContext(res);
  const { owner, repo } = getValidated<{ owner: string; repo: string }>(res, "params");
  const query = getValidated<{
    state?: "open" | "closed" | "all";
    page?: number;
    perPage?: number;
  }>(res, "query");

  const issues = await fetchRepositoryIssues(owner, repo, {
    ...query,
    token: auth?.githubToken
  });

  res.json({
    repository: `${owner}/${repo}`,
    count: issues.length,
    issues
  });
}

export async function getRepositoryIssueDetail(_req: Request, res: Response): Promise<void> {
  const auth = getAuthContext(res);
  const { owner, repo, issueNumber } = getValidated<{
    owner: string;
    repo: string;
    issueNumber: number;
  }>(res, "params");

  const issue = await fetchIssueDetails(owner, repo, issueNumber, auth?.githubToken);

  res.json({
    repository: `${owner}/${repo}`,
    issue
  });
}

export async function createRepositoryHandler(_req: Request, res: Response): Promise<void> {
  const auth = getAuthContext(res);
  const body = getValidated<{
    url: string;
    name?: string;
    defaultBranch?: string;
    syncFromGitHub?: boolean;
  }>(res, "body");

  const repository = await registerRepository({
    ...body,
    userId: auth?.user.id,
    githubToken: auth?.githubToken
  });
  res.status(201).json({ repository });
}

export async function listRepositoriesHandler(_req: Request, res: Response): Promise<void> {
  const auth = getAuthContext(res);
  const repositories = await listRepositories(auth?.user.id);
  res.json({
    count: repositories.length,
    repositories
  });
}

export async function getRepositoryHandler(_req: Request, res: Response): Promise<void> {
  const { id } = getValidated<{ id: string }>(res, "params");
  const repository = await getRepositoryById(id);
  res.json({ repository });
}

export async function deleteRepositoryHandler(_req: Request, res: Response): Promise<void> {
  const { id } = getValidated<{ id: string }>(res, "params");
  await deleteRepository(id);
  res.status(204).send();
}
