import express from "express";
import dotenv from "dotenv";

dotenv.config();

const PORT = process.env.PORT || 3000;
const app = express();

app.use(express.json())

app.get("/health", (_req, res) => {
  res.json({
    status: "ok",
    service: "GoPilot",
    timestamp: new Date().toISOString()
  });
});

app.listen(PORT, () => {
  console.log(`GoPilot is running on port ${PORT}`);
});
