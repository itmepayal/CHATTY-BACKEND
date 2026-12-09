import mongoose from "mongoose";
import { StatusCodes } from "http-status-codes";
import ApiError from "../../../shared/errors/api-error.js";
import Notification from "../../notifications/models/notification.model.js";
import User from "../../users/models/users.model.js";
import Group from "../../groups/models/group.model.js";
import AdminAuditLog from "../audit/models/admin-audit-log.model.js";
import { NotificationBroadcast } from "../../notifications/models/notification-broadcast.model.js";
import { NotificationDeliveryLog } from "../../notifications/models/notification-delivery-log.model.js";
import { NotificationPolicy } from "../../notifications/models/notification-policy.model.js";
import { NotificationOutbox } from "../../notifications/models/notification-outbox.model.js";
import { PushEndpoint } from "../../notifications/models/push-endpoint.model.js";
import { getPushWorkerStatus } from "../../notifications/services/push-outbox.service.js";
import {
  executeBroadcast,
  getNotificationPolicy,
  resolveBroadcastRecipients,
  retryDeliveryLogEntry,
} from "../../notifications/services/broadcast-scheduler.service.js";
import { recordAuditLog } from "../audit/services/admin-audit.service.js";
import { emitAdminEvent } from "../socket/admin.socket.js";
import { isValidObjectId } from "../../../shared/utils/object-id.util.js";

const RANGE_WINDOWS_MS = Object.freeze({
  "24h": 24 * 60 * 60 * 1000,
  "7d": 7 * 24 * 60 * 60 * 1000,
  "30d": 30 * 24 * 60 * 60 * 1000,
});

const escapeRegex = (str) => String(str).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const buildNotificationTrends = async ({ start, end, rangeKey }) => {
  const isHourly = rangeKey === "24h";
  const format = isHourly ? "%Y-%m-%d %H:00" : "%Y-%m-%d";

  const rows = await Notification.aggregate([
    { $match: { createdAt: { $gte: start, $lte: end } } },
    {
      $group: {
        _id: { $dateToString: { format, date: "$createdAt" } },
        total: { $sum: 1 },
        read: { $sum: { $cond: ["$isRead", 1, 0] } },
      },
    },
    { $sort: { _id: 1 } },
  ]);

  const rowMap = new Map(rows.map((r) => [r._id, r]));
  const points = [];
  const stepMs = isHourly ? 60 * 60 * 1000 : 24 * 60 * 60 * 1000;
  const cursor = new Date(start);
  if (isHourly) cursor.setUTCMinutes(0, 0, 0);
  else cursor.setUTCHours(0, 0, 0, 0);

  let guard = 0;
  while (cursor <= end && guard < 45) {
    guard += 1;
    const key = isHourly
      ? `${cursor.toISOString().slice(0, 13).replace("T", " ")}:00`
      : cursor.toISOString().slice(0, 10);
    const label = isHourly ? key.slice(11) : key.slice(5);
    const hit = rowMap.get(key);
    points.push({
      label,
      value: hit?.total || 0,
      secondaryValue: hit?.read || 0,
    });
    cursor.setTime(cursor.getTime() + stepMs);
  }
  return points;
};

export const getNotificationControlCenterOverview = async (query = {}) => {
  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(query.limit) || 20));
  const rangeKey = RANGE_WINDOWS_MS[query.range] ? String(query.range) : "7d";
  const now = new Date();
  const rangeStart = new Date(now.getTime() - RANGE_WINDOWS_MS[rangeKey]);
  const last24h = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const startOfDay = new Date(now);
  startOfDay.setUTCHours(0, 0, 0, 0);
  const startOfWeek = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
  const startOfMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));

  const broadcastFilter = {};
  if (query.status && query.status !== "all") {
    broadcastFilter.status = String(query.status);
  }
  if (query.type && query.type !== "all") {
    broadcastFilter.type = String(query.type);
  }
  if (query.priority && query.priority !== "all") {
    broadcastFilter.priority = String(query.priority);
  }
  if (query.search) {
    const safeRegex = new RegExp(escapeRegex(String(query.search).trim()), "i");
    broadcastFilter.$or = [
      { title: safeRegex },
      { body: safeRegex },
      { actorEmail: safeRegex },
      { targetScope: safeRegex },
    ];
  }

  const [
    totalInApp,
    unreadCount,
    readCount,
    sent24h,
    sentToday,
    sentWeek,
    sentMonth,
    byCategory,
    deliveryBreakdownAgg,
    broadcastCount,
    scheduledCount,
    broadcastItems,
    broadcastFilteredTotal,
    auditBroadcastCount,
    policy,
    trends,
    outboxBreakdownAgg,
    endpointsByPlatformAgg,
    invalidEndpointCount,
    openedCount,
    pushChannelAgg,
  ] = await Promise.all([
    Notification.countDocuments({}),
    Notification.countDocuments({ isRead: false }),
    Notification.countDocuments({ isRead: true }),
    Notification.countDocuments({ createdAt: { $gte: last24h } }),
    Notification.countDocuments({ createdAt: { $gte: startOfDay } }),
    Notification.countDocuments({ createdAt: { $gte: startOfWeek } }),
    Notification.countDocuments({ createdAt: { $gte: startOfMonth } }),
    Notification.aggregate([{ $group: { _id: "$category", count: { $sum: 1 } } }]),
    NotificationDeliveryLog.aggregate([
      { $group: { _id: "$status", count: { $sum: 1 } } },
    ]),
    NotificationBroadcast.countDocuments({}),
    NotificationBroadcast.countDocuments({ status: "scheduled" }),
    NotificationBroadcast.find(broadcastFilter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .populate("createdBy", "fullName email")
      .lean(),
    NotificationBroadcast.countDocuments(broadcastFilter),
    AdminAuditLog.countDocuments({ action: "notification.broadcast" }),
    getNotificationPolicy(),
    buildNotificationTrends({ start: rangeStart, end: now, rangeKey }),
    NotificationOutbox.aggregate([{ $group: { _id: "$status", count: { $sum: 1 } } }]),
    PushEndpoint.aggregate([
      { $match: { isActive: true, isRevoked: false } },
      { $group: { _id: "$platform", count: { $sum: 1 } } },
    ]),
    PushEndpoint.countDocuments({ isRevoked: true }),
    NotificationDeliveryLog.countDocuments({ openedAt: { $ne: null } }),
    NotificationDeliveryLog.aggregate([
      { $match: { channel: { $in: ["fcm", "web_push"] } } },
      { $group: { _id: { channel: "$channel", status: "$status" }, count: { $sum: 1 } } },
    ]),
  ]);

  const deliveryStats = {
    sent: 0,
    delivered: 0,
    read: 0,
    suppressed: 0,
    failed: 0,
    retrying: 0,
    queued: 0,
    cancelled: 0,
    ...Object.fromEntries(deliveryBreakdownAgg.map((d) => [d._id, d.count])),
  };

  const trackedAttempts =
    deliveryStats.sent +
    deliveryStats.delivered +
    deliveryStats.read +
    deliveryStats.failed +
    deliveryStats.retrying;

  const successDeliveredCount =
    deliveryStats.sent + deliveryStats.delivered + deliveryStats.read;

  const deliverySuccessRate =
    trackedAttempts > 0
      ? Number(((successDeliveredCount / trackedAttempts) * 100).toFixed(1))
      : null;

  const failureRate =
    trackedAttempts > 0
      ? Number(
          (((deliveryStats.failed + deliveryStats.retrying) / trackedAttempts) * 100).toFixed(1),
        )
      : null;

  // Backward compatibility: if historical AdminAuditLog broadcasts exist prior to NotificationBroadcast model, merge cleanly when no filters active
  let formattedBroadcasts = broadcastItems.map((b) => ({
    ...b,
    id: String(b._id),
    actorEmail: b.actorEmail || b.createdBy?.email || "Admin",
    reason: b.title,
    metadata: {
      type: b.type,
      priority: b.priority,
      targetScope: b.targetScope,
      recipientCount: b.metrics?.targetCount ?? 0,
      deliveredCount: b.metrics?.sentCount ?? 0,
      socketDeliveredCount: b.metrics?.socketDeliveredCount ?? 0,
      suppressedCount: b.metrics?.suppressedCount ?? 0,
      failedCount: b.metrics?.failedCount ?? 0,
    },
  }));

  let finalBroadcastTotal = broadcastFilteredTotal;

  if (
    broadcastCount === 0 &&
    auditBroadcastCount > 0 &&
    !query.status &&
    !query.type &&
    !query.priority &&
    !query.search
  ) {
    const legacy = await AdminAuditLog.find({ action: "notification.broadcast" })
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean();
    formattedBroadcasts = legacy.map((b) => ({
      ...b,
      id: String(b._id),
      title: b.reason || "Legacy Announcement",
      type: b.metadata?.type || "system_announcement",
      priority: b.metadata?.priority || "high",
      targetScope: b.metadata?.targetScope || b.targetId || "all_active",
      status: "completed",
      metrics: {
        targetCount: b.metadata?.recipientCount ?? 0,
        sentCount: b.metadata?.deliveredCount ?? 0,
        socketDeliveredCount: b.metadata?.deliveredCount ?? 0,
        suppressedCount: 0,
        failedCount: 0,
      },
      isLegacyAuditEntry: true,
    }));
    finalBroadcastTotal = auditBroadcastCount;
  }

  const outboxStats = Object.fromEntries(
    (outboxBreakdownAgg || []).map((o) => [o._id, o.count]),
  );
  const endpointsByPlatform = Object.fromEntries(
    (endpointsByPlatformAgg || []).map((e) => [e._id, e.count]),
  );
  const pushTracked = Array.isArray(pushChannelAgg) && pushChannelAgg.length > 0;
  let pushAcceptedCount = 0;
  let pushFailedCount = 0;
  for (const row of pushChannelAgg || []) {
    if (row._id?.status === "delivered" || row._id?.status === "sent" || row._id?.status === "read") {
      pushAcceptedCount += row.count;
    } else if (row._id?.status === "failed") {
      pushFailedCount += row.count;
    }
  }
  const openRatePercent =
    totalInApp > 0 ? Number(((openedCount / totalInApp) * 100).toFixed(1)) : 0;

  return {
    range: rangeKey,
    policy,
    workerStatus: getPushWorkerStatus(),
    summary: {
      totalInApp,
      readCount,
      unreadCount,
      openedCount,
      openRatePercent,
      readRatePercent:
        totalInApp > 0 ? Number(((readCount / totalInApp) * 100).toFixed(1)) : 0,
      sent24h,
      sentToday,
      sentWeek,
      sentMonth,
      broadcastCount: Math.max(broadcastCount, auditBroadcastCount),
      scheduledCount,
      deliverySuccessRate,
      failureRate,
      deliveryBreakdown: deliveryStats,
      byCategory: Object.fromEntries(byCategory.map((c) => [c._id, c.count])),
      pushDeliveryCount: pushTracked ? pushAcceptedCount : null,
      pushFailureCount: pushTracked ? pushFailedCount : null,
      invalidTokenCount: invalidEndpointCount,
      outboxStats,
      endpointsByPlatform,
    },
    dataAvailability: {
      inAppTracked: true,
      broadcastDeliveryTracked: trackedAttempts > 0,
      webPushDeliveryTracked: pushTracked,
      note: "Provider-accepted FCM/WebPush deliveries, retries, invalid tokens, and notification opens are tracked via the Notification Outbox; final OS display receipts depend on device connectivity.",
    },
    trends,
    broadcasts: {
      items: formattedBroadcasts,
      pagination: {
        page,
        limit,
        total: finalBroadcastTotal,
        totalPages: Math.max(1, Math.ceil(finalBroadcastTotal / limit)),
      },
    },
  };
};

export const createOrScheduleBroadcast = async ({
  payload,
  actor,
  req,
}) => {
  const {
    title,
    body,
    type = "system_announcement",
    priority = "high",
    targetScope = "all_active",
    userIds = [],
    groupIds = [],
    scheduledFor = null,
    timezone = "UTC",
    idempotencyKey = null,
  } = payload;

  if (idempotencyKey) {
    const existing = await NotificationBroadcast.findOne({ idempotencyKey }).lean();
    if (existing) {
      return {
        idempotentReplay: true,
        broadcast: { ...existing, id: String(existing._id) },
        targetScope: existing.targetScope,
        recipientCount: existing.metrics?.targetCount ?? 0,
        dispatchedCount: existing.metrics?.sentCount ?? 0,
      };
    }
  }

  const policy = await getNotificationPolicy();

  if (targetScope === "specific_users") {
    const validIds = userIds.filter(isValidObjectId);
    if (validIds.length === 0) {
      throw new ApiError(
        StatusCodes.BAD_REQUEST,
        "Provide at least one valid target user ID.",
      );
    }
  }

  if (targetScope === "specific_groups") {
    const validGroupIds = groupIds.filter(isValidObjectId);
    if (validGroupIds.length === 0) {
      throw new ApiError(
        StatusCodes.BAD_REQUEST,
        "Provide at least one valid target group ID.",
      );
    }
  }

  let parsedSchedule = null;
  if (scheduledFor) {
    if (policy.allowScheduledBroadcasts === false) {
      throw new ApiError(
        StatusCodes.FORBIDDEN,
        "Scheduled broadcasts are currently disabled by notification policy.",
      );
    }
    parsedSchedule = new Date(scheduledFor);
    if (Number.isNaN(parsedSchedule.getTime())) {
      throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid scheduledFor timestamp.");
    }
    if (parsedSchedule.getTime() <= Date.now() + 5000) {
      throw new ApiError(
        StatusCodes.BAD_REQUEST,
        "Scheduled dispatch time must be in the future.",
      );
    }
    if (parsedSchedule.getTime() > Date.now() + 90 * 24 * 60 * 60 * 1000) {
      throw new ApiError(
        StatusCodes.BAD_REQUEST,
        "Scheduled dispatch cannot exceed 90 days in advance.",
      );
    }
  }

  const resolvedPreviewRecipients = await resolveBroadcastRecipients({
    targetScope,
    userIds,
    groupIds,
    maxRecipients: policy.maxBatchRecipients || 2000,
  });

  const actorId = actor?._id || actor?.id;
  const broadcastDoc = await NotificationBroadcast.create({
    title,
    body,
    type,
    priority,
    targetScope,
    targetUserIds:
      targetScope === "specific_users"
        ? userIds.filter(isValidObjectId)
        : [],
    targetGroupIds:
      targetScope === "specific_groups"
        ? groupIds.filter(isValidObjectId)
        : [],
    status: parsedSchedule ? "scheduled" : "processing",
    scheduledFor: parsedSchedule,
    timezone: timezone || "UTC",
    dispatchedAt: parsedSchedule ? null : new Date(),
    ...(idempotencyKey ? { idempotencyKey } : {}),
    createdBy: actorId,
    actorEmail: actor?.email || null,
    metrics: {
      targetCount: resolvedPreviewRecipients.length,
      sentCount: 0,
      socketDeliveredCount: 0,
      suppressedCount: 0,
      failedCount: 0,
      retriedCount: 0,
    },
  });

  if (parsedSchedule) {
    await recordAuditLog({
      req,
      actor,
      action: "notification.broadcast_scheduled",
      targetType: "notification",
      targetId: String(broadcastDoc._id),
      reason: title,
      metadata: {
        broadcastId: String(broadcastDoc._id),
        type,
        priority,
        targetScope,
        scheduledFor: parsedSchedule.toISOString(),
        timezone,
        estimatedRecipients: resolvedPreviewRecipients.length,
      },
    });

    emitAdminEvent("admin:notifications", "admin:notification:broadcast", {
      broadcastId: String(broadcastDoc._id),
      status: "scheduled",
      scheduledFor: parsedSchedule.toISOString(),
    });

    return {
      idempotentReplay: false,
      broadcast: { ...broadcastDoc.toObject(), id: String(broadcastDoc._id) },
      targetScope,
      recipientCount: resolvedPreviewRecipients.length,
      dispatchedCount: 0,
      scheduled: true,
    };
  }

  const completed = await executeBroadcast(broadcastDoc);

  await recordAuditLog({
    req,
    actor,
    action: "notification.broadcast",
    targetType: "notification",
    targetId: targetScope,
    reason: title,
    metadata: {
      broadcastId: String(completed._id),
      type,
      priority,
      targetScope,
      recipientCount: completed.metrics.targetCount,
      deliveredCount: completed.metrics.sentCount,
      socketDeliveredCount: completed.metrics.socketDeliveredCount,
      suppressedCount: completed.metrics.suppressedCount,
      failedCount: completed.metrics.failedCount,
    },
  });

  return {
    idempotentReplay: false,
    broadcast: { ...completed, id: String(completed._id) },
    targetScope,
    recipientCount: completed.metrics.targetCount,
    dispatchedCount: completed.metrics.sentCount,
    socketDeliveredCount: completed.metrics.socketDeliveredCount,
    suppressedCount: completed.metrics.suppressedCount,
    failedCount: completed.metrics.failedCount,
    scheduled: false,
  };
};

export const getBroadcastDetails = async ({ broadcastId, query = {} }) => {
  if (!isValidObjectId(broadcastId)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid broadcast ID.");
  }

  const broadcast = await NotificationBroadcast.findById(broadcastId)
    .populate("createdBy", "fullName email")
    .populate("cancelledBy", "fullName email")
    .lean();

  if (!broadcast) {
    throw new ApiError(StatusCodes.NOT_FOUND, "Broadcast not found.");
  }

  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(query.limit) || 20));
  const filter = { broadcastId: broadcast._id };
  if (query.status && query.status !== "all") {
    filter.status = String(query.status);
  }

  const [logs, totalLogs, liveReadCount, statusBreakdown] = await Promise.all([
    NotificationDeliveryLog.find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .populate("recipientId", "fullName username email status")
      .lean(),
    NotificationDeliveryLog.countDocuments(filter),
    Notification.countDocuments({ broadcastId: broadcast._id, isRead: true }),
    NotificationDeliveryLog.aggregate([
      { $match: { broadcastId: broadcast._id } },
      { $group: { _id: "$status", count: { $sum: 1 } } },
    ]),
  ]);

  return {
    broadcast: { ...broadcast, id: String(broadcast._id), liveReadCount },
    deliveryBreakdown: Object.fromEntries(
      statusBreakdown.map((s) => [s._id, s.count]),
    ),
    deliveries: {
      items: logs.map((l) => ({ ...l, id: String(l._id) })),
      pagination: {
        page,
        limit,
        total: totalLogs,
        totalPages: Math.max(1, Math.ceil(totalLogs / limit)),
      },
    },
  };
};

export const updateScheduledBroadcast = async ({
  broadcastId,
  patch,
  actor,
  req,
}) => {
  if (!isValidObjectId(broadcastId)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid broadcast ID.");
  }

  const doc = await NotificationBroadcast.findById(broadcastId);
  if (!doc) {
    throw new ApiError(StatusCodes.NOT_FOUND, "Broadcast not found.");
  }
  if (doc.status !== "scheduled") {
    throw new ApiError(
      StatusCodes.CONFLICT,
      `Only scheduled broadcasts can be edited (current status: ${doc.status}).`,
    );
  }

  const previousState = {
    title: doc.title,
    body: doc.body,
    type: doc.type,
    priority: doc.priority,
    scheduledFor: doc.scheduledFor,
    timezone: doc.timezone,
  };

  if (patch.title !== undefined) doc.title = patch.title;
  if (patch.body !== undefined) doc.body = patch.body;
  if (patch.type !== undefined) doc.type = patch.type;
  if (patch.priority !== undefined) doc.priority = patch.priority;
  if (patch.timezone !== undefined) doc.timezone = patch.timezone;
  if (patch.scheduledFor !== undefined) {
    const dt = new Date(patch.scheduledFor);
    if (Number.isNaN(dt.getTime()) || dt.getTime() <= Date.now() + 5000) {
      throw new ApiError(
        StatusCodes.BAD_REQUEST,
        "scheduledFor must be a valid future timestamp.",
      );
    }
    doc.scheduledFor = dt;
  }

  await doc.save();

  await recordAuditLog({
    req,
    actor,
    action: "notification.broadcast_updated",
    targetType: "notification",
    targetId: String(doc._id),
    previousState,
    newState: {
      title: doc.title,
      body: doc.body,
      type: doc.type,
      priority: doc.priority,
      scheduledFor: doc.scheduledFor,
      timezone: doc.timezone,
    },
  });

  emitAdminEvent("admin:notifications", "admin:notification:broadcast", {
    broadcastId: String(doc._id),
    status: doc.status,
  });

  return { ...doc.toObject(), id: String(doc._id) };
};

export const cancelBroadcast = async ({
  broadcastId,
  reason = "Cancelled by administrator",
  actor,
  req,
}) => {
  if (!isValidObjectId(broadcastId)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid broadcast ID.");
  }

  const updated = await NotificationBroadcast.findOneAndUpdate(
    { _id: broadcastId, status: { $in: ["scheduled", "queued"] } },
    {
      $set: {
        status: "cancelled",
        cancelledAt: new Date(),
        cancelledBy: actor?._id || actor?.id || null,
        cancelReason: String(reason).slice(0, 300),
      },
    },
    { new: true },
  ).lean();

  if (!updated) {
    const exists = await NotificationBroadcast.findById(broadcastId).select("status").lean();
    if (!exists) {
      throw new ApiError(StatusCodes.NOT_FOUND, "Broadcast not found.");
    }
    throw new ApiError(
      StatusCodes.CONFLICT,
      `Broadcast in status '${exists.status}' cannot be cancelled.`,
    );
  }

  await NotificationDeliveryLog.updateMany(
    { broadcastId: updated._id, status: { $in: ["queued", "retrying"] } },
    { $set: { status: "cancelled", nextRetryAt: null } },
  ).catch(() => {});

  await recordAuditLog({
    req,
    actor,
    action: "notification.broadcast_cancelled",
    targetType: "notification",
    targetId: String(updated._id),
    reason,
    metadata: { title: updated.title, targetScope: updated.targetScope },
  });

  emitAdminEvent("admin:notifications", "admin:notification:broadcast", {
    broadcastId: String(updated._id),
    status: "cancelled",
  });

  return { ...updated, id: String(updated._id) };
};

export const listDeliveryLogs = async (query = {}) => {
  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(query.limit) || 25));

  const filter = {};
  if (query.status && query.status !== "all") {
    filter.status = String(query.status);
  }
  if (query.broadcastId && isValidObjectId(query.broadcastId)) {
    filter.broadcastId = new mongoose.Types.ObjectId(String(query.broadcastId));
  }
  if (query.search) {
    const safeRegex = new RegExp(escapeRegex(String(query.search).trim()), "i");
    const users = await User.find({
      $or: [{ fullName: safeRegex }, { email: safeRegex }, { username: safeRegex }],
    })
      .select("_id")
      .limit(200)
      .lean();
    const uids = users.map((u) => u._id);
    filter.$or = [
      { failureReason: safeRegex },
      { suppressionReason: safeRegex },
      { type: safeRegex },
      ...(uids.length > 0 ? [{ recipientId: { $in: uids } }] : []),
    ];
  }

  const [items, total, failureSummary] = await Promise.all([
    NotificationDeliveryLog.find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .populate("recipientId", "fullName username email status")
      .populate("broadcastId", "title type priority status")
      .lean(),
    NotificationDeliveryLog.countDocuments(filter),
    NotificationDeliveryLog.aggregate([
      { $match: { status: { $in: ["failed", "retrying", "suppressed"] } } },
      { $group: { _id: "$status", count: { $sum: 1 } } },
    ]),
  ]);

  return {
    items: items.map((l) => ({ ...l, id: String(l._id) })),
    summary: Object.fromEntries(failureSummary.map((s) => [s._id, s.count])),
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    },
  };
};

export const retryDeliveryLog = async ({ logId, actor, req }) => {
  if (!isValidObjectId(logId)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid delivery log ID.");
  }
  try {
    const updated = await retryDeliveryLogEntry({ logId, actor, req });
    return { ...updated, id: String(updated._id) };
  } catch (err) {
    throw new ApiError(StatusCodes.BAD_REQUEST, err.message);
  }
};

export const retryFailedForBroadcast = async ({ broadcastId, actor, req }) => {
  if (!isValidObjectId(broadcastId)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid broadcast ID.");
  }

  const eligible = await NotificationDeliveryLog.find({
    broadcastId,
    status: { $in: ["failed", "retrying"] },
    permanentFailure: false,
  })
    .select("_id")
    .limit(100)
    .lean();

  let retried = 0;
  let succeeded = 0;
  for (const row of eligible) {
    try {
      const updated = await retryDeliveryLogEntry({
        logId: row._id,
        actor,
        req,
      });
      retried += 1;
      if (["sent", "delivered", "read"].includes(updated.status)) {
        succeeded += 1;
      }
    } catch {
      retried += 1;
    }
  }

  return { eligibleCount: eligible.length, retried, succeeded };
};

export const previewAudienceTargets = async (query = {}) => {
  const scope = String(query.targetScope || "all_active");
  const search = String(query.search || "").trim();
  const userIds = Array.isArray(query.userIds)
    ? query.userIds
    : typeof query.userIds === "string"
      ? query.userIds.split(/[\s,]+/).filter(Boolean)
      : [];
  const groupIds = Array.isArray(query.groupIds)
    ? query.groupIds
    : typeof query.groupIds === "string"
      ? query.groupIds.split(/[\s,]+/).filter(Boolean)
      : [];

  const policy = await getNotificationPolicy();
  const recipientIds = await resolveBroadcastRecipients({
    targetScope: scope,
    userIds,
    groupIds,
    maxRecipients: policy.maxBatchRecipients || 2000,
  });

  let userOptions = [];
  let groupOptions = [];

  if (search) {
    const safeRegex = new RegExp(escapeRegex(search), "i");
    [userOptions, groupOptions] = await Promise.all([
      User.find({
        status: "active",
        $or: [{ fullName: safeRegex }, { email: safeRegex }, { username: safeRegex }],
      })
        .select("_id fullName username email role")
        .limit(15)
        .lean(),
      Group.find({ status: { $ne: "suspended" }, name: safeRegex })
        .select("_id name members")
        .limit(15)
        .lean(),
    ]);
  } else {
    [userOptions, groupOptions] = await Promise.all([
      User.find({ status: "active" })
        .select("_id fullName username email role")
        .sort({ createdAt: -1 })
        .limit(10)
        .lean(),
      Group.find({ status: { $ne: "suspended" } })
        .select("_id name members")
        .sort({ updatedAt: -1 })
        .limit(10)
        .lean(),
    ]);
  }

  return {
    targetScope: scope,
    estimatedRecipients: recipientIds.length,
    maxBatchRecipients: policy.maxBatchRecipients || 2000,
    users: userOptions.map((u) => ({ ...u, id: String(u._id) })),
    groups: groupOptions.map((g) => ({
      id: String(g._id),
      _id: g._id,
      name: g.name,
      memberCount: Array.isArray(g.members) ? g.members.length : 0,
    })),
  };
};

export const updateNotificationPolicy = async ({ patch, actor, req }) => {
  const prev = await getNotificationPolicy();
  const updateObj = { updatedBy: actor?._id || actor?.id || null };

  if (patch.maxBatchRecipients !== undefined) {
    updateObj.maxBatchRecipients = Number(patch.maxBatchRecipients);
  }
  if (patch.maxRetryAttempts !== undefined) {
    updateObj.maxRetryAttempts = Number(patch.maxRetryAttempts);
  }
  if (patch.allowScheduledBroadcasts !== undefined) {
    updateObj.allowScheduledBroadcasts = Boolean(patch.allowScheduledBroadcasts);
  }
  if (patch.criticalBypassQuietHours !== undefined) {
    updateObj.criticalBypassQuietHours = Boolean(patch.criticalBypassQuietHours);
  }
  if (patch.requireConfirmAboveRecipients !== undefined) {
    updateObj.requireConfirmAboveRecipients = Number(
      patch.requireConfirmAboveRecipients,
    );
  }

  const updated = await NotificationPolicy.findOneAndUpdate(
    { key: "global" },
    { $set: updateObj, $setOnInsert: { key: "global" } },
    { upsert: true, new: true },
  ).lean();

  await recordAuditLog({
    req,
    actor,
    action: "notification.policy_updated",
    targetType: "notification",
    targetId: "global",
    reason: patch.reason || "Updated notification broadcast policy",
    previousState: {
      maxBatchRecipients: prev.maxBatchRecipients,
      maxRetryAttempts: prev.maxRetryAttempts,
      allowScheduledBroadcasts: prev.allowScheduledBroadcasts,
      criticalBypassQuietHours: prev.criticalBypassQuietHours,
    },
    newState: {
      maxBatchRecipients: updated.maxBatchRecipients,
      maxRetryAttempts: updated.maxRetryAttempts,
      allowScheduledBroadcasts: updated.allowScheduledBroadcasts,
      criticalBypassQuietHours: updated.criticalBypassQuietHours,
    },
  });

  emitAdminEvent("admin:notifications", "admin:notification:policy", updated);
  return updated;
};

export const listNotificationAuditLogs = async (query = {}) => {
  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(query.limit) || 25));

  const filter = {
    $or: [{ targetType: "notification" }, { action: { $regex: /^notification\./i } }],
  };
  if (query.search) {
    const safeRegex = new RegExp(escapeRegex(String(query.search).trim()), "i");
    filter.$and = [
      {
        $or: [
          { action: safeRegex },
          { actorEmail: safeRegex },
          { reason: safeRegex },
          { targetId: safeRegex },
        ],
      },
    ];
  }

  const [items, total] = await Promise.all([
    AdminAuditLog.find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    AdminAuditLog.countDocuments(filter),
  ]);

  return {
    items,
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    },
  };
};
