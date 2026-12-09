import type { Request, Response } from "express";
import type { TaskStatus } from "@prisma/client";
import { taskEventBus } from "../lib/events.js";
import { getAuthContext } from "../middleware/auth.js";
import { getValidated } from "../middleware/validate.js";
import {
  approveTask,
  cancelTask,
  createTask,
  getTaskById,
  listTaskEvents,
  listTasks,
  rejectTask,
  transitionTaskStatus
} from "../services/task.service.js";

export async function createTaskHandler(_req: Request, res: Response): Promise<void> {
  const auth = getAuthContext(res);
  const body = getValidated<{
    repositoryId: string;
    title?: string;
    description?: string;
    issueNumber?: number;
  }>(res, "body");

  const task = await createTask({
    ...body,
    userId: auth?.user.id,
    githubToken: auth?.githubToken
  });
  res.status(201).json({ task });
}

export async function listTasksHandler(_req: Request, res: Response): Promise<void> {
  const query = getValidated<{
    repositoryId?: string;
    status?: TaskStatus;
    limit?: number;
    offset?: number;
  }>(res, "query");

  const result = await listTasks(query);
  res.json(result);
}

export async function getTaskHandler(_req: Request, res: Response): Promise<void> {
  const { id } = getValidated<{ id: string }>(res, "params");
  const task = await getTaskById(id);
  res.json({ task });
}

export async function transitionTaskHandler(_req: Request, res: Response): Promise<void> {
  const { id } = getValidated<{ id: string }>(res, "params");
  const body = getValidated<{ status: TaskStatus; message?: string }>(res, "body");

  const task = await transitionTaskStatus(id, body.status, {
    message: body.message
  });
  res.json({ task });
}

export async function approveTaskHandler(_req: Request, res: Response): Promise<void> {
  const { id } = getValidated<{ id: string }>(res, "params");
  const body = getValidated<{ note?: string }>(res, "body");

  const task = await approveTask(id, body?.note);
  res.json({ task });
}

export async function rejectTaskHandler(_req: Request, res: Response): Promise<void> {
  const { id } = getValidated<{ id: string }>(res, "params");
  const body = getValidated<{ feedback: string; action?: "rework" | "cancel" }>(
    res,
    "body"
  );

  const task = await rejectTask(id, body.feedback, body.action);
  res.json({ task });
}

export async function cancelTaskHandler(_req: Request, res: Response): Promise<void> {
  const { id } = getValidated<{ id: string }>(res, "params");
  const body = getValidated<{ reason?: string }>(res, "body");

  const task = await cancelTask(id, body?.reason);
  res.json({ task });
}

export async function streamTaskEventsHandler(req: Request, res: Response): Promise<void> {
  const { id } = getValidated<{ id: string }>(res, "params");
  const initialEvents = await listTaskEvents(id);

  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders?.();

  for (const event of initialEvents) {
    res.write(`id: ${event.id}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
  }

  const unsubscribe = taskEventBus.subscribeToTask(id, (event) => {
    res.write(`id: ${event.id}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
  });

  const keepAlive = setInterval(() => {
    res.write(": ping\n\n");
  }, 25_000);

  req.on("close", () => {
    clearInterval(keepAlive);
    unsubscribe();
    res.end();
  });
}
