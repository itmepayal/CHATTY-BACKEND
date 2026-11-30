import mongoose from "mongoose";
import User from "../../users/models/users.model.js";
import Group from "../../groups/models/group.model.js";
import { onlineUsers } from "../../../infrastructure/socket/socket-state.js";
import { NotificationBroadcast } from "../models/notification-broadcast.model.js";
import { NotificationDeliveryLog } from "../models/notification-delivery-log.model.js";
import { NotificationPolicy } from "../models/notification-policy.model.js";
import { dispatchNotificationWithOutcome } from "./notification.service.js";
import { emitAdminEvent } from "../../admin/socket/admin.socket.js";
import { recordAuditLog } from "../../admin/audit/services/admin-audit.service.js";
import { isValidObjectId } from "../../../shared/utils/object-id.util.js";

const BATCH_SIZE = 50;
const BROADCAST_TICK_MS = 30 * 1000;
let pollTimer = null;
let tickInFlight = null;

export const mapBroadcastTypeToNotificationType = (broadcastType) => {
  if (broadcastType === "system_maintenance") return "system_maintenance";
  if (broadcastType === "system_alert" || broadcastType === "security_alert") {
    return "system_alert";
  }
  return "system_announcement";
};

export const getNotificationPolicy = async () => {
  if (mongoose.connection.readyState !== 1) {
    return {
      key: "global",
      maxBatchRecipients: 2000,
      maxRetryAttempts: 3,
      allowScheduledBroadcasts: true,
      criticalBypassQuietHours: true,
      requireConfirmAboveRecipients: 10,
    };
  }
  const doc = await NotificationPolicy.findOneAndUpdate(
    { key: "global" },
    { $setOnInsert: { key: "global" } },
    { upsert: true, new: true },
  ).lean();
  return doc;
};

export const resolveBroadcastRecipients = async ({
  targetScope,
  userIds = [],
  groupIds = [],
  maxRecipients = 2000,
}) => {
  const cap = Math.min(10000, Math.max(1, Number(maxRecipients) || 2000));

  if (targetScope === "specific_users") {
    const validIds = Array.from(new Set(userIds.filter(isValidObjectId).map(String)));
    if (validIds.length === 0) return [];
    const existing = await User.find({ _id: { $in: validIds } })
      .select("_id")
      .limit(cap)
      .lean();
    return existing.map((u) => String(u._id));
  }

  if (targetScope === "specific_groups") {
    const validGroupIds = Array.from(new Set(groupIds.filter(isValidObjectId).map(String)));
    if (validGroupIds.length === 0) return [];
    const groups = await Group.find({
      _id: { $in: validGroupIds },
      status: { $ne: "suspended" },
    })
      .select("members.userId owner")
      .lean();
    const memberSet = new Set();
    for (const g of groups) {
      if (g.owner) memberSet.add(String(g.owner));
      for (const m of g.members || []) {
        if (m.userId) memberSet.add(String(m.userId));
      }
    }
    return Array.from(memberSet).slice(0, cap);
  }

  if (targetScope === "admins_only") {
    const admins = await User.find({
      status: "active",
      $or: [
        { role: "admin" },
        { adminRole: { $ne: null } },
        { "adminRoles.0": { $exists: true } },
      ],
    })
      .select("_id")
      .limit(cap)
      .lean();
    return admins.map((u) => String(u._id));
  }

  if (targetScope === "online_users") {
    const onlineIds = Array.from(onlineUsers.keys()).filter(isValidObjectId);
    if (onlineIds.length === 0) return [];
    const users = await User.find({
      _id: { $in: onlineIds },
      status: "active",
    })
      .select("_id")
      .limit(cap)
      .lean();
    return users.map((u) => String(u._id));
  }

  if (targetScope === "offline_users") {
    const onlineIds = Array.from(onlineUsers.keys())
      .filter(isValidObjectId)
      .map((id) => new mongoose.Types.ObjectId(id));
    const users = await User.find({
      status: "active",
      ...(onlineIds.length > 0 ? { _id: { $nin: onlineIds } } : {}),
    })
      .select("_id")
      .limit(cap)
      .lean();
    return users.map((u) => String(u._id));
  }

  if (targetScope === "all_registered") {
    const users = await User.find({})
      .select("_id")
      .limit(cap)
      .lean();
    return users.map((u) => String(u._id));
  }

  // Default: all_active
  const activeUsers = await User.find({ status: "active" })
    .select("_id")
    .limit(cap)
    .lean();
  return activeUsers.map((u) => String(u._id));
};

export const executeBroadcast = async (broadcastDoc) => {
  const policy = await getNotificationPolicy();
  const broadcastId = String(broadcastDoc._id);
  const notifType = mapBroadcastTypeToNotificationType(broadcastDoc.type);
  const allowSelf =
    broadcastDoc.targetScope === "specific_users" ||
    broadcastDoc.targetScope === "admins_only";

  const recipients = await resolveBroadcastRecipients({
    targetScope: broadcastDoc.targetScope,
    userIds: (broadcastDoc.targetUserIds || []).map(String),
    groupIds: (broadcastDoc.targetGroupIds || []).map(String),
    maxRecipients: policy.maxBatchRecipients || 2000,
  });

  let sentCount = 0;
  let socketDeliveredCount = 0;
  let suppressedCount = 0;
  let failedCount = 0;
  const maxAttempts = policy.maxRetryAttempts || 3;

  for (let i = 0; i < recipients.length; i += BATCH_SIZE) {
    const batch = recipients.slice(i, i + BATCH_SIZE);
    const results = await Promise.all(
      batch.map(async (recipientId) => {
        const outcome = await dispatchNotificationWithOutcome({
          recipientId,
          senderId: broadcastDoc.createdBy,
          category: "system",
          type: notifType,
          title: broadcastDoc.title,
          body: broadcastDoc.body,
          priority: broadcastDoc.priority,
          broadcastId: broadcastDoc._id,
          dedupKey: `broadcast:${broadcastId}:${recipientId}`,
          allowSelf,
          bypassQuietHoursOnCritical: policy.criticalBypassQuietHours !== false,
          data: {
            broadcast: true,
            broadcastId,
            broadcastSubType: broadcastDoc.type,
            targetScope: broadcastDoc.targetScope,
          },
        });

        let logStatus = "failed";
        if (outcome.status === "delivered") logStatus = "delivered";
        else if (outcome.status === "sent") logStatus = "sent";
        else if (outcome.status === "duplicate") logStatus = "sent";
        else if (outcome.status === "suppressed") logStatus = "suppressed";

        return {
          recipientId,
          outcome,
          logEntry: {
            broadcastId: broadcastDoc._id,
            notificationId: outcome.notificationId || null,
            recipientId,
            type: broadcastDoc.type,
            priority: broadcastDoc.priority,
            channel: "in_app_socket",
            status: logStatus,
            attemptCount: 1,
            maxAttempts,
            lastAttemptAt: new Date(),
            nextRetryAt:
              logStatus === "failed" && !outcome.permanentFailure
                ? new Date(Date.now() + 30 * 1000)
                : null,
            failureReason: outcome.error ? String(outcome.error).slice(0, 300) : null,
            permanentFailure: Boolean(outcome.permanentFailure),
            suppressionReason: outcome.suppressionReason || null,
            retryHistory: [
              {
                attempt: 1,
                status: logStatus,
                reason: outcome.error || outcome.suppressionReason || null,
                timestamp: new Date(),
              },
            ],
          },
        };
      }),
    );

    const logDocs = [];
    for (const r of results) {
      logDocs.push(r.logEntry);
      if (r.logEntry.status === "delivered") {
        sentCount += 1;
        socketDeliveredCount += 1;
      } else if (r.logEntry.status === "sent") {
        sentCount += 1;
      } else if (r.logEntry.status === "suppressed") {
        suppressedCount += 1;
      } else {
        failedCount += 1;
      }
    }

    if (logDocs.length > 0) {
      await NotificationDeliveryLog.insertMany(logDocs, { ordered: false }).catch(
        () => {},
      );
    }
  }

  let finalStatus = "completed";
  if (recipients.length > 0 && failedCount === recipients.length && sentCount === 0) {
    finalStatus = "failed";
  } else if (failedCount > 0) {
    finalStatus = "partial_failure";
  }

  const updatedBroadcast = await NotificationBroadcast.findByIdAndUpdate(
    broadcastDoc._id,
    {
      $set: {
        status: finalStatus,
        dispatchedAt: broadcastDoc.dispatchedAt || new Date(),
        completedAt: new Date(),
        metrics: {
          targetCount: recipients.length,
          sentCount,
          socketDeliveredCount,
          suppressedCount,
          failedCount,
          retriedCount: broadcastDoc.metrics?.retriedCount || 0,
        },
      },
    },
    { new: true },
  ).lean();

  emitAdminEvent("admin:notifications", "admin:notification:broadcast", {
    broadcastId,
    status: finalStatus,
    metrics: updatedBroadcast.metrics,
  });
  emitAdminEvent("admin:global", "admin:notification:broadcast", {
    broadcastId,
    status: finalStatus,
  });

  return updatedBroadcast;
};

export const retryDeliveryLogEntry = async ({
  logId,
  actor = null,
  req = null,
}) => {
  const log = await NotificationDeliveryLog.findById(logId);
  if (!log) {
    throw new Error("Delivery log not found.");
  }
  if (log.permanentFailure) {
    throw new Error("Permanent failures cannot be retried.");
  }
  if (!["failed", "retrying"].includes(log.status)) {
    throw new Error(`Delivery in status '${log.status}' is not eligible for retry.`);
  }
  if (log.attemptCount >= log.maxAttempts) {
    log.permanentFailure = true;
    log.nextRetryAt = null;
    await log.save();
    throw new Error(`Maximum retry attempts (${log.maxAttempts}) reached.`);
  }

  const broadcast = log.broadcastId
    ? await NotificationBroadcast.findById(log.broadcastId).lean()
    : null;
  if (!broadcast) {
    log.permanentFailure = true;
    log.status = "failed";
    log.failureReason = "Associated broadcast record unavailable.";
    await log.save();
    throw new Error("Associated broadcast not found.");
  }

  const policy = await getNotificationPolicy();
  const nextAttempt = log.attemptCount + 1;
  const notifType = mapBroadcastTypeToNotificationType(broadcast.type);

  const outcome = await dispatchNotificationWithOutcome({
    recipientId: log.recipientId,
    senderId: broadcast.createdBy,
    category: "system",
    type: notifType,
    title: broadcast.title,
    body: broadcast.body,
    priority: broadcast.priority,
    broadcastId: broadcast._id,
    dedupKey: `broadcast:${String(broadcast._id)}:${String(log.recipientId)}:retry${nextAttempt}`,
    allowSelf: true,
    bypassQuietHoursOnCritical: policy.criticalBypassQuietHours !== false,
    data: {
      broadcast: true,
      broadcastId: String(broadcast._id),
      broadcastSubType: broadcast.type,
      targetScope: broadcast.targetScope,
      retryAttempt: nextAttempt,
    },
  });

  let nextStatus = "failed";
  if (outcome.status === "delivered") nextStatus = "delivered";
  else if (outcome.status === "sent" || outcome.status === "duplicate") nextStatus = "sent";
  else if (outcome.status === "suppressed") nextStatus = "suppressed";

  const exhausted = nextStatus === "failed" && nextAttempt >= log.maxAttempts;
  const backoffMs = 30 * 1000 * 2 ** (nextAttempt - 1);

  log.attemptCount = nextAttempt;
  log.lastAttemptAt = new Date();
  log.status = nextStatus;
  log.notificationId = outcome.notificationId || log.notificationId;
  log.suppressionReason = outcome.suppressionReason || null;
  log.failureReason = outcome.error ? String(outcome.error).slice(0, 300) : null;
  log.permanentFailure = Boolean(outcome.permanentFailure || exhausted);
  log.nextRetryAt =
    nextStatus === "failed" && !log.permanentFailure
      ? new Date(Date.now() + backoffMs)
      : null;
  log.retryHistory.push({
    attempt: nextAttempt,
    status: nextStatus,
    reason: outcome.error || outcome.suppressionReason || "retry executed",
    timestamp: new Date(),
  });
  await log.save();

  if (broadcast) {
    const incObj = { "metrics.retriedCount": 1 };
    if (nextStatus === "delivered") {
      incObj["metrics.sentCount"] = 1;
      incObj["metrics.socketDeliveredCount"] = 1;
      incObj["metrics.failedCount"] = -1;
    } else if (nextStatus === "sent") {
      incObj["metrics.sentCount"] = 1;
      incObj["metrics.failedCount"] = -1;
    } else if (nextStatus === "suppressed") {
      incObj["metrics.suppressedCount"] = 1;
      incObj["metrics.failedCount"] = -1;
    }
    await NotificationBroadcast.findByIdAndUpdate(broadcast._id, {
      $inc: incObj,
    }).catch(() => {});
  }

  if (actor) {
    await recordAuditLog({
      req,
      actor,
      action: "notification.delivery_retry",
      targetType: "notification",
      targetId: String(log._id),
      metadata: {
        broadcastId: String(broadcast._id),
        recipientId: String(log.recipientId),
        attempt: nextAttempt,
        resultStatus: nextStatus,
      },
    }).catch(() => {});
  }

  emitAdminEvent("admin:notifications", "admin:notification:delivery", {
    logId: String(log._id),
    broadcastId: String(broadcast._id),
    status: nextStatus,
  });

  return log.toObject();
};

export const reconcileDueBroadcasts = async ({ now = new Date() } = {}) => {
  if (mongoose.connection.readyState !== 1) return { processed: 0, retried: 0 };

  let processed = 0;
  let retried = 0;

  // Atomically claim due scheduled broadcasts one by one (worker restart & multi-worker safe)
  while (true) {
    const claimed = await NotificationBroadcast.findOneAndUpdate(
      {
        status: "scheduled",
        scheduledFor: { $lte: now },
      },
      {
        $set: {
          status: "processing",
          dispatchedAt: now,
        },
      },
      { sort: { scheduledFor: 1 }, new: true },
    ).lean();

    if (!claimed) break;

    try {
      await executeBroadcast(claimed);
      await recordAuditLog({
        actorLabel: "system-scheduler",
        action: "notification.scheduled_dispatched",
        targetType: "notification",
        targetId: String(claimed._id),
        reason: claimed.title,
        metadata: {
          targetScope: claimed.targetScope,
          scheduledFor: claimed.scheduledFor,
        },
      }).catch(() => {});
      processed += 1;
    } catch (err) {
      await NotificationBroadcast.findByIdAndUpdate(claimed._id, {
        $set: {
          status: "failed",
          lastError: err?.message || "Scheduled dispatch failed.",
          completedAt: new Date(),
        },
      }).catch(() => {});
    }
  }

  // Sweep retryable delivery logs with due nextRetryAt
  const dueRetries = await NotificationDeliveryLog.find({
    status: { $in: ["failed", "retrying"] },
    permanentFailure: false,
    nextRetryAt: { $lte: now },
  })
    .select("_id")
    .limit(25)
    .lean();

  for (const entry of dueRetries) {
    try {
      await retryDeliveryLogEntry({ logId: entry._id });
      retried += 1;
    } catch {
      // Marked failed/exhausted inside retryDeliveryLogEntry
    }
  }

  return { processed, retried };
};

export const startBroadcastScheduler = async () => {
  if (pollTimer) return;
  await reconcileDueBroadcasts().catch(() => {});
  pollTimer = setInterval(() => {
    if (tickInFlight) return;
    tickInFlight = reconcileDueBroadcasts()
      .catch((err) =>
        console.error("[BroadcastScheduler] tick error:", err?.message || err),
      )
      .finally(() => {
        tickInFlight = null;
      });
  }, BROADCAST_TICK_MS);
  if (typeof pollTimer.unref === "function") {
    pollTimer.unref();
  }
};

export const stopBroadcastScheduler = () => {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
};
