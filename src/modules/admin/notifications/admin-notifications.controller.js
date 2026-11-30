import { z } from "zod";
import { StatusCodes } from "http-status-codes";
import asyncHandler from "../../../middlewares/asyncHandler.middleware.js";
import ApiResponse from "../../../shared/responses/api-response.js";
import {
  BROADCAST_PRIORITIES,
  BROADCAST_SCOPES,
  BROADCAST_TYPES,
} from "../../notifications/models/notification-broadcast.model.js";
import * as adminNotificationsService from "./admin-notifications.service.js";

export const broadcastNotificationSchema = z.object({
  title: z.string().trim().min(2).max(120),
  body: z.string().trim().min(2).max(600),
  type: z.enum(BROADCAST_TYPES).default("system_announcement"),
  priority: z.enum(BROADCAST_PRIORITIES).default("high"),
  targetScope: z.enum(BROADCAST_SCOPES).default("all_active"),
  userIds: z.array(z.string()).max(200).optional(),
  groupIds: z.array(z.string()).max(100).optional(),
  scheduledFor: z.string().datetime().optional().nullable(),
  timezone: z.string().trim().max(80).optional(),
  idempotencyKey: z.string().trim().max(128).optional().nullable(),
});

export const updateScheduledBroadcastSchema = z.object({
  title: z.string().trim().min(2).max(120).optional(),
  body: z.string().trim().min(2).max(600).optional(),
  type: z.enum(BROADCAST_TYPES).optional(),
  priority: z.enum(BROADCAST_PRIORITIES).optional(),
  scheduledFor: z.string().datetime().optional(),
  timezone: z.string().trim().max(80).optional(),
});

export const cancelBroadcastSchema = z.object({
  reason: z.string().trim().min(2).max(300).optional(),
});

export const updateNotificationPolicySchema = z.object({
  maxBatchRecipients: z.coerce.number().int().min(50).max(10000).optional(),
  maxRetryAttempts: z.coerce.number().int().min(1).max(10).optional(),
  allowScheduledBroadcasts: z.boolean().optional(),
  criticalBypassQuietHours: z.boolean().optional(),
  requireConfirmAboveRecipients: z.coerce.number().int().min(1).max(5000).optional(),
  reason: z.string().trim().min(2).max(300).optional(),
});

export const getNotificationAnalytics = asyncHandler(async (req, res) => {
  const overview = await adminNotificationsService.getNotificationControlCenterOverview(
    req.query,
  );
  return new ApiResponse(
    StatusCodes.OK,
    overview,
    "Notification analytics fetched.",
  ).send(res);
});

export const broadcastSystemNotification = asyncHandler(async (req, res) => {
  const result = await adminNotificationsService.createOrScheduleBroadcast({
    payload: req.body,
    actor: req.user,
    req,
  });

  const message = result.scheduled
    ? `System broadcast scheduled for ${result.recipientCount} estimated recipients.`
    : `System broadcast dispatched to ${result.dispatchedCount} users.`;

  return new ApiResponse(
    result.idempotentReplay ? StatusCodes.OK : StatusCodes.CREATED,
    result,
    message,
  ).send(res);
});

export const getBroadcastDetails = asyncHandler(async (req, res) => {
  const result = await adminNotificationsService.getBroadcastDetails({
    broadcastId: req.params.broadcastId,
    query: req.query,
  });
  return new ApiResponse(
    StatusCodes.OK,
    result,
    "Broadcast details fetched.",
  ).send(res);
});

export const updateScheduledBroadcast = asyncHandler(async (req, res) => {
  const updated = await adminNotificationsService.updateScheduledBroadcast({
    broadcastId: req.params.broadcastId,
    patch: req.body,
    actor: req.user,
    req,
  });
  return new ApiResponse(
    StatusCodes.OK,
    { broadcast: updated },
    "Scheduled broadcast updated.",
  ).send(res);
});

export const cancelBroadcast = asyncHandler(async (req, res) => {
  const updated = await adminNotificationsService.cancelBroadcast({
    broadcastId: req.params.broadcastId,
    reason: req.body?.reason,
    actor: req.user,
    req,
  });
  return new ApiResponse(
    StatusCodes.OK,
    { broadcast: updated },
    "Broadcast cancelled.",
  ).send(res);
});

export const listDeliveryLogs = asyncHandler(async (req, res) => {
  const result = await adminNotificationsService.listDeliveryLogs(req.query);
  return new ApiResponse(
    StatusCodes.OK,
    result,
    "Notification delivery logs fetched.",
  ).send(res);
});

export const retryDeliveryLog = asyncHandler(async (req, res) => {
  const updated = await adminNotificationsService.retryDeliveryLog({
    logId: req.params.logId,
    actor: req.user,
    req,
  });
  return new ApiResponse(
    StatusCodes.OK,
    { delivery: updated },
    "Delivery retry processed.",
  ).send(res);
});

export const retryFailedForBroadcast = asyncHandler(async (req, res) => {
  const result = await adminNotificationsService.retryFailedForBroadcast({
    broadcastId: req.params.broadcastId,
    actor: req.user,
    req,
  });
  return new ApiResponse(
    StatusCodes.OK,
    result,
    `Retried ${result.retried} failed deliveries (${result.succeeded} succeeded).`,
  ).send(res);
});

export const previewAudienceTargets = asyncHandler(async (req, res) => {
  const result = await adminNotificationsService.previewAudienceTargets(req.query);
  return new ApiResponse(
    StatusCodes.OK,
    result,
    "Audience preview computed.",
  ).send(res);
});

export const updateNotificationPolicy = asyncHandler(async (req, res) => {
  const policy = await adminNotificationsService.updateNotificationPolicy({
    patch: req.body,
    actor: req.user,
    req,
  });
  return new ApiResponse(
    StatusCodes.OK,
    { policy },
    "Notification policy updated.",
  ).send(res);
});

export const listNotificationAuditLogs = asyncHandler(async (req, res) => {
  const result = await adminNotificationsService.listNotificationAuditLogs(req.query);
  return new ApiResponse(
    StatusCodes.OK,
    result,
    "Notification audit logs fetched.",
  ).send(res);
});
