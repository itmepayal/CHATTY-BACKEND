import asyncHandler from "../../../middlewares/asyncHandler.middleware.js";
import { StatusCodes } from "http-status-codes";
import ApiResponse from "../../../shared/responses/api-response.js";
import {
  chatSettingService,
  reportService,
  scheduleService,
  locationService,
  queryService,
  lifecycleService,
  forwardService,
  deliveryService,
  sendService,
  sidebarService,
} from "../services/index.js";

export const getUsersForSidebar = asyncHandler(async (req, res) => {
  const unlockToken =
    req.header("X-Chat-Unlock-Token") || req.header("x-chat-unlock-token");
  const { response, message } = await sidebarService.getUsersForSidebar(
    req.user._id,
    req.query,
    { unlockToken, sessionId: req.sessionId },
  );

  return new ApiResponse(StatusCodes.OK, response, message).send(res);
});

export const getMessage = asyncHandler(async (req, res) => {
  const { messages, message } = await queryService.getMessages(
    req.user._id,
    req.params.id,
  );

  return new ApiResponse(StatusCodes.OK, messages, message).send(res);
});

export const sendMessage = asyncHandler(async (req, res) => {
  if (process.env.NODE_ENV !== "production") {
    console.log("[send] controller hit:", {
      senderId: req.user?._id?.toString(),
      receiverId: req.params?.id,
      hasFile: Boolean(req.file),
      encrypted: req.body?.encrypted,
      e2ee: req.body?.e2ee,
      hasIv: Boolean(req.body?.iv),
      hasEnvelopes: Boolean(req.body?.keyEnvelopes),
    });
  }

  const { status, payload, message } = await sendService.sendMessage(
    req.user._id,
    req.params.id,
    req.body,
    req.file,
  );

  return new ApiResponse(status, payload, message).send(res);
});

export const forwardMessage = asyncHandler(async (req, res) => {
  const { sent, message } = await forwardService.forwardMessage(
    req.user._id,
    req.params.messageId,
    req.body,
  );

  return new ApiResponse(StatusCodes.OK, sent, message).send(res);
});

export const editMessage = asyncHandler(async (req, res) => {
  const { payload, message } = await lifecycleService.editMessage(
    req.user._id,
    req.params.messageId,
    req.body,
  );

  return new ApiResponse(StatusCodes.OK, payload, message).send(res);
});

export const togglePin = asyncHandler(async (req, res) => {
  const { payload, message } = await lifecycleService.togglePin(
    req.user._id,
    req.params.messageId,
  );

  return new ApiResponse(StatusCodes.OK, payload, message).send(res);
});

export const toggleStar = asyncHandler(async (req, res) => {
  const { payload, message } = await lifecycleService.toggleStar(
    req.user._id,
    req.params.messageId,
  );

  return new ApiResponse(StatusCodes.OK, payload, message).send(res);
});

export const getStarred = asyncHandler(async (req, res) => {
  const messages = await lifecycleService.getStarredMessages(
    req.user._id,
    req.params.id,
  );

  return new ApiResponse(
    StatusCodes.OK,
    messages,
    "Starred messages retrieved.",
  ).send(res);
});

export const setPinChat = asyncHandler(async (req, res) => {
  const { userId, pinned, message } = await chatSettingService.setPinChat(
    req.user._id,
    req.params.id,
    req.body.pinned,
  );

  return new ApiResponse(StatusCodes.OK, { userId, pinned }, message).send(res);
});

export const setMuteChat = asyncHandler(async (req, res) => {
  const { userId, muted, message } = await chatSettingService.setMuteChat(
    req.user._id,
    req.params.id,
    req.body.muted,
  );

  return new ApiResponse(StatusCodes.OK, { userId, muted }, message).send(res);
});

export const getPinned = asyncHandler(async (req, res) => {
  const { pinned, message } = await queryService.getPinned(
    req.user._id,
    req.params.id,
  );

  return new ApiResponse(StatusCodes.OK, pinned, message).send(res);
});

export const searchMessages = asyncHandler(async (req, res) => {
  const { results, message } = await queryService.searchMessages(
    req.user._id,
    req.params.id,
    req.query,
  );

  return new ApiResponse(StatusCodes.OK, results, message).send(res);
});

export const scheduleMessage = asyncHandler(async (req, res) => {
  const { doc, message } = await scheduleService.scheduleMessage(
    req.user._id,
    req.params.id,
    req.body,
  );

  return new ApiResponse(StatusCodes.CREATED, doc, message).send(res);
});

export const getScheduled = asyncHandler(async (req, res) => {
  const { list, message } = await scheduleService.getScheduled(
    req.user._id,
    req.query,
  );

  return new ApiResponse(StatusCodes.OK, list, message).send(res);
});

export const cancelScheduled = asyncHandler(async (req, res) => {
  const { id, message } = await scheduleService.cancelScheduled(
    req.user._id,
    req.params.scheduleId || req.params.id,
  );

  return new ApiResponse(StatusCodes.OK, { id }, message).send(res);
});

export const updateScheduled = asyncHandler(async (req, res) => {
  const { doc, message } = await scheduleService.updateScheduled(
    req.user._id,
    req.params.scheduleId || req.params.id,
    req.body,
  );

  return new ApiResponse(StatusCodes.OK, doc, message).send(res);
});

export const sendScheduledNow = asyncHandler(async (req, res) => {
  const { doc, message } = await scheduleService.sendScheduledNow(
    req.user._id,
    req.params.scheduleId || req.params.id,
  );

  return new ApiResponse(StatusCodes.OK, doc, message).send(res);
});

export const markMessagesSeen = asyncHandler(async (req, res) => {
  const result = await deliveryService.markMessagesSeen(
    req.user._id,
    req.params.id,
  );

  return new ApiResponse(
    StatusCodes.OK,
    {
      count: result.count,
      conversationId: req.params.id,
      unreadCount: 0,
    },
    result.message,
  ).send(res);
});

export const reactMessage = asyncHandler(async (req, res) => {
  const { payload, message } = await lifecycleService.reactMessage(
    req.user._id,
    req.params.messageId,
    req.body.emoji,
  );

  return new ApiResponse(StatusCodes.OK, payload, message).send(res);
});

export const deleteMessageForMe = asyncHandler(async (req, res) => {
  const { messageId, message } = await lifecycleService.deleteMessageForMe(
    req.user._id,
    req.params.messageId,
  );

  return new ApiResponse(StatusCodes.OK, { messageId }, message).send(res);
});

export const deleteMessageForEveryone = asyncHandler(async (req, res) => {
  const { payload, message } = await lifecycleService.deleteMessageForEveryone(
    req.user._id,
    req.params.messageId,
  );

  return new ApiResponse(StatusCodes.OK, payload, message).send(res);
});

export const reportUser = asyncHandler(async (req, res) => {
  const { report, message } = await reportService.reportUser(
    req.user._id,
    req.params.id,
    req.body,
  );

  return new ApiResponse(StatusCodes.CREATED, { report }, message).send(res);
});

export const getDisappearing = asyncHandler(async (req, res) => {
  const { seconds } = await chatSettingService.getDisappearing(
    req.user._id,
    req.params.id,
  );

  return new ApiResponse(
    StatusCodes.OK,
    { seconds },
    "Disappearing setting.",
  ).send(res);
});

export const setDisappearing = asyncHandler(async (req, res) => {
  const { seconds, message } = await chatSettingService.setDisappearing(
    req.user._id,
    req.params.id,
    req.body.seconds,
  );

  return new ApiResponse(StatusCodes.OK, { seconds }, message).send(res);
});

export const setArchive = asyncHandler(async (req, res) => {
  const { userId, archived, message } = await chatSettingService.setArchive(
    req.user._id,
    req.params.id,
    req.body.archived,
  );

  return new ApiResponse(StatusCodes.OK, { userId, archived }, message).send(
    res,
  );
});

export const startShare = asyncHandler(async (req, res) => {
  const { status, data, message } = await locationService.startShare(
    req.user._id,
    req.body,
  );

  return new ApiResponse(status, data, message).send(res);
});

export const stopShare = asyncHandler(async (req, res) => {
  const { shareId, message } = await locationService.stopShare(
    req.user._id,
    req.params.id,
  );

  return new ApiResponse(StatusCodes.OK, { shareId }, message).send(res);
});

export const getActiveShares = asyncHandler(async (req, res) => {
  const { mine, forMe, message } = await locationService.getActiveShares(
    req.user._id,
  );

  return new ApiResponse(StatusCodes.OK, { mine, forMe }, message).send(res);
});

const messageController = {
  getUsersForSidebar,
  getMessage,
  sendMessage,
  forwardMessage,
  editMessage,
  togglePin,
  toggleStar,
  getStarred,
  setPinChat,
  setMuteChat,
  getPinned,
  searchMessages,
  scheduleMessage,
  getScheduled,
  cancelScheduled,
  updateScheduled,
  sendScheduledNow,
  markMessagesSeen,
  reactMessage,
  deleteMessageForMe,
  deleteMessageForEveryone,
  reportUser,
  getDisappearing,
  setDisappearing,
  setArchive,
  startShare,
  stopShare,
  getActiveShares,
};

export default messageController;
