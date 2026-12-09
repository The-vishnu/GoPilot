import { AppError } from "../lib/errors.js";

const GITHUB_API_BASE = "https://api.github.com";
const REQUEST_TIMEOUT_MS = 10_000;

export interface GitHubIssueSummary {
  number: number;
  title: string;
  body: string | null;
  state: string;
  htmlUrl: string;
  labels: string[];
  createdAt?: string;
  updatedAt?: string;
}

export interface GitHubIssueComment {
  id: number;
  author: string;
  body: string;
  createdAt: string;
}

export interface GitHubIssueDetail extends GitHubIssueSummary {
  author: string;
  comments: GitHubIssueComment[];
}

export interface GitHubRepoMetadata {
  owner: string;
  repo: string;
  fullName: string;
  htmlUrl: string;
  defaultBranch: string;
  description: string | null;
  isPrivate: boolean;
}

export interface FetchIssuesOptions {
  state?: "open" | "closed" | "all";
  page?: number;
  perPage?: number;
  token?: string;
}

function buildGitHubHeaders(userToken?: string): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "GoPilot-Platform"
  };

  const token = userToken?.trim() || process.env.GITHUB_TOKEN?.trim();
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  return headers;
}

async function githubFetchJson<T>(url: URL, userToken?: string): Promise<T> {
  const response = await fetch(url, {
    headers: buildGitHubHeaders(userToken),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  });

  if (!response.ok) {
    const remaining = response.headers.get("x-ratelimit-remaining");
    if (response.status === 403 && remaining === "0") {
      throw new AppError(
        429,
        "GitHub API rate limit exceeded. Sign in with GitHub or configure GITHUB_TOKEN.",
        "GITHUB_RATE_LIMIT"
      );
    }

    if (response.status === 401) {
      throw new AppError(
        401,
        "GitHub authentication token is invalid or expired. Please sign in again.",
        "INVALID_GITHUB_TOKEN"
      );
    }

    if (response.status === 404) {
      throw new AppError(404, "GitHub resource not found", "GITHUB_NOT_FOUND");
    }

    throw new AppError(
      response.status >= 400 && response.status < 500 ? response.status : 502,
      `GitHub API request failed with status ${response.status}`,
      "GITHUB_API_ERROR"
    );
  }

  return (await response.json()) as T;
}

/**
 * Extracts `{ owner, repo }` from a standard GitHub repository URL.
 */
export function parseGitHubUrl(rawUrl: string): { owner: string; repo: string } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new AppError(400, "Invalid repository URL", "VALIDATION_ERROR");
  }

  if (parsed.hostname !== "github.com" && parsed.hostname !== "www.github.com") {
    throw new AppError(400, "Only github.com repository URLs are supported", "VALIDATION_ERROR");
  }

  const segments = parsed.pathname
    .replace(/\.git$/i, "")
    .split("/")
    .filter(Boolean);

  if (segments.length < 2) {
    throw new AppError(
      400,
      "Repository URL must include owner and repository name",
      "VALIDATION_ERROR"
    );
  }

  return { owner: segments[0], repo: segments[1] };
}

interface RawGitHubIssue {
  number: number;
  title: string;
  body: string | null;
  state: string;
  html_url: string;
  created_at?: string;
  updated_at?: string;
  pull_request?: unknown;
  user?: { login?: string } | null;
  labels?: Array<{ name?: string } | string>;
}

function mapGitHubIssue(item: RawGitHubIssue): GitHubIssueSummary {
  const labels = (item.labels ?? [])
    .map((label) => (typeof label === "string" ? label : label.name ?? ""))
    .filter(Boolean);

  return {
    number: item.number,
    title: item.title,
    body: item.body ?? null,
    state: item.state,
    htmlUrl: item.html_url,
    labels,
    ...(item.created_at ? { createdAt: item.created_at } : {}),
    ...(item.updated_at ? { updatedAt: item.updated_at } : {})
  };
}

/**
 * Fetches non-PR issues for a GitHub repository.
 */
export async function fetchRepositoryIssues(
  owner: string,
  repo: string,
  options: FetchIssuesOptions = {}
): Promise<GitHubIssueSummary[]> {
  const url = new URL(`${GITHUB_API_BASE}/repos/${owner}/${repo}/issues`);
  url.searchParams.set("state", options.state ?? "open");
  url.searchParams.set("page", String(options.page ?? 1));
  url.searchParams.set("per_page", String(options.perPage ?? 30));

  const data = await githubFetchJson<unknown>(url, options.token);
  if (!Array.isArray(data)) {
    throw new AppError(502, "Unexpected GitHub API response", "GITHUB_API_ERROR");
  }

  return (data as RawGitHubIssue[])
    .filter((item) => !("pull_request" in item))
    .map(mapGitHubIssue);
}

/**
 * Fetches repository metadata such as canonical URL and default branch.
 */
export async function fetchRepositoryMetadata(
  owner: string,
  repo: string,
  token?: string
): Promise<GitHubRepoMetadata> {
  const url = new URL(`${GITHUB_API_BASE}/repos/${owner}/${repo}`);
  const data = await githubFetchJson<{
    full_name: string;
    html_url: string;
    default_branch: string;
    description: string | null;
    private: boolean;
  }>(url, token);

  return {
    owner,
    repo,
    fullName: data.full_name,
    htmlUrl: data.html_url,
    defaultBranch: data.default_branch,
    description: data.description ?? null,
    isPrivate: Boolean(data.private)
  };
}

/**
 * Lists GitHub repositories accessible to the authenticated user.
 */
export async function fetchUserRepositories(
  token: string,
  options: { page?: number; perPage?: number } = {}
): Promise<GitHubRepoMetadata[]> {
  const url = new URL(`${GITHUB_API_BASE}/user/repos`);
  url.searchParams.set("sort", "updated");
  url.searchParams.set("affiliation", "owner,collaborator,organization_member");
  url.searchParams.set("page", String(options.page ?? 1));
  url.searchParams.set("per_page", String(options.perPage ?? 30));

  const data = await githubFetchJson<
    Array<{
      name: string;
      full_name: string;
      html_url: string;
      default_branch: string;
      description: string | null;
      private: boolean;
      owner?: { login?: string };
    }>
  >(url, token);

  if (!Array.isArray(data)) {
    throw new AppError(502, "Unexpected GitHub API response", "GITHUB_API_ERROR");
  }

  return data.map((repo) => ({
    owner: repo.owner?.login ?? repo.full_name.split("/")[0] ?? "",
    repo: repo.name,
    fullName: repo.full_name,
    htmlUrl: repo.html_url,
    defaultBranch: repo.default_branch,
    description: repo.description ?? null,
    isPrivate: Boolean(repo.private)
  }));
}

/**
 * Fetches a single GitHub issue along with its comment thread.
 */
export async function fetchIssueDetails(
  owner: string,
  repo: string,
  issueNumber: number,
  token?: string
): Promise<GitHubIssueDetail> {
  const issueUrl = new URL(`${GITHUB_API_BASE}/repos/${owner}/${repo}/issues/${issueNumber}`);
  const commentsUrl = new URL(
    `${GITHUB_API_BASE}/repos/${owner}/${repo}/issues/${issueNumber}/comments`
  );
  commentsUrl.searchParams.set("per_page", "50");

  const [issueData, commentsData] = await Promise.all([
    githubFetchJson<RawGitHubIssue>(issueUrl, token),
    githubFetchJson<
      Array<{
        id: number;
        body?: string;
        created_at: string;
        user?: { login?: string } | null;
      }>
    >(commentsUrl, token)
  ]);

  if ("pull_request" in issueData) {
    throw new AppError(400, `Item #${issueNumber} is a pull request, not an issue`, "VALIDATION_ERROR");
  }

  return {
    ...mapGitHubIssue(issueData),
    author: issueData.user?.login ?? "unknown",
    comments: (Array.isArray(commentsData) ? commentsData : []).map((c) => ({
      id: c.id,
      author: c.user?.login ?? "unknown",
      body: c.body ?? "",
      createdAt: c.created_at
    }))
  };
}
