import mongoose from "mongoose";
import os from "os";
import { StatusCodes } from "http-status-codes";
import asyncHandler from "../../../middlewares/asyncHandler.middleware.js";
import ApiResponse from "../../../shared/responses/api-response.js";
import { io, onlineUsers } from "../../../infrastructure/socket/socket.js";
import { geminiApiKey } from "../../../shared/constants/app.constants.js";

const READY_STATES = {
  0: "disconnected",
  1: "connected",
  2: "connecting",
  3: "disconnecting",
};

export const getSystemHealth = asyncHandler(async (_req, res) => {
  const mem = process.memoryUsage();
  const dbState = mongoose.connection.readyState;

  let dbPingOk = false;
  let dbLatencyMs = null;
  if (dbState === 1 && mongoose.connection.db) {
    const start = Date.now();
    try {
      await mongoose.connection.db.admin().ping();
      dbPingOk = true;
      dbLatencyMs = Date.now() - start;
    } catch {
      dbPingOk = false;
    }
  }

  const adminNsp = io?.of("/admin");

  return new ApiResponse(
    StatusCodes.OK,
    {
      status: dbPingOk ? "healthy" : "degraded",
      timestamp: new Date().toISOString(),
      process: {
        uptimeSec: Math.round(process.uptime()),
        nodeVersion: process.version,
        pid: process.pid,
        memory: {
          rssMb: Number((mem.rss / 1024 / 1024).toFixed(2)),
          heapTotalMb: Number((mem.heapTotal / 1024 / 1024).toFixed(2)),
          heapUsedMb: Number((mem.heapUsed / 1024 / 1024).toFixed(2)),
          externalMb: Number((mem.external / 1024 / 1024).toFixed(2)),
        },
        cpuLoadAvg: os.loadavg().map((v) => Number(v.toFixed(2))),
      },
      database: {
        status: READY_STATES[dbState] || "unknown",
        pingOk: dbPingOk,
        latencyMs: dbLatencyMs,
        host: mongoose.connection.host || null,
        name: mongoose.connection.name || null,
      },
      socketIo: {
        connectedSockets: io?.engine?.clientsCount ?? 0,
        onlineUniqueUsers: onlineUsers.size,
        adminNamespaceSockets: adminNsp ? adminNsp.sockets.size : 0,
      },
      integrations: {
        geminiConfigured: Boolean(geminiApiKey),
        cloudinaryConfigured: Boolean(
          process.env.CLOUDINARY_CLOUD_NAME && process.env.CLOUDINARY_API_KEY,
        ),
        turnServerConfigured: Boolean(process.env.TURN_URL || process.env.TURN_USERNAME),
        resendConfigured: Boolean(process.env.RESEND_API_KEY || process.env.SMTP_HOST),
        redisConfigured: Boolean(process.env.REDIS_URL),
      },
    },
    "System health report fetched.",
  ).send(res);
});
