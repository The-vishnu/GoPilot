import { Router } from "express";
import { TaskStatus } from "@prisma/client";
import { z } from "zod";
import {
  approveTaskHandler,
  cancelTaskHandler,
  createTaskHandler,
  getTaskHandler,
  listTasksHandler,
  rejectTaskHandler,
  streamTaskEventsHandler,
  transitionTaskHandler
} from "../controllers/task.controller.js";
import { optionalAuth } from "../middleware/auth.js";
import { validate } from "../middleware/validate.js";

const router = Router();

const idParamsSchema = z.object({
  id: z.string().min(1)
});

const createTaskBodySchema = z
  .object({
    repositoryId: z.string().min(1),
    title: z.string().min(1).max(300).optional(),
    description: z.string().min(1).optional(),
    issueNumber: z.coerce.number().int().positive().optional()
  })
  .refine(
    (data) => data.issueNumber !== undefined || (data.title && data.description),
    {
      message: "Provide either issueNumber or both title and description"
    }
  );

const listTasksQuerySchema = z.object({
  repositoryId: z.string().min(1).optional(),
  status: z.nativeEnum(TaskStatus).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  offset: z.coerce.number().int().min(0).optional()
});

const transitionBodySchema = z.object({
  status: z.nativeEnum(TaskStatus),
  message: z.string().min(1).max(500).optional()
});

const approveBodySchema = z
  .object({
    note: z.string().max(1000).optional()
  })
  .optional();

const rejectBodySchema = z.object({
  feedback: z.string().min(1).max(2000),
  action: z.enum(["rework", "cancel"]).optional()
});

const cancelBodySchema = z
  .object({
    reason: z.string().max(500).optional()
  })
  .optional();

router.get("/", validate({ query: listTasksQuerySchema }), listTasksHandler);
router.post("/", optionalAuth, validate({ body: createTaskBodySchema }), createTaskHandler);
router.get("/:id", validate({ params: idParamsSchema }), getTaskHandler);
router.get(
  "/:id/events/stream",
  validate({ params: idParamsSchema }),
  streamTaskEventsHandler
);
router.post(
  "/:id/transition",
  validate({ params: idParamsSchema, body: transitionBodySchema }),
  transitionTaskHandler
);
router.post(
  "/:id/approve",
  validate({ params: idParamsSchema, body: approveBodySchema }),
  approveTaskHandler
);
router.post(
  "/:id/reject",
  validate({ params: idParamsSchema, body: rejectBodySchema }),
  rejectTaskHandler
);
router.post(
  "/:id/cancel",
  validate({ params: idParamsSchema, body: cancelBodySchema }),
  cancelTaskHandler
);

export default router;
