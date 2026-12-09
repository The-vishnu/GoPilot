import { Router } from "express";
import { z } from "zod";
import {
  createRepositoryHandler,
  deleteRepositoryHandler,
  getRepositoryHandler,
  getRepositoryIssueDetail,
  getRepositoryIssues,
  listMyGitHubRepositoriesHandler,
  listRepositoriesHandler
} from "../controllers/repository.controller.js";
import { optionalAuth, requireAuth } from "../middleware/auth.js";
import { validate } from "../middleware/validate.js";

const router = Router();

const ownerRepoParamsSchema = z.object({
  owner: z.string().regex(/^[a-zA-Z0-9-]+$/, "Invalid GitHub owner"),
  repo: z.string().regex(/^[a-zA-Z0-9_.-]+$/, "Invalid GitHub repository name")
});

const issueDetailParamsSchema = ownerRepoParamsSchema.extend({
  issueNumber: z.coerce.number().int().positive()
});

const paginationQuerySchema = z.object({
  page: z.coerce.number().int().positive().optional(),
  perPage: z.coerce.number().int().min(1).max(100).optional()
});

const issuesQuerySchema = paginationQuerySchema.extend({
  state: z.enum(["open", "closed", "all"]).optional()
});

const registerRepoBodySchema = z.object({
  url: z.url(),
  name: z.string().min(1).max(200).optional(),
  defaultBranch: z.string().min(1).max(100).optional(),
  syncFromGitHub: z.boolean().optional()
});

const idParamsSchema = z.object({
  id: z.string().min(1)
});

router.get(
  "/github/mine",
  requireAuth,
  validate({ query: paginationQuerySchema }),
  listMyGitHubRepositoriesHandler
);

router.get("/", optionalAuth, listRepositoriesHandler);
router.post(
  "/",
  optionalAuth,
  validate({ body: registerRepoBodySchema }),
  createRepositoryHandler
);

router.get(
  "/:owner/:repo/issues",
  requireAuth,
  validate({ params: ownerRepoParamsSchema, query: issuesQuerySchema }),
  getRepositoryIssues
);

router.get(
  "/:owner/:repo/issues/:issueNumber",
  requireAuth,
  validate({ params: issueDetailParamsSchema }),
  getRepositoryIssueDetail
);

router.get("/:id", optionalAuth, validate({ params: idParamsSchema }), getRepositoryHandler);
router.delete(
  "/:id",
  optionalAuth,
  validate({ params: idParamsSchema }),
  deleteRepositoryHandler
);

export default router;
