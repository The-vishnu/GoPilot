import express from "express";
import { errorHandler, notFoundHandler } from "./middleware/errorHandler.js";
import authRoutes from "./routes/auth.routes.js";
import repositoryRoutes from "./routes/repository.routes.js";
import taskRoutes from "./routes/task.routes.js";

/**
 * Builds the Express application without binding a network port (for server + test reuse).
 */
export function createApp() {
  const app = express();

  app.use(express.json({ limit: "1mb" }));

  app.get("/api", (_req, res) => {
    res.json({
      status: "ok",
      service: "GoPilot",
      timestamp: new Date().toISOString()
    });
  });

  app.use("/api/auth", authRoutes);
  app.use("/api/repositories", repositoryRoutes);
  app.use("/api/tasks", taskRoutes);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
