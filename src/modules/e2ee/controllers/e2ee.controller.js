import { StatusCodes } from "http-status-codes";
import asyncHandler from "../../../middlewares/asyncHandler.middleware.js";
import ApiResponse from "../../../shared/responses/api-response.js";
import * as e2eeService from "../services/e2ee.service.js";

export const getStatus = asyncHandler(async (req, res) => {
  const data = await e2eeService.getStatus(req.user._id);
  return new ApiResponse(
    StatusCodes.OK,
    data,
    "E2EE status retrieved successfully.",
  ).send(res);
});

export const registerKeys = asyncHandler(async (req, res) => {
  const data = await e2eeService.registerKeys(req.user._id, {
    ...req.body,
    sessionId: req.sessionId || null,
    userAgent: req.headers["user-agent"] || "",
  });
  const status = data.duplicate ? StatusCodes.OK : StatusCodes.CREATED;
  return new ApiResponse(
    status,
    data,
    "E2EE keys registered successfully.",
  ).send(res);
});

export const verifyPublicKey = asyncHandler(async (req, res) => {
  const data = await e2eeService.verifyPublicKey(req.user._id, req.body);
  return new ApiResponse(
    StatusCodes.OK,
    data,
    "E2EE public key verification completed.",
  ).send(res);
});

export const getBackup = asyncHandler(async (req, res) => {
  const data = await e2eeService.getBackup(req.user._id);
  return new ApiResponse(
    StatusCodes.OK,
    data,
    "Encrypted key backup retrieved successfully.",
  ).send(res);
});

export const updateBackup = asyncHandler(async (req, res) => {
  const data = await e2eeService.updateBackup(req.user._id, req.body);
  return new ApiResponse(
    StatusCodes.OK,
    data,
    "Encrypted key backup updated successfully.",
  ).send(res);
});

export const resetKeys = asyncHandler(async (req, res) => {
  const data = await e2eeService.resetKeys(req.user._id, req.body);
  return new ApiResponse(
    StatusCodes.OK,
    data,
    "E2EE keys reset successfully.",
  ).send(res);
});

export const getPublicKey = asyncHandler(async (req, res) => {
  const data = await e2eeService.getPublicKey(req.params.id);
  return new ApiResponse(
    StatusCodes.OK,
    data,
    "Public key retrieved successfully.",
  ).send(res);
});

export const getPublicKeysBatch = asyncHandler(async (req, res) => {
  const data = await e2eeService.getPublicKeysBatch(req.body.userIds);
  return new ApiResponse(
    StatusCodes.OK,
    data,
    "Public keys retrieved successfully.",
  ).send(res);
});

export const registerDevice = asyncHandler(async (req, res) => {
  const data = await e2eeService.registerDevice(req.user._id, {
    ...req.body,
    sessionId: req.sessionId || null,
    userAgent: req.headers["user-agent"] || "",
  });
  return new ApiResponse(
    StatusCodes.CREATED,
    data,
    "Device key registered successfully.",
  ).send(res);
});

export const heartbeatDevice = asyncHandler(async (req, res) => {
  const data = await e2eeService.heartbeatDevice(
    req.user._id,
    req.body.deviceId,
  );
  return new ApiResponse(
    StatusCodes.OK,
    data,
    "Device heartbeat updated successfully.",
  ).send(res);
});

export const getDevices = asyncHandler(async (req, res) => {
  const data = await e2eeService.getDevices(req.user._id, {
    includeRevoked: req.query.includeRevoked === "true",
  });
  return new ApiResponse(
    StatusCodes.OK,
    data,
    "Devices retrieved successfully.",
  ).send(res);
});

export const rotateDeviceKey = asyncHandler(async (req, res) => {
  const data = await e2eeService.rotateDeviceKey(req.user._id, req.body);
  return new ApiResponse(
    StatusCodes.OK,
    data,
    "Device key rotated successfully.",
  ).send(res);
});

export const revokeDevice = asyncHandler(async (req, res) => {
  const data = await e2eeService.revokeDevice(
    req.user._id,
    req.params.deviceId,
    { callerSessionId: req.sessionId || null },
  );
  return new ApiResponse(
    StatusCodes.OK,
    data,
    "Device revoked successfully.",
  ).send(res);
});

export const renameDevice = asyncHandler(async (req, res) => {
  const data = await e2eeService.renameDevice(
    req.user._id,
    req.params.deviceId,
    req.body.deviceName,
  );
  return new ApiResponse(
    StatusCodes.OK,
    data,
    "Device renamed successfully.",
  ).send(res);
});

export const getDevicesPublicKeys = asyncHandler(async (req, res) => {
  const data = await e2eeService.getDevicesPublicKeys(req.body.userIds);
  return new ApiResponse(
    StatusCodes.OK,
    data,
    "Device public keys retrieved successfully.",
  ).send(res);
});

export const requestDeviceLink = asyncHandler(async (req, res) => {
  const data = await e2eeService.requestDeviceLink(req.user._id, req.body);
  return new ApiResponse(
    StatusCodes.CREATED,
    data,
    "Device linking session created successfully.",
  ).send(res);
});

export const getDeviceLinkStatus = asyncHandler(async (req, res) => {
  const data = await e2eeService.getDeviceLinkStatus(
    req.user._id,
    req.params.linkSessionId,
  );
  return new ApiResponse(
    StatusCodes.OK,
    data,
    "Device linking session status retrieved successfully.",
  ).send(res);
});

export const lookupPendingLinkSession = asyncHandler(async (req, res) => {
  const data = await e2eeService.lookupPendingLinkSession(
    req.user._id,
    req.params.linkingPin,
  );
  return new ApiResponse(
    StatusCodes.OK,
    data,
    "Pending device linking session retrieved successfully.",
  ).send(res);
});

export const approveDeviceLink = asyncHandler(async (req, res) => {
  const data = await e2eeService.approveDeviceLink(req.user._id, req.body);
  return new ApiResponse(
    StatusCodes.OK,
    data,
    "Device linking session approved successfully.",
  ).send(res);
});

export const cancelDeviceLink = asyncHandler(async (req, res) => {
  const data = await e2eeService.cancelDeviceLinkSession(
    req.user._id,
    req.params.linkSessionId,
  );
  return new ApiResponse(
    StatusCodes.OK,
    data,
    "Device linking session cancelled successfully.",
  ).send(res);
});

const e2eeController = {
  getStatus,
  registerKeys,
  verifyPublicKey,
  getBackup,
  updateBackup,
  resetKeys,
  getPublicKey,
  getPublicKeysBatch,
  registerDevice,
  heartbeatDevice,
  getDevices,
  revokeDevice,
  renameDevice,
  rotateDeviceKey,
  getDevicesPublicKeys,
  requestDeviceLink,
  getDeviceLinkStatus,
  lookupPendingLinkSession,
  approveDeviceLink,
  cancelDeviceLink,
};

export default e2eeController;
