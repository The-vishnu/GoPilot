import { beforeEach, describe, expect, it, vi } from "vitest";
import { TaskStatus } from "@prisma/client";

const mockPrisma = {
  repository: {
    findUnique: vi.fn()
  },
  task: {
    create: vi.fn(),
    findUnique: vi.fn(),
    update: vi.fn(),
    findMany: vi.fn(),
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

const { taskEventBus } = await import("../src/lib/events.js");
const {
  approveTask,
  canTransitionTask,
  createTask,
  rejectTask,
  transitionTaskStatus
} = await import("../src/services/task.service.js");

describe("task.service", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPrisma.$transaction.mockImplementation(
      async (callback: (tx: typeof mockPrisma) => Promise<unknown>) =>
        callback(mockPrisma)
    );
  });

  it("enforces valid TaskStatus state-machine transitions", () => {
    expect(canTransitionTask(TaskStatus.QUEUED, TaskStatus.PLANNING)).toBe(true);
    expect(canTransitionTask(TaskStatus.AWAITING_APPROVAL, TaskStatus.COMPLETED)).toBe(
      true
    );
    expect(canTransitionTask(TaskStatus.QUEUED, TaskStatus.COMPLETED)).toBe(false);
    expect(canTransitionTask(TaskStatus.COMPLETED, TaskStatus.IN_PROGRESS)).toBe(
      false
    );
  });

  it("creates a task and emits task.created event after transaction", async () => {
    mockPrisma.repository.findUnique.mockResolvedValue({
      id: "repo_1",
      name: "octocat/hello",
      url: "https://github.com/octocat/hello",
      defaultBranch: "main"
    });
    mockPrisma.task.create.mockResolvedValue({
      id: "task_1",
      repositoryId: "repo_1",
      title: "Fix bug",
      description: "Repro steps",
      status: TaskStatus.QUEUED
    });
    mockPrisma.taskEvent.create.mockResolvedValue({
      id: "evt_1",
      taskId: "task_1",
      type: "task.created",
      message: "Task created and queued",
      metadata: null,
      createdAt: new Date()
    });

    const received: string[] = [];
    const unsubscribe = taskEventBus.subscribeToTask("task_1", (event) => {
      received.push(event.type);
    });

    const task = await createTask({
      repositoryId: "repo_1",
      title: "Fix bug",
      description: "Repro steps"
    });

    unsubscribe();

    expect(task.id).toBe("task_1");
    expect(received).toEqual(["task.created"]);
  });

  it("rejects invalid transitions with 409 INVALID_TRANSITION", async () => {
    mockPrisma.task.findUnique.mockResolvedValue({
      id: "task_1",
      status: TaskStatus.QUEUED
    });

    await expect(
      transitionTaskStatus("task_1", TaskStatus.COMPLETED)
    ).rejects.toMatchObject({
      statusCode: 409,
      code: "INVALID_TRANSITION"
    });
  });

  it("approves AWAITING_APPROVAL tasks and transitions to COMPLETED", async () => {
    mockPrisma.task.findUnique.mockResolvedValue({
      id: "task_1",
      status: TaskStatus.AWAITING_APPROVAL
    });
    mockPrisma.task.update.mockResolvedValue({
      id: "task_1",
      status: TaskStatus.COMPLETED
    });
    mockPrisma.taskEvent.create.mockResolvedValue({
      id: "evt_2",
      taskId: "task_1",
      type: "task.approved",
      message: "Approved: Looks good",
      metadata: { decision: "approved" },
      createdAt: new Date()
    });

    const updated = await approveTask("task_1", "Looks good");
    expect(updated.status).toBe(TaskStatus.COMPLETED);
  });

  it("returns rejected tasks to IN_PROGRESS by default", async () => {
    mockPrisma.task.findUnique.mockResolvedValue({
      id: "task_1",
      status: TaskStatus.AWAITING_APPROVAL
    });
    mockPrisma.task.update.mockResolvedValue({
      id: "task_1",
      status: TaskStatus.IN_PROGRESS
    });
    mockPrisma.taskEvent.create.mockResolvedValue({
      id: "evt_3",
      taskId: "task_1",
      type: "task.rejected",
      message: "Rejected (rework): Add edge case test",
      metadata: { decision: "rejected" },
      createdAt: new Date()
    });

    const updated = await rejectTask("task_1", "Add edge case test");
    expect(updated.status).toBe(TaskStatus.IN_PROGRESS);
  });
});
