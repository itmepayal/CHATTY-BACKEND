import express from "express";
import cookieParser from "cookie-parser";
import cors from "cors";
import path from "path";
import fs from "fs";
import { app } from "../infrastructure/socket/socket.js";
import router from "./routes.js";
import { healthCheckHandler } from "./health.handler.js";
import {
  errorHandler,
  notFoundHandler,
} from "../middlewares/errorHandler.middleware.js";
import { setupSwagger } from "../config/swagger.js";
import httpCorsOptions from "../config/http-cors.config.js";
import { enforceMaintenanceMode } from "../middlewares/maintenance.middleware.js";

app.set("trust proxy", 1);

app.use(cors(httpCorsOptions));

app.get("/health", healthCheckHandler);

app.use(express.json());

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
