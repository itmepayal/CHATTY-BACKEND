import { z } from "zod";
import { StatusCodes } from "http-status-codes";
import asyncHandler from "../../../middlewares/asyncHandler.middleware.js";
import ApiResponse from "../../../shared/responses/api-response.js";
import ApiError from "../../../shared/errors/api-error.js";
import Notification from "../../notifications/models/notification.model.js";
import User from "../../users/models/users.model.js";
import AdminAuditLog from "../audit/models/admin-audit-log.model.js";
import * as notificationService from "../../notifications/services/notification.service.js";
import { recordAuditLog } from "../audit/services/admin-audit.service.js";
import { isValidObjectId } from "../../../shared/utils/object-id.util.js";

export const broadcastNotificationSchema = z.object({
  title: z.string().trim().min(2).max(120),
  body: z.string().trim().min(2).max(600),
  type: z.enum(["system_announcement", "system_maintenance"]).default("system_announcement"),
  priority: z.enum(["normal", "high", "critical"]).default("high"),
  targetScope: z.enum(["all_active", "admins_only", "specific_users"]).default("all_active"),
  userIds: z.array(z.string()).max(200).optional(),
});

export const getNotificationAnalytics = asyncHandler(async (req, res) => {
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));
  const last24h = new Date(Date.now() - 24 * 60 * 60 * 1000);

  const [
    totalInApp,
    unreadCount,
    readCount,
    sent24h,
    byCategory,
    recentBroadcasts,
    broadcastTotal,
  ] = await Promise.all([
    Notification.countDocuments({}),
    Notification.countDocuments({ isRead: false }),
    Notification.countDocuments({ isRead: true }),
    Notification.countDocuments({ createdAt: { $gte: last24h } }),
    Notification.aggregate([{ $group: { _id: "$category", count: { $sum: 1 } } }]),
    AdminAuditLog.find({ action: "notification.broadcast" })
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    AdminAuditLog.countDocuments({ action: "notification.broadcast" }),
  ]);

  return new ApiResponse(
    StatusCodes.OK,
    {
      summary: {
        totalInApp,
        readCount,
        unreadCount,
        readRatePercent:
          totalInApp > 0 ? Number(((readCount / totalInApp) * 100).toFixed(1)) : 0,
        sent24h,
        byCategory: Object.fromEntries(byCategory.map((c) => [c._id, c.count])),
        // Web push delivery telemetry is not tracked by Chatty backend
        pushDeliveryCount: null,
        pushFailureCount: null,
      },
      dataAvailability: {
        inAppTracked: true,
        webPushDeliveryTracked: false,
        note: "Metrics reflect persisted in-app notifications; browser Web Push delivery receipts are not tracked.",
      },
      broadcasts: {
        items: recentBroadcasts.map((b) => ({ ...b, id: String(b._id) })),
        pagination: {
          page,
          limit,
          total: broadcastTotal,
          totalPages: Math.max(1, Math.ceil(broadcastTotal / limit)),
        },
      },
    },
    "Notification analytics fetched.",
  ).send(res);
});

export const broadcastSystemNotification = asyncHandler(async (req, res) => {
  const { title, body, type, priority, targetScope, userIds = [] } = req.body;

  let recipients = [];
  if (targetScope === "specific_users") {
    const validIds = userIds.filter(isValidObjectId);
    if (validIds.length === 0) {
      throw new ApiError(StatusCodes.BAD_REQUEST, "Provide at least one valid target user ID.");
    }
    recipients = validIds;
  } else if (targetScope === "admins_only") {
    const admins = await User.find({
      status: "active",
      $or: [{ role: "admin" }, { adminRole: { $ne: null } }],
    })
      .select("_id")
      .limit(500)
      .lean();
    recipients = admins.map((u) => String(u._id));
  } else {
    // Bounded batched fan-out up to 2000 active users
    const activeUsers = await User.find({ status: "active" })
      .select("_id")
      .limit(2000)
      .lean();
    recipients = activeUsers.map((u) => String(u._id));
  }

  let delivered = 0;
  const BATCH_SIZE = 50;
  for (let i = 0; i < recipients.length; i += BATCH_SIZE) {
    const batch = recipients.slice(i, i + BATCH_SIZE);
    const settled = await Promise.allSettled(
      batch.map((recipientId) =>
        notificationService.dispatchNotification({
          recipientId,
          senderId: req.user._id || req.user.id,
          category: "system",
          type,
          title,
          body,
          priority,
          data: { broadcast: true, targetScope },
        }),
      ),
    );
    delivered += settled.filter((r) => r.status === "fulfilled").length;
  }

  await recordAuditLog({
    req,
    action: "notification.broadcast",
    targetType: "notification",
    targetId: targetScope,
    reason: title,
    metadata: {
      type,
      priority,
      targetScope,
      recipientCount: recipients.length,
      deliveredCount: delivered,
    },
  });

  return new ApiResponse(
    StatusCodes.CREATED,
    {
      targetScope,
      recipientCount: recipients.length,
      dispatchedCount: delivered,
    },
    `System broadcast dispatched to ${delivered} users.`,
  ).send(res);
});
