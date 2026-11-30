import { StatusCodes } from "http-status-codes";
import asyncHandler from "../../../middlewares/asyncHandler.middleware.js";
import ApiResponse from "../../../shared/responses/api-response.js";
import { getEmailHealth as checkEmailHealth } from "../../../infrastructure/email/email-service.js";
import { recordAuditLog } from "../audit/services/admin-audit.service.js";
import {
  getHealthHistory,
  getHealthIncidents,
  getSystemHealthSnapshot,
} from "./system-health.service.js";

export const getSystemHealth = asyncHandler(async (_req, res) => {
  const snapshot = await getSystemHealthSnapshot({ forceProbe: false });
  return new ApiResponse(
    StatusCodes.OK,
    {
      ...snapshot,
      history: getHealthHistory(),
      incidents: getHealthIncidents(),
    },
    "System health report fetched.",
  ).send(res);
});

export const probeSystemHealth = asyncHandler(async (req, res) => {
  const snapshot = await getSystemHealthSnapshot({ forceProbe: true });

  await recordAuditLog({
    req,
    actor: req.user,
    action: "system.health.probe",
    targetType: "system",
    targetId: "health",
    newState: {
      status: snapshot.status,
      affectedCount: snapshot.affectedCount,
    },
  }).catch(() => {});

  return new ApiResponse(
    StatusCodes.OK,
    {
      ...snapshot,
      history: getHealthHistory(),
      incidents: getHealthIncidents(),
    },
    "Live system health probe completed.",
  ).send(res);
});

export const getSystemHealthHistory = asyncHandler(async (_req, res) => {
  return new ApiResponse(
    StatusCodes.OK,
    { samples: getHealthHistory() },
    "System health history fetched.",
  ).send(res);
});

export const getSystemHealthIncidents = asyncHandler(async (_req, res) => {
  return new ApiResponse(
    StatusCodes.OK,
    { incidents: getHealthIncidents() },
    "System health incidents fetched.",
  ).send(res);
});

export const getEmailHealth = asyncHandler(async (_req, res) => {
  const health = await checkEmailHealth({ live: true });
  return new ApiResponse(
    StatusCodes.OK,
    health,
    "Email delivery health retrieved.",
  ).send(res);
});
