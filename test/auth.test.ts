import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { decryptSecret, encryptSecret } from "../src/lib/crypto.js";

const storedSessions = new Map<
  string,
  {
    id: string;
    tokenHash: string;
    userId: string;
    expiresAt: Date;
    user: {
      id: string;
      githubId: number;
      username: string;
      name: string | null;
      avatarUrl: string | null;
      githubToken: string;
    };
  }
>();

const mockPrisma = {
  user: {
    upsert: vi.fn()
  },
  session: {
    create: vi.fn(),
    findUnique: vi.fn(),
    delete: vi.fn(),
    deleteMany: vi.fn()
  },
  repository: {
    findUnique: vi.fn(),
    findMany: vi.fn(),
    create: vi.fn(),
    delete: vi.fn()
  },
  task: {
    create: vi.fn(),
    findUnique: vi.fn(),
    findMany: vi.fn(),
    update: vi.fn(),
    count: vi.fn()
  },
  taskEvent: {
    create: vi.fn(),
    findMany: vi.fn()
  },
  $transaction: vi.fn()
};

vi.mock("../src/lib/prisma.js", () => ({
  prisma: mockPrisma
}));

const { createApp } = await import("../src/app.js");

describe("GitHub Authentication & Protected Issue Fetching", () => {
  const realFetch = globalThis.fetch;
  let server: http.Server;
  let baseUrl: string;

  beforeAll(async () => {
    const app = createApp();
    server = http.createServer(app);
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => resolve());
    });
    const address = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  });

  beforeEach(() => {
    vi.clearAllMocks();
    storedSessions.clear();

    mockPrisma.$transaction.mockImplementation(
      async (callback: (tx: typeof mockPrisma) => Promise<unknown>) =>
        callback(mockPrisma)
    );

    mockPrisma.user.upsert.mockImplementation(
      async (args: {
        create: {
          githubId: number;
          username: string;
          name: string | null;
          avatarUrl: string | null;
          githubToken: string;
        };
      }) => ({
        id: "user_1",
        githubId: args.create.githubId,
        username: args.create.username,
        name: args.create.name,
        avatarUrl: args.create.avatarUrl,
        githubToken: args.create.githubToken
      })
    );

    mockPrisma.session.create.mockImplementation(
      async (args: { data: { userId: string; tokenHash: string; expiresAt: Date } }) => {
        const record = {
          id: "sess_1",
          tokenHash: args.data.tokenHash,
          userId: args.data.userId,
          expiresAt: args.data.expiresAt,
          user: {
            id: "user_1",
            githubId: 42,
            username: "vishnu",
            name: "Vishnu",
            avatarUrl: "https://avatars.githubusercontent.com/u/42",
            githubToken: encryptSecret("ghp_user_secret_token")
          }
        };
        storedSessions.set(args.data.tokenHash, record);
        return record;
      }
    );

    mockPrisma.session.findUnique.mockImplementation(
      async (args: { where: { tokenHash: string } }) =>
        storedSessions.get(args.where.tokenHash) ?? null
    );

    mockPrisma.session.deleteMany.mockImplementation(
      async (args: { where: { tokenHash: string } }) => {
        storedSessions.delete(args.where.tokenHash);
        return { count: 1 };
      }
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("encrypts and decrypts GitHub tokens safely with AES-256-GCM", () => {
    const encrypted = encryptSecret("ghp_super_secret_123");
    expect(encrypted).not.toContain("ghp_super_secret_123");
    expect(decryptSecret(encrypted)).toBe("ghp_super_secret_123");
  });

  it("blocks unauthenticated issue and repo requests with 401 UNAUTHORIZED", async () => {
    const issuesRes = await realFetch(`${baseUrl}/api/repositories/octocat/hello/issues`);
    expect(issuesRes.status).toBe(401);
    const body = (await issuesRes.json()) as { code: string };
    expect(body.code).toBe("UNAUTHORIZED");

    const reposRes = await realFetch(`${baseUrl}/api/repositories/github/mine`);
    expect(reposRes.status).toBe(401);
  });

  it("authenticates user via POST /api/auth/token, fetches issues with user token, and logs out", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const target = String(input);
        if (target.startsWith(baseUrl)) {
          return realFetch(input, init);
        }

        const authHeader = (init?.headers as Record<string, string> | undefined)?.Authorization;

        if (target === "https://api.github.com/user") {
          expect(authHeader).toBe("Bearer ghp_user_secret_token");
          return new Response(
            JSON.stringify({
              id: 42,
              login: "vishnu",
              name: "Vishnu",
              avatar_url: "https://avatars.githubusercontent.com/u/42"
            }),
            { status: 200 }
          );
        }

        if (target.startsWith("https://api.github.com/repos/octocat/hello/issues")) {
          expect(authHeader).toBe("Bearer ghp_user_secret_token");
          return new Response(
            JSON.stringify([
              {
                number: 7,
                title: "Authenticated issue fetch works",
                body: "Private repo issue",
                state: "open",
                html_url: "https://github.com/octocat/hello/issues/7",
                labels: [{ name: "enhancement" }]
              }
            ]),
            { status: 200 }
          );
        }

        if (target.startsWith("https://api.github.com/user/repos")) {
          expect(authHeader).toBe("Bearer ghp_user_secret_token");
          return new Response(
            JSON.stringify([
              {
                name: "GoPilot",
                full_name: "vishnu/GoPilot",
                html_url: "https://github.com/vishnu/GoPilot",
                default_branch: "main",
                description: "AI engineering platform",
                private: true,
                owner: { login: "vishnu" }
              }
            ]),
            { status: 200 }
          );
        }

        return new Response("Not found", { status: 404 });
      })
    );

    const loginRes = await realFetch(`${baseUrl}/api/auth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: "ghp_user_secret_token" })
    });
    expect(loginRes.status).toBe(200);
    const loginBody = (await loginRes.json()) as {
      authenticated: boolean;
      sessionToken: string;
      user: { username: string };
    };
    expect(loginBody.authenticated).toBe(true);
    expect(loginBody.user.username).toBe("vishnu");

    const authHeaders = {
      Authorization: `Bearer ${loginBody.sessionToken}`
    };

    const meRes = await realFetch(`${baseUrl}/api/auth/me`, { headers: authHeaders });
    expect(meRes.status).toBe(200);
    const meBody = (await meRes.json()) as { user: { username: string } };
    expect(meBody.user.username).toBe("vishnu");

    const reposRes = await realFetch(`${baseUrl}/api/repositories/github/mine`, {
      headers: authHeaders
    });
    expect(reposRes.status).toBe(200);
    const reposBody = (await reposRes.json()) as {
      repositories: Array<{ fullName: string; isPrivate: boolean }>;
    };
    expect(reposBody.repositories[0]).toMatchObject({
      fullName: "vishnu/GoPilot",
      isPrivate: true
    });

    const issuesRes = await realFetch(`${baseUrl}/api/repositories/octocat/hello/issues`, {
      headers: authHeaders
    });
    expect(issuesRes.status).toBe(200);
    const issuesBody = (await issuesRes.json()) as {
      count: number;
      issues: Array<{ number: number; title: string }>;
    };
    expect(issuesBody.count).toBe(1);
    expect(issuesBody.issues[0].title).toBe("Authenticated issue fetch works");

    const logoutRes = await realFetch(`${baseUrl}/api/auth/logout`, {
      method: "POST",
      headers: authHeaders
    });
    expect(logoutRes.status).toBe(200);

    const afterLogoutRes = await realFetch(`${baseUrl}/api/auth/me`, {
      headers: authHeaders
    });
    expect(afterLogoutRes.status).toBe(401);
  });
});
