import express from "express";
import cookieParser from "cookie-parser";
import cors from "cors";
import path from "path";
import fs from "fs";
import mongoose from "mongoose";
import { app } from "../infrastructure/socket/socket.js";
import router from "./routes.js";
import {
  errorHandler,
  notFoundHandler,
} from "../middlewares/errorHandler.middleware.js";
import { setupSwagger } from "../config/swagger.js";
import { corsOriginValidator } from "../shared/constants/app.constants.js";
import { enforceMaintenanceMode } from "../middlewares/maintenance.middleware.js";

// Trust reverse proxy (Render, Cloudflare, etc.)
app.set("trust proxy", 1);

// Health, liveness, and readiness endpoints for Render / Kubernetes uptime monitoring
app.get(["/health", "/healthz", "/live", "/livez"], (_req, res) => {
  res.status(200).json({ status: "ok", timestamp: new Date().toISOString() });
});

app.get(["/ready", "/readyz"], async (_req, res) => {
  try {
    if (mongoose.connection.readyState !== 1 || !mongoose.connection.db) {
      return res
        .status(503)
        .json({ status: "not_ready", timestamp: new Date().toISOString() });
    }
    await Promise.race([
      mongoose.connection.db.admin().ping(),
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error("timeout")), 2000),
      ),
    ]);
    return res
      .status(200)
      .json({ status: "ready", timestamp: new Date().toISOString() });
  } catch {
    return res
      .status(503)
      .json({ status: "not_ready", timestamp: new Date().toISOString() });
  }
});

app.use(express.json());

app.use(
  cors({
    origin: corsOriginValidator,
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: [
      "Content-Type",
      "Authorization",
      "X-Refresh-Token",
      "x-refresh-token",
      "X-Chat-Unlock-Token",
      "Cache-Control",
      "Pragma",
      "Expires",
    ],
  }),
);

app.use(cookieParser());

setupSwagger(app);

const publicDir = fs.existsSync(path.resolve(process.cwd(), "server/public"))
  ? path.resolve(process.cwd(), "server/public")
  : path.resolve(process.cwd(), "public");

app.use("/assets", express.static(path.join(publicDir, "assets")));
app.use("/public", express.static(publicDir));
app.use("/upload", express.static(path.join(publicDir, "upload")));
app.use("/uploads", express.static(path.join(publicDir, "upload")));

app.use("/api/v1", enforceMaintenanceMode, router);
app.use("/api", enforceMaintenanceMode, router);

app.use(notFoundHandler);
app.use(errorHandler);
