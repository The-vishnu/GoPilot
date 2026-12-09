import { Router } from "express";
import { z } from "zod";
import {
  getMeHandler,
  githubOAuthCallbackHandler,
  loginWithTokenHandler,
  logoutHandler,
  startGitHubOAuthHandler
} from "../controllers/auth.controller.js";
import { requireAuth } from "../middleware/auth.js";
import { validate } from "../middleware/validate.js";

const router = Router();

const oauthCallbackQuerySchema = z.object({
  code: z.string().min(1),
  state: z.string().min(1)
});

const tokenLoginBodySchema = z.object({
  token: z.string().min(10, "GitHub personal access token is required")
});

router.get("/github", startGitHubOAuthHandler);
router.get(
  "/github/callback",
  validate({ query: oauthCallbackQuerySchema }),
  githubOAuthCallbackHandler
);
router.post("/token", validate({ body: tokenLoginBodySchema }), loginWithTokenHandler);
router.get("/me", requireAuth, getMeHandler);
router.post("/logout", logoutHandler);

export default router;
