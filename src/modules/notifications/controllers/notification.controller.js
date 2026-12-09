import { StatusCodes } from "http-status-codes";
import asyncHandler from "../../../middlewares/asyncHandler.middleware.js";
import ApiResponse from "../../../shared/responses/api-response.js";
import notificationService from "../services/notification.service.js";
import { getVapidPublicKey } from "../services/web-push.service.js";
import { isFcmConfigured } from "../services/fcm.service.js";

export const getNotifications = asyncHandler(async (req, res) => {
  const result = await notificationService.getNotifications(
    req.user._id,
    req.query,
  );
  return new ApiResponse(
    StatusCodes.OK,
    result,
    "Notifications retrieved successfully.",
  ).send(res);
});

export const getUnreadCount = asyncHandler(async (req, res) => {
  const result = await notificationService.getUnreadCount(req.user._id);
  return new ApiResponse(
    StatusCodes.OK,
    result,
    "Unread count retrieved successfully.",
  ).send(res);
});

export const markAsRead = asyncHandler(async (req, res) => {
  const result = await notificationService.markAsRead(
    req.user._id,
    req.params.id,
  );
  return new ApiResponse(
    StatusCodes.OK,
    result,
    "Notification marked as read.",
  ).send(res);
});

export const markAsUnread = asyncHandler(async (req, res) => {
  const result = await notificationService.markAsUnread(
    req.user._id,
    req.params.id,
  );
  return new ApiResponse(
    StatusCodes.OK,
    result,
    "Notification marked as unread.",
  ).send(res);
});

export const markAllAsRead = asyncHandler(async (req, res) => {
  const category = req.query.category || req.body?.category || null;
  const result = await notificationService.markAllAsRead(req.user._id, category);
  return new ApiResponse(
    StatusCodes.OK,
    result,
    "All notifications marked as read.",
  ).send(res);
});

export const deleteNotification = asyncHandler(async (req, res) => {
  const result = await notificationService.deleteNotification(
    req.user._id,
    req.params.id,
  );
  return new ApiResponse(
    StatusCodes.OK,
    result,
    "Notification deleted successfully.",
  ).send(res);
});

export const clearAllNotifications = asyncHandler(async (req, res) => {
  const category = req.query.category || req.body?.category || null;
  const result = await notificationService.clearAllNotifications(
    req.user._id,
    category,
  );
  return new ApiResponse(
    StatusCodes.OK,
    result,
    "Notifications cleared successfully.",
  ).send(res);
});

export const clearReadNotifications = asyncHandler(async (req, res) => {
  const category = req.query.category || req.body?.category || null;
  const result = await notificationService.clearReadNotifications(
    req.user._id,
    category,
  );
  return new ApiResponse(
    StatusCodes.OK,
    result,
    "Read notifications cleared successfully.",
  ).send(res);
});

export const markNotificationOpened = asyncHandler(async (req, res) => {
  const result = await notificationService.markOpened(req.user._id, req.params.id);
  return new ApiResponse(
    StatusCodes.OK,
    result,
    "Notification open recorded.",
  ).send(res);
});

export const bulkMarkAsRead = asyncHandler(async (req, res) => {
  const ids = req.body?.ids || [];
  const result = await notificationService.bulkMarkRead(req.user._id, ids);
  return new ApiResponse(
    StatusCodes.OK,
    result,
    "Selected notifications marked as read.",
  ).send(res);
});

export const bulkDeleteNotifications = asyncHandler(async (req, res) => {
  const ids = req.body?.ids || [];
  const result = await notificationService.bulkDeleteNotifications(req.user._id, ids);
  return new ApiResponse(
    StatusCodes.OK,
    result,
    "Selected notifications deleted successfully.",
  ).send(res);
});

export const getPushConfig = asyncHandler(async (_req, res) => {
  const publicKey = getVapidPublicKey();
  return new ApiResponse(
    StatusCodes.OK,
    {
      publicKey,
      vapidPublicKey: publicKey,
      webPushSupported: Boolean(publicKey),
      fcmConfigured: isFcmConfigured(),
    },
    "Push configuration retrieved.",
  ).send(res);
});

export default {
  getNotifications,
  getUnreadCount,
  markAsRead,
  markAsUnread,
  markNotificationOpened,
  markAllAsRead,
  bulkMarkAsRead,
  deleteNotification,
  bulkDeleteNotifications,
  clearAllNotifications,
  clearReadNotifications,
  getPushConfig,
};
