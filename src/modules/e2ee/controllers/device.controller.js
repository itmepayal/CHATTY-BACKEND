import { StatusCodes } from "http-status-codes";
import asyncHandler from "../../../middlewares/asyncHandler.middleware.js";
import ApiResponse from "../../../shared/responses/api-response.js";
import { getIp } from "../../../shared/utils/device-info.js";
import * as deviceLinkService from "../services/device-link.service.js";

const readCallerDeviceId = (req) => {
  const fromBody = req.body?.approverDeviceId || req.body?.deviceId;
  const fromHeader = req.headers?.["x-device-id"];
  const fromQuery = req.query?.deviceId;
  const raw = fromBody || fromHeader || fromQuery || null;
  return typeof raw === "string" && raw.trim() ? raw.trim() : null;
};

export const createLinkRequest = asyncHandler(async (req, res) => {
  const data = await deviceLinkService.createLinkRequest(req.user._id, {
    deviceId: req.body.deviceId,
    newDevicePublicKey: req.body.newDevicePublicKey,
    deviceName: req.body.deviceName,
    platform: req.body.platform,
    userAgent: req.body.userAgent || req.headers["user-agent"] || "",
    ip: getIp(req),
    sessionId: req.sessionId || null,
  });

  return new ApiResponse(
    StatusCodes.CREATED,
    data,
    "Device link request created.",
  ).send(res);
});

export const getPendingRequests = asyncHandler(async (req, res) => {
  const data = await deviceLinkService.getPendingRequestsForTrustedDevice(
    req.user._id,
    {
      callerDeviceId: readCallerDeviceId(req),
      callerSessionId: req.sessionId || null,
    },
  );

  return new ApiResponse(
    StatusCodes.OK,
    data,
    "Pending link requests retrieved.",
  ).send(res);
});

export const getLinkRequestStatus = asyncHandler(async (req, res) => {
  const data = await deviceLinkService.getLinkRequestStatus(
    req.user._id,
    req.params.id,
    {
      callerDeviceId: readCallerDeviceId(req),
      callerSessionId: req.sessionId || null,
    },
  );

  return new ApiResponse(
    StatusCodes.OK,
    data,
    "Link request status retrieved.",
  ).send(res);
});

export const approveLinkRequest = asyncHandler(async (req, res) => {
  const data = await deviceLinkService.approveLinkRequest(
    req.user._id,
    req.params.id,
    {
      encryptedPayload: req.body.encryptedPayload,
      approverDeviceId: readCallerDeviceId(req),
      callerSessionId: req.sessionId || null,
    },
  );

  return new ApiResponse(
    StatusCodes.OK,
    data,
    "Device link request approved.",
  ).send(res);
});

export const denyLinkRequest = asyncHandler(async (req, res) => {
  const data = await deviceLinkService.denyLinkRequest(
    req.user._id,
    req.params.id,
    {
      approverDeviceId: readCallerDeviceId(req),
      callerSessionId: req.sessionId || null,
    },
  );

  return new ApiResponse(
    StatusCodes.OK,
    data,
    "Device link request denied.",
  ).send(res);
});

export const cancelLinkRequest = asyncHandler(async (req, res) => {
  const data = await deviceLinkService.cancelLinkRequest(
    req.user._id,
    req.params.id,
    {
      callerDeviceId: readCallerDeviceId(req),
      callerSessionId: req.sessionId || null,
    },
  );

  return new ApiResponse(
    StatusCodes.OK,
    data,
    "Device link request cancelled.",
  ).send(res);
});

export const getDevices = asyncHandler(async (req, res) => {
  const data = await deviceLinkService.listDevices(req.user._id, {
    currentDeviceId: readCallerDeviceId(req),
    currentSessionId: req.sessionId || null,
  });

  return new ApiResponse(
    StatusCodes.OK,
    data,
    "Devices retrieved successfully.",
  ).send(res);
});

export const deleteDevice = asyncHandler(async (req, res) => {
  const data = await deviceLinkService.removeDevice(
    req.user._id,
    req.params.id,
    { callerSessionId: req.sessionId || null },
  );

  return new ApiResponse(
    StatusCodes.OK,
    data,
    "Device removed successfully.",
  ).send(res);
});

export default {
  createLinkRequest,
  getPendingRequests,
  getLinkRequestStatus,
  approveLinkRequest,
  denyLinkRequest,
  cancelLinkRequest,
  getDevices,
  deleteDevice,
};
