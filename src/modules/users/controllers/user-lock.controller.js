import asyncHandler from "../../../middlewares/asyncHandler.middleware.js";
import { StatusCodes } from "http-status-codes";
import ApiResponse from "../../../shared/responses/api-response.js";
import * as userLockService from "../services/user-lock.service.js";

const extractDeviceContext = (req) => {
  const rawDeviceId =
    req.body?.deviceId ??
    req.query?.deviceId ??
    req.header("X-Device-Id") ??
    req.header("x-device-id") ??
    null;
  const rawPlatform =
    req.body?.platform ??
    req.header("X-Client-Platform") ??
    req.header("x-client-platform") ??
    null;

  return {
    deviceId:
      typeof rawDeviceId === "string" && rawDeviceId.trim()
        ? rawDeviceId.trim()
        : null,
    platform:
      typeof rawPlatform === "string" && rawPlatform.trim()
        ? rawPlatform.trim()
        : "unknown",
  };
};

export const verifyLockPin = asyncHandler(async (req, res) => {
  const { deviceId, platform } = extractDeviceContext(req);
  const result = await userLockService.verifyLockPin({
    userId: req.user._id,
    pin: req.body.pin,
    chatId: req.body.chatId,
    scope: req.body.scope,
    sessionId: req.sessionId,
    deviceId,
    platform,
    ip: req.ip,
  });

  return new ApiResponse(
    StatusCodes.OK,
    result,
    "PIN verified successfully.",
  ).send(res);
});

export const setupLockPin = asyncHandler(async (req, res) => {
  const { deviceId, platform } = extractDeviceContext(req);
  const result = await userLockService.setupLockPin({
    userId: req.user._id,
    pin: req.body.pin,
    timeout: req.body.timeout,
    scope: req.body.scope,
    sessionId: req.sessionId,
    deviceId,
    platform,
    ip: req.ip,
  });

  return new ApiResponse(
    StatusCodes.OK,
    result,
    result.scope === "chat"
      ? "Chat Lock PIN configured successfully."
      : "App Lock PIN configured successfully.",
  ).send(res);
});

export const disableLockPin = asyncHandler(async (req, res) => {
  const { deviceId } = extractDeviceContext(req);
  const unlockToken =
    req.header("X-Chat-Unlock-Token") ||
    req.header("x-chat-unlock-token") ||
    req.body.unlockToken;

  const result = await userLockService.disableLockPin({
    userId: req.user._id,
    pin: req.body.pin,
    password: req.body.password,
    unlockToken,
    deviceId,
    ip: req.ip,
  });

  return new ApiResponse(
    StatusCodes.OK,
    result,
    result.message || "App Lock disabled.",
  ).send(res);
});

const userLockController = {
  verifyLockPin,
  setupLockPin,
  disableLockPin,
};

export default userLockController;
