import { StatusCodes } from "http-status-codes";
import asyncHandler from "../../../middlewares/asyncHandler.middleware.js";
import ApiResponse from "../../../shared/responses/api-response.js";
import * as mlsService from "../services/mls.service.js";

export const getMlsStatus = asyncHandler(async (req, res) => {
  const data = await mlsService.getMlsCapabilitiesStatus(req.user._id);
  return new ApiResponse(
    StatusCodes.OK,
    data,
    "MLS protocol capabilities retrieved successfully.",
  ).send(res);
});

export const uploadKeyPackages = asyncHandler(async (req, res) => {
  const data = await mlsService.uploadKeyPackages(req.user._id, req.body);
  return new ApiResponse(
    StatusCodes.CREATED,
    data,
    "MLS KeyPackages uploaded successfully.",
  ).send(res);
});

export const getKeyPackageCount = asyncHandler(async (req, res) => {
  const data = await mlsService.getKeyPackageCount(
    req.user._id,
    req.query.deviceId,
  );
  return new ApiResponse(
    StatusCodes.OK,
    data,
    "MLS KeyPackage count retrieved successfully.",
  ).send(res);
});

export const claimKeyPackages = asyncHandler(async (req, res) => {
  const data = await mlsService.claimKeyPackages(req.user._id, req.body);
  return new ApiResponse(
    StatusCodes.OK,
    data,
    "MLS KeyPackages claimed successfully.",
  ).send(res);
});

export const initMlsConversation = asyncHandler(async (req, res) => {
  const data = await mlsService.initMlsConversation(req.user._id, req.body);
  const status = data.created ? StatusCodes.CREATED : StatusCodes.OK;
  return new ApiResponse(
    status,
    data,
    "MLS conversation relay initialized successfully.",
  ).send(res);
});

export const getMlsConversationState = asyncHandler(async (req, res) => {
  const data = await mlsService.getMlsConversationState(
    req.user._id,
    req.params.conversationType,
    req.params.conversationId,
  );
  return new ApiResponse(
    StatusCodes.OK,
    data,
    "MLS conversation state retrieved successfully.",
  ).send(res);
});

export const relayMlsMessage = asyncHandler(async (req, res) => {
  const data = await mlsService.relayMlsMessage(req.user._id, req.body);
  const status = data.isDuplicate ? StatusCodes.OK : StatusCodes.CREATED;
  return new ApiResponse(
    status,
    data,
    "MLS payload relayed successfully.",
  ).send(res);
});

export const syncConversationEvents = asyncHandler(async (req, res) => {
  const data = await mlsService.syncConversationEvents(
    req.user._id,
    req.params.mlsGroupId,
    req.query,
  );
  return new ApiResponse(
    StatusCodes.OK,
    data,
    "MLS conversation events synced successfully.",
  ).send(res);
});

export const listPendingWelcomes = asyncHandler(async (req, res) => {
  const data = await mlsService.listPendingWelcomes(
    req.user._id,
    req.query.deviceId,
  );
  return new ApiResponse(
    StatusCodes.OK,
    data,
    "Pending MLS Welcomes retrieved successfully.",
  ).send(res);
});

export const ackWelcome = asyncHandler(async (req, res) => {
  const data = await mlsService.ackWelcome(
    req.user._id,
    req.params.welcomeId,
    req.body.deviceId,
  );
  return new ApiResponse(
    StatusCodes.OK,
    data,
    "MLS Welcome acknowledged successfully.",
  ).send(res);
});

const mlsController = Object.freeze({
  getMlsStatus,
  uploadKeyPackages,
  getKeyPackageCount,
  claimKeyPackages,
  initMlsConversation,
  getMlsConversationState,
  relayMlsMessage,
  syncConversationEvents,
  listPendingWelcomes,
  ackWelcome,
});

export default mlsController;
