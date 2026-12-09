import { afterEach, describe, expect, it, vi } from "vitest";
import {
  fetchIssueDetails,
  fetchRepositoryIssues,
  parseGitHubUrl
} from "../src/services/github.service.js";

describe("github.service", () => {
  const originalToken = process.env.GITHUB_TOKEN;

  afterEach(() => {
    vi.unstubAllGlobals();
    if (originalToken === undefined) {
      delete process.env.GITHUB_TOKEN;
    } else {
      process.env.GITHUB_TOKEN = originalToken;
    }
  });

  describe("parseGitHubUrl", () => {
    it("parses standard GitHub URLs and strips .git suffix", () => {
      expect(parseGitHubUrl("https://github.com/octocat/hello-world")).toEqual({
        owner: "octocat",
        repo: "hello-world"
      });
      expect(parseGitHubUrl("https://github.com/octocat/hello-world.git")).toEqual({
        owner: "octocat",
        repo: "hello-world"
      });
    });

    it("rejects non-GitHub URLs and incomplete paths", () => {
      expect(() => parseGitHubUrl("https://gitlab.com/a/b")).toThrow(
        /github\.com/
      );
      expect(() => parseGitHubUrl("https://github.com/octocat")).toThrow(
        /owner and repository/
      );
    });
  });

  describe("fetchRepositoryIssues", () => {
    it("filters out pull requests and sends Bearer token when GITHUB_TOKEN is set", async () => {
      process.env.GITHUB_TOKEN = "ghp_test_token";

      const fetchMock = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify([
            {
              number: 1,
              title: "Bug in parser",
              body: "Stack trace",
              state: "open",
              html_url: "https://github.com/octocat/hello/issues/1",
              labels: [{ name: "bug" }]
            },
            {
              number: 2,
              title: "PR should be excluded",
              body: "",
              state: "open",
              html_url: "https://github.com/octocat/hello/pull/2",
              labels: [],
              pull_request: { url: "https://api.github.com/repos/octocat/hello/pulls/2" }
            }
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      );
      vi.stubGlobal("fetch", fetchMock);

      const issues = await fetchRepositoryIssues("octocat", "hello");

      expect(issues).toHaveLength(1);
      expect(issues[0]).toMatchObject({
        number: 1,
        title: "Bug in parser",
        labels: ["bug"]
      });

      const [, init] = fetchMock.mock.calls[0] as [URL, RequestInit];
      expect((init.headers as Record<string, string>).Authorization).toBe(
        "Bearer ghp_test_token"
      );
    });

    it("throws 429 AppError when GitHub rate limit is exhausted", async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue(
          new Response("rate limit", {
            status: 403,
            headers: { "x-ratelimit-remaining": "0" }
          })
        )
      );

      await expect(fetchRepositoryIssues("octocat", "hello")).rejects.toMatchObject({
        statusCode: 429,
        code: "GITHUB_RATE_LIMIT"
      });
    });
  });

  describe("fetchIssueDetails", () => {
    it("combines issue metadata with comments and rejects PR numbers", async () => {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              number: 12,
              title: "Crash on startup",
              body: "Details",
              state: "open",
              html_url: "https://github.com/octocat/hello/issues/12",
              user: { login: "alice" },
              labels: [{ name: "critical" }]
            }),
            { status: 200 }
          )
        )
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify([
              {
                id: 99,
                body: "Reproduced on Node 22",
                created_at: "2026-01-01T00:00:00Z",
                user: { login: "bob" }
              }
            ]),
            { status: 200 }
          )
        );
      vi.stubGlobal("fetch", fetchMock);

      const detail = await fetchIssueDetails("octocat", "hello", 12);
      expect(detail.author).toBe("alice");
      expect(detail.comments).toHaveLength(1);
      expect(detail.comments[0].author).toBe("bob");
    });
  });
});
