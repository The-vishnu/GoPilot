import { TaskStatus, type Prisma, type TaskEvent } from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import { AppError } from "../lib/errors.js";
import { taskEventBus } from "../lib/events.js";
import { fetchIssueDetails, parseGitHubUrl } from "./github.service.js";

/**
 * Finite state machine governing valid TaskStatus transitions.
 */
export const ALLOWED_TASK_TRANSITIONS: Record<TaskStatus, readonly TaskStatus[]> = {
  [TaskStatus.QUEUED]: [TaskStatus.PLANNING, TaskStatus.CANCELLED, TaskStatus.FAILED],
  [TaskStatus.PLANNING]: [TaskStatus.IN_PROGRESS, TaskStatus.FAILED, TaskStatus.CANCELLED],
  [TaskStatus.IN_PROGRESS]: [TaskStatus.TESTING, TaskStatus.FAILED, TaskStatus.CANCELLED],
  [TaskStatus.TESTING]: [
    TaskStatus.REVIEW,
    TaskStatus.IN_PROGRESS,
    TaskStatus.FAILED,
    TaskStatus.CANCELLED
  ],
  [TaskStatus.REVIEW]: [
    TaskStatus.AWAITING_APPROVAL,
    TaskStatus.IN_PROGRESS,
    TaskStatus.FAILED,
    TaskStatus.CANCELLED
  ],
  [TaskStatus.AWAITING_APPROVAL]: [
    TaskStatus.COMPLETED,
    TaskStatus.IN_PROGRESS,
    TaskStatus.CANCELLED
  ],
  [TaskStatus.COMPLETED]: [],
  [TaskStatus.FAILED]: [TaskStatus.QUEUED, TaskStatus.CANCELLED],
  [TaskStatus.CANCELLED]: [TaskStatus.QUEUED]
};

export interface CreateTaskInput {
  repositoryId: string;
  title?: string;
  description?: string;
  issueNumber?: number;
  userId?: string;
  githubToken?: string;
}

export interface ListTasksFilter {
  repositoryId?: string;
  status?: TaskStatus;
  limit?: number;
  offset?: number;
}

export function canTransitionTask(from: TaskStatus, to: TaskStatus): boolean {
  return ALLOWED_TASK_TRANSITIONS[from].includes(to);
}

function formatIssueDescription(
  issue: Awaited<ReturnType<typeof fetchIssueDetails>>
): string {
  const parts = [
    `GitHub Issue #${issue.number}: ${issue.htmlUrl}`,
    issue.labels.length > 0 ? `Labels: ${issue.labels.join(", ")}` : null,
    "",
    issue.body?.trim() || "(No description provided)"
  ].filter((line): line is string => line !== null);

  if (issue.comments.length > 0) {
    parts.push("", "---", "Issue Comments:");
    for (const comment of issue.comments) {
      parts.push(`\n@${comment.author} (${comment.createdAt}):\n${comment.body}`);
    }
  }

  return parts.join("\n");
}

/**
 * Creates a Task (either from manual details or imported from a GitHub issue)
 * along with its initial TaskEvent atomically.
 */
export async function createTask(input: CreateTaskInput) {
  const repository = await prisma.repository.findUnique({
    where: { id: input.repositoryId }
  });

  if (!repository) {
    throw new AppError(404, "Repository not found", "NOT_FOUND");
  }

  let title = input.title?.trim();
  let description = input.description?.trim();
  let eventMetadata: Prisma.InputJsonValue | undefined;

  if (input.issueNumber !== undefined) {
    const { owner, repo } = parseGitHubUrl(repository.url);
    const issue = await fetchIssueDetails(owner, repo, input.issueNumber, input.githubToken);

    title = title || `[#${issue.number}] ${issue.title}`;
    description = description || formatIssueDescription(issue);
    eventMetadata = {
      source: "github_issue",
      issueNumber: issue.number,
      htmlUrl: issue.htmlUrl,
      labels: issue.labels
    };
  }

  if (!title || !description) {
    throw new AppError(
      400,
      "Provide either issueNumber or both title and description",
      "VALIDATION_ERROR"
    );
  }

  const { task, event } = await prisma.$transaction(async (tx) => {
    const createdTask = await tx.task.create({
      data: {
        repositoryId: repository.id,
        title,
        description,
        status: TaskStatus.QUEUED,
        ...(input.userId ? { userId: input.userId } : {})
      },
      include: {
        repository: true
      }
    });

    const createdEvent = await tx.taskEvent.create({
      data: {
        taskId: createdTask.id,
        type: "task.created",
        message:
          input.issueNumber !== undefined
            ? `Task created from GitHub issue #${input.issueNumber}`
            : "Task created and queued",
        ...(eventMetadata !== undefined ? { metadata: eventMetadata } : {})
      }
    });

    return { task: createdTask, event: createdEvent };
  });

  // Emit only after DB commit so SSE subscribers never observe rolled-back events.
  taskEventBus.emitTaskEvent(event);

  return task;
}

/**
 * Lists tasks with optional repository/status filters and pagination.
 */
export async function listTasks(filter: ListTasksFilter = {}) {
  const limit = Math.min(filter.limit ?? 25, 100);
  const offset = filter.offset ?? 0;

  const where: Prisma.TaskWhereInput = {
    ...(filter.repositoryId ? { repositoryId: filter.repositoryId } : {}),
    ...(filter.status ? { status: filter.status } : {})
  };

  const [items, total] = await Promise.all([
    prisma.task.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: limit,
      skip: offset,
      include: {
        repository: {
          select: { id: true, name: true, url: true, defaultBranch: true }
        },
        _count: {
          select: { runs: true, events: true, artifacts: true }
        }
      }
    }),
    prisma.task.count({ where })
  ]);

  return { items, total, limit, offset };
}

/**
 * Retrieves a single task with its repository, runs, events, and artifacts.
 */
export async function getTaskById(taskId: string) {
  const task = await prisma.task.findUnique({
    where: { id: taskId },
    include: {
      repository: true,
      runs: { orderBy: { attempt: "desc" } },
      events: { orderBy: { createdAt: "asc" } },
      artifacts: { orderBy: { createdAt: "desc" } }
    }
  });

  if (!task) {
    throw new AppError(404, "Task not found", "NOT_FOUND");
  }

  return task;
}

/**
 * Transitions a task to a new TaskStatus following the state machine and logs an audit event.
 */
export async function transitionTaskStatus(
  taskId: string,
  nextStatus: TaskStatus,
  options: { type?: string; message?: string; metadata?: Prisma.InputJsonValue } = {}
) {
  const existing = await prisma.task.findUnique({
    where: { id: taskId },
    select: { id: true, status: true }
  });

  if (!existing) {
    throw new AppError(404, "Task not found", "NOT_FOUND");
  }

  if (!canTransitionTask(existing.status, nextStatus)) {
    throw new AppError(
      409,
      `Invalid status transition from ${existing.status} to ${nextStatus}`,
      "INVALID_TRANSITION",
      {
        from: existing.status,
        to: nextStatus,
        allowed: ALLOWED_TASK_TRANSITIONS[existing.status]
      }
    );
  }

  const { updatedTask, event } = await prisma.$transaction(async (tx) => {
    const task = await tx.task.update({
      where: { id: taskId },
      data: { status: nextStatus },
      include: { repository: true }
    });

    const createdEvent = await tx.taskEvent.create({
      data: {
        taskId,
        type: options.type ?? "task.status_changed",
        message:
          options.message ?? `Status changed from ${existing.status} to ${nextStatus}`,
        metadata: options.metadata ?? {
          from: existing.status,
          to: nextStatus
        }
      }
    });

    return { updatedTask: task, event: createdEvent };
  });

  taskEventBus.emitTaskEvent(event);
  return updatedTask;
}

/**
 * Approves a task waiting in AWAITING_APPROVAL and marks it COMPLETED.
 */
export async function approveTask(taskId: string, note?: string) {
  return transitionTaskStatus(taskId, TaskStatus.COMPLETED, {
    type: "task.approved",
    message: note?.trim() ? `Approved: ${note.trim()}` : "Approved by human reviewer",
    metadata: { decision: "approved", ...(note ? { note } : {}) }
  });
}

/**
 * Rejects a task in AWAITING_APPROVAL, either returning it to IN_PROGRESS for rework or cancelling it.
 */
export async function rejectTask(
  taskId: string,
  feedback: string,
  action: "rework" | "cancel" = "rework"
) {
  const nextStatus = action === "cancel" ? TaskStatus.CANCELLED : TaskStatus.IN_PROGRESS;
  return transitionTaskStatus(taskId, nextStatus, {
    type: "task.rejected",
    message: `Rejected (${action}): ${feedback}`,
    metadata: { decision: "rejected", action, feedback }
  });
}

/**
 * Cancels any non-terminal task.
 */
export async function cancelTask(taskId: string, reason?: string) {
  return transitionTaskStatus(taskId, TaskStatus.CANCELLED, {
    type: "task.cancelled",
    message: reason?.trim() ? `Cancelled: ${reason.trim()}` : "Task cancelled",
    metadata: { ...(reason ? { reason } : {}) }
  });
}

/**
 * Fetches ordered TaskEvents for a task (used to hydrate SSE streams).
 */
export async function listTaskEvents(taskId: string): Promise<TaskEvent[]> {
  const exists = await prisma.task.findUnique({
    where: { id: taskId },
    select: { id: true }
  });

  if (!exists) {
    throw new AppError(404, "Task not found", "NOT_FOUND");
  }

  return prisma.taskEvent.findMany({
    where: { taskId },
    orderBy: { createdAt: "asc" }
  });
}
