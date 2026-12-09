import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { TaskStatus } from "@prisma/client";
import { encryptSecret } from "../src/lib/crypto.js";

const mockPrisma = {
  session: {
    findUnique: vi.fn()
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

describe("GoPilot HTTP API", () => {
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
    mockPrisma.$transaction.mockImplementation(
      async (callback: (tx: typeof mockPrisma) => Promise<unknown>) =>
        callback(mockPrisma)
    );
  });

  it("GET /api returns service health", async () => {
    const res = await fetch(`${baseUrl}/api`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { status: string; service: string };
    expect(body.status).toBe("ok");
    expect(body.service).toBe("GoPilot");
  });

  it("returns 404 JSON on unknown routes", async () => {
    const res = await fetch(`${baseUrl}/api/non-existent`);
    expect(res.status).toBe(404);
    const body = (await res.json()) as { code: string };
    expect(body.code).toBe("NOT_FOUND");
  });

  it("requires auth on GET /api/repositories/:owner/:repo/issues and validates params when authenticated", async () => {
    const unauthRes = await fetch(`${baseUrl}/api/repositories/octocat/hello/issues`);
    expect(unauthRes.status).toBe(401);

    mockPrisma.session.findUnique.mockResolvedValue({
      id: "sess_1",
      tokenHash: "hash",
      userId: "user_1",
      expiresAt: new Date(Date.now() + 60_000),
      user: {
        id: "user_1",
        githubId: 1,
        username: "octocat",
        name: "Octocat",
        avatarUrl: null,
        githubToken: encryptSecret("ghp_test_token")
      }
    });

    const badRes = await fetch(`${baseUrl}/api/repositories/bad_owner!/repo/issues`, {
      headers: { Authorization: "Bearer test-session-token" }
    });
    expect(badRes.status).toBe(400);
    const badBody = (await badRes.json()) as { code: string };
    expect(badBody.code).toBe("VALIDATION_ERROR");
  });

  it("POST /api/repositories registers a new repository", async () => {
    mockPrisma.repository.findUnique.mockResolvedValue(null);
    mockPrisma.repository.create.mockResolvedValue({
      id: "repo_123",
      name: "octocat/hello-world",
      url: "https://github.com/octocat/hello-world",
      defaultBranch: "main"
    });

    const res = await fetch(`${baseUrl}/api/repositories`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        url: "https://github.com/octocat/hello-world",
        name: "octocat/hello-world",
        defaultBranch: "main",
        syncFromGitHub: false
      })
    });

    expect(res.status).toBe(201);
    const body = (await res.json()) as { repository: { id: string } };
    expect(body.repository.id).toBe("repo_123");
  });

  it("POST /api/tasks validates payload and creates a task", async () => {
    const badRes = await fetch(`${baseUrl}/api/tasks`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ repositoryId: "repo_123" })
    });
    expect(badRes.status).toBe(400);

    mockPrisma.repository.findUnique.mockResolvedValue({
      id: "repo_123",
      url: "https://github.com/octocat/hello-world"
    });
    mockPrisma.task.create.mockResolvedValue({
      id: "task_123",
      repositoryId: "repo_123",
      title: "Implement auth",
      description: "Add JWT validation",
      status: TaskStatus.QUEUED
    });
    mockPrisma.taskEvent.create.mockResolvedValue({
      id: "evt_123",
      taskId: "task_123",
      type: "task.created",
      message: "Task created and queued",
      metadata: null,
      createdAt: new Date()
    });

    const okRes = await fetch(`${baseUrl}/api/tasks`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        repositoryId: "repo_123",
        title: "Implement auth",
        description: "Add JWT validation"
      })
    });
    expect(okRes.status).toBe(201);
    const okBody = (await okRes.json()) as { task: { id: string; status: string } };
    expect(okBody.task.id).toBe("task_123");
    expect(okBody.task.status).toBe("QUEUED");
  });

  it("POST /api/tasks/:id/approve returns 409 if task is not AWAITING_APPROVAL", async () => {
    mockPrisma.task.findUnique.mockResolvedValue({
      id: "task_123",
      status: TaskStatus.QUEUED
    });

    const res = await fetch(`${baseUrl}/api/tasks/task_123/approve`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ note: "Ship it" })
    });

    expect(res.status).toBe(409);
    const body = (await res.json()) as { code: string };
    expect(body.code).toBe("INVALID_TRANSITION");
  });
});
