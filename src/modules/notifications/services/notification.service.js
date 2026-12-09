/**
 * Notification Service
 * Domain service for managing persistent notifications, unread counts, and real-time socket delivery.
 */

import { io, isUserViewingChat, isUserViewingGroup } from "../../../infrastructure/socket/socket.js";
import * as notificationRepo from "../repositories/notification.repository.js";
import { TYPE_CATEGORY_MAP } from "../models/notification.model.js";
import { NotificationDeliveryLog } from "../models/notification-delivery-log.model.js";
import { enqueuePushForNotification } from "./push-outbox.service.js";
import User from "../../users/models/users.model.js";
import { assertValidObjectId } from "../../../shared/utils/object-id.util.js";
import { isBlocked } from "../../privacy/services/block.service.js";
import ApiError from "../../../shared/errors/api-error.js";
import { StatusCodes } from "http-status-codes";

/**
 * Checks if a notification type is allowed based on user preferences.
 */
const isTypePermitted = (type, preferences = {}) => {
  switch (type) {
    case "message_received":
    case "gift_received":
      return preferences.messagesPersonal !== false;
    case "message_reply":
      return preferences.messageReplies !== false;
    case "message_mention":
      return preferences.messageMentions !== false;
    case "message_reaction":
      return preferences.messageReactions !== false;
    case "media_received":
    case "location_shared":
      return preferences.mediaNotifications !== false;
    case "group_message_received":
      return preferences.messagesGroup !== false;
    case "group_reply":
      return preferences.messageReplies !== false;
    case "group_mention":
    case "group_mention_all":
    case "group_mention_everyone":
      return preferences.messageMentions !== false;
    case "group_reaction":
      return preferences.messageReactions !== false;
    case "group_invite_received":
    case "group_invite_accepted":
      return preferences.groupInvitations !== false;
    case "group_member_added":
    case "group_member_removed":
    case "group_member_left":
    case "group_role_changed":
    case "group_ownership_transferred":
    case "group_info_updated":
    case "group_message_pinned":
      return preferences.groupMembershipEvents !== false;
    case "story_reply":
      return (
        preferences.storiesReplies !== false &&
        preferences.messageReplies !== false
      );
    case "story_reaction":
      return (
        preferences.storiesReactions !== false &&
        preferences.messageReactions !== false
      );
    case "story_mention":
      return (
        preferences.storiesMentions !== false &&
        preferences.messageMentions !== false
      );
    case "story_favorite_posted":
      return preferences.storiesFavorites !== false;
    case "call_incoming_voice":
      return preferences.callsVoice !== false;
    case "call_incoming_video":
      return preferences.callsVideo !== false;
    case "call_missed_voice":
    case "call_missed_video":
      return preferences.callsMissed !== false;
    case "group_call_started":
    case "group_call_invited":
      return preferences.callsGroup !== false;
    case "contact_request_received":
    case "contact_request_cancelled":
      return preferences.contactRequests !== false;
    case "contact_request_accepted":
    case "contact_request_rejected":
    case "contact_removed":
      return preferences.contactAcceptance !== false;
    case "security_new_device":
      return preferences.securityNewDevice !== false;
    case "security_device_linked":
    case "security_device_unlinked":
    case "security_device_removed":
    case "security_device_link_requested":
      return preferences.securityDeviceLinking !== false;
    case "security_password_changed":
    case "security_suspicious_login":
      return preferences.securityCredentialChanges !== false;
    case "security_2fa_enabled":
    case "security_2fa_disabled":
    case "security_session_revoked":
      return preferences.securityCredentialChanges !== false;
    case "security_e2ee_alert":
      return preferences.securityE2EEAlerts !== false;
    case "group_announcement":
      return preferences.messagesGroup !== false;
    case "scheduled_message_sent":
    case "scheduled_message_failed":
      return preferences.messagesPersonal !== false;
    case "community_invite_received":
    case "community_member_joined":
    case "community_role_changed":
    case "community_announcement":
    case "community_mention":
      return preferences.groupInvitations !== false;
    case "system_announcement":
      return preferences.systemAnnouncements !== false;
    case "system_maintenance":
      return preferences.systemMaintenance !== false;
    case "system_alert":
    case "system_security_alert":
      return preferences.systemAlerts !== false;
    default:
      return true;
  }
};

/**
 * Checks whether user is currently in Do Not Disturb mode.
 */
const isUserInDND = (preferences = {}) => {
  if (!preferences.dndEnabled) return false;
  if (!preferences.dndUntil) return true;
  const dndExpiry = new Date(preferences.dndUntil).getTime();
  return Date.now() < dndExpiry;
};

/**
 * Checks whether user is currently within configured Quiet Hours.
 */
export const isUserInQuietHours = (preferences = {}) => {
  if (!preferences.quietHoursEnabled) return false;

  const tz = preferences.quietHoursTimezone || "UTC";
  const now = new Date();

  let hoursStr = "0";
  let minutesStr = "0";
  let dayName = "monday";
  try {
    const formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hour: "numeric",
      minute: "numeric",
      weekday: "long",
      hour12: false,
    });
    const parts = formatter.formatToParts(now);
    for (const part of parts) {
      if (part.type === "hour") hoursStr = part.value;
      if (part.type === "minute") minutesStr = part.value;
      if (part.type === "weekday") dayName = part.value.toLowerCase();
    }
  } catch (_e) {
    hoursStr = String(now.getUTCHours());
    minutesStr = String(now.getUTCMinutes());
    dayName = [
      "sunday",
      "monday",
      "tuesday",
      "wednesday",
      "thursday",
      "friday",
      "saturday",
    ][now.getUTCDay()];
  }

  const days = Array.isArray(preferences.quietHoursDays)
    ? preferences.quietHoursDays.map((d) => d.toLowerCase())
    : ["everyday"];

  if (!days.includes("everyday")) {
    const isWeekend = dayName === "saturday" || dayName === "sunday";
    const isWeekday = !isWeekend;
    if (days.includes("weekdays") && !isWeekday) return false;
    if (days.includes("weekends") && !isWeekend) return false;
    if (
      !days.includes("weekdays") &&
      !days.includes("weekends") &&
      !days.includes(dayName)
    ) {
      return false;
    }
  }

  const currentMinutes = parseInt(hoursStr, 10) * 60 + parseInt(minutesStr, 10);
  const [startH, startM] = (preferences.quietHoursStart || "22:00")
    .split(":")
    .map(Number);
  const [endH, endM] = (preferences.quietHoursEnd || "08:00")
    .split(":")
    .map(Number);

  const startMinutes = (startH || 0) * 60 + (startM || 0);
  const endMinutes = (endH || 0) * 60 + (endM || 0);

  if (startMinutes === endMinutes) {
    return true;
  }

  if (startMinutes < endMinutes) {
    return currentMinutes >= startMinutes && currentMinutes < endMinutes;
  } else {
    // Overnight window (e.g. 22:00 to 08:00)
    return currentMinutes >= startMinutes || currentMinutes < endMinutes;
  }
};

/**
 * Applies notification preview privacy (full, sender_only, hidden).
 */
export const applyPreviewPrivacy = (
  title,
  body,
  previewPrivacy = "full",
  category = "system",
  type = "",
  senderName = "Someone",
) => {
  if (
    category === "security" ||
    type === "system_alert" ||
    type === "system_security_alert"
  ) {
    return { title, body };
  }

  if (previewPrivacy === "hidden") {
    return {
      title: "Chatty",
      body: "You have a new notification",
    };
  }

  if (previewPrivacy === "sender_only") {
    let safeBody = "New notification";
    if (category === "message") safeBody = "New message";
    else if (category === "group") safeBody = "New group activity";
    else if (category === "call") safeBody = "Incoming call";
    else if (category === "contact") safeBody = "Contact update";
    else if (category === "story") safeBody = "Story update";

    return {
      title: senderName || "Someone",
      body: safeBody,
    };
  }

  return { title, body };
};

/**
 * Dispatches a notification across DB & Socket.IO and returns granular delivery outcome.
 */
export const dispatchNotificationWithOutcome = async ({
  recipientId,
  senderId = null,
  category,
  type,
  title,
  body = "",
  data = {},
  dedupKey = null,
  priority = "normal",
  expiresAt = null,
  broadcastId = null,
  allowSelf = false,
  bypassQuietHoursOnCritical = true,
  isActiveViewer = null,
}) => {
  if (!recipientId || !type || !title) {
    return {
      ok: false,
      status: "failed",
      suppressionReason: null,
      error: "Missing recipientId, type, or title.",
      socketDelivered: false,
      payload: null,
    };
  }

  // Avoid notifying oneself unless explicitly requested (e.g. direct admin broadcast targeting)
  if (!allowSelf && senderId && String(recipientId) === String(senderId)) {
    return {
      ok: false,
      status: "suppressed",
      suppressionReason: "self_sender",
      error: null,
      socketDelivered: false,
      payload: null,
    };
  }

  try {
    const resolvedCategory =
      category || TYPE_CATEGORY_MAP[type] || "system";

    // 1. Check user preferences, DND, blocked status, locked chats & active status
    const user = await User.findById(recipientId)
      .select("status notificationPreferences notificationSettings mutedChats blockedUsers lockedChats")
      .lean();

    if (!user) {
      return {
        ok: false,
        status: "failed",
        suppressionReason: null,
        error: "Recipient account not found.",
        permanentFailure: true,
        socketDelivered: false,
        payload: null,
      };
    }

    const prefs = user.notificationPreferences || {};
    const isCritical =
      (priority === "critical" && bypassQuietHoursOnCritical) ||
      resolvedCategory === "security" ||
      type === "system_alert" ||
      type === "system_security_alert";

    // Suppress notifications from mutually blocked users (except critical security alerts)
    if (!isCritical && senderId) {
      const blockedByRecipient = (user.blockedUsers || [])
        .map(String)
        .includes(String(senderId));
      const blockedEither =
        blockedByRecipient || (await isBlocked(recipientId, senderId));
      if (blockedEither) {
        return {
          ok: false,
          status: "suppressed",
          suppressionReason: "blocked",
          error: null,
          socketDelivered: false,
          payload: null,
        };
      }
    }

    const lockedSet = new Set((user.lockedChats || []).map(String));
    const targetChatIds = [
      data?.groupId,
      data?.conversationId,
      data?.peerId,
      resolvedCategory === "message" ? senderId : null,
    ]
      .filter(Boolean)
      .map(String);
    const isTargetLocked =
      !isCritical && targetChatIds.some((cid) => lockedSet.has(cid));

    let effectiveTitle = title;
    let effectiveBody = body;
    let effectiveData = data;
    if (isTargetLocked) {
      effectiveTitle = "Chatty";
      effectiveBody = "You have a new message";
      const { senderName: _sn, groupName: _gn, ...restData } = data || {};
      effectiveData = { ...restData, isLocked: true };
    }

    // Non-critical notifications respect DND, quiet hours, and master switch
    if (!isCritical) {
      if (
        prefs.masterEnabled === false ||
        user.notificationSettings?.masterEnabled === false
      ) {
        return {
          ok: false,
          status: "suppressed",
          suppressionReason: "master_disabled",
          error: null,
          socketDelivered: false,
          payload: null,
        };
      }

      if (isUserInDND(prefs)) {
        return {
          ok: false,
          status: "suppressed",
          suppressionReason: "dnd",
          error: null,
          socketDelivered: false,
          payload: null,
        };
      }

      if (isUserInQuietHours(prefs)) {
        return {
          ok: false,
          status: "suppressed",
          suppressionReason: "quiet_hours",
          error: null,
          socketDelivered: false,
          payload: null,
        };
      }

      if (!isTypePermitted(type, prefs)) {
        return {
          ok: false,
          status: "suppressed",
          suppressionReason: "category_disabled",
          error: null,
          socketDelivered: false,
          payload: null,
        };
      }

      const mutedChats = [
        ...(user.mutedChats || []).map(String),
        ...(prefs.mutedConversations || []).map(String),
      ];
      if (
        senderId &&
        mutedChats.includes(String(senderId)) &&
        type !== "message_mention"
      ) {
        return {
          ok: false,
          status: "suppressed",
          suppressionReason: "muted_conversation",
          error: null,
          socketDelivered: false,
          payload: null,
        };
      }

      const mutedGroups = (prefs.mutedGroups || []).map(String);
      if (
        data.groupId &&
        mutedGroups.includes(String(data.groupId)) &&
        type !== "group_mention" &&
        type !== "group_mention_all" &&
        type !== "group_mention_everyone"
      ) {
        return {
          ok: false,
          status: "suppressed",
          suppressionReason: "muted_group",
          error: null,
          socketDelivered: false,
          payload: null,
        };
      }
    }

    // 2. Check deduplication
    const isDuplicate = await notificationRepo.findRecentDuplicate(
      recipientId,
      type,
      senderId,
      3000,
      dedupKey,
    );
    if (isDuplicate) {
      return {
        ok: true,
        status: "duplicate",
        suppressionReason: "deduplicated",
        error: null,
        socketDelivered: false,
        payload: isDuplicate,
      };
    }

    const roomSize =
      io?.sockets?.adapter?.rooms?.get(String(recipientId))?.size || 0;
    const socketDelivered = roomSize > 0;

    // 3. Persist notification
    const doc = await notificationRepo.create({
      recipientId,
      senderId: senderId || undefined,
      category: resolvedCategory,
      type,
      title: effectiveTitle,
      body: effectiveBody,
      data: effectiveData,
      priority,
      broadcastId: broadcastId || undefined,
      deliveryStatus: socketDelivered ? "delivered" : "sent",
      deliveredAt: socketDelivered ? new Date() : null,
      dedupKey: dedupKey || undefined,
      expiresAt: expiresAt || undefined,
    });

    const [unreadCount, categoryCounts] = await Promise.all([
      notificationRepo.countUnread(recipientId),
      notificationRepo.countUnreadByCategory(recipientId),
    ]);

    const populated = await doc.populate(
      "senderId",
      "fullName username avatar profilePic",
    );

    const userSettings = user?.notificationSettings || {};
    const privacyPref = isTargetLocked
      ? "hidden"
      : userSettings.previewPrivacy ||
        (userSettings.showPreview === false ? "hidden" : "full");
    const { title: finalTitle, body: finalBody } = isTargetLocked
      ? { title: effectiveTitle, body: effectiveBody }
      : applyPreviewPrivacy(
          populated.title,
          populated.body,
          privacyPref,
          populated.category,
          populated.type,
          populated.senderId?.fullName || "Someone",
        );

    const payload = {
      id: String(populated._id),
      _id: populated._id,
      category: populated.category,
      type: populated.type,
      priority: populated.priority || priority,
      title: finalTitle,
      body: finalBody,
      data: populated.data,
      isRead: populated.isRead,
      deliveryStatus: populated.deliveryStatus,
      createdAt: populated.createdAt,
      sender: isTargetLocked
        ? null
        : populated.senderId
          ? {
              id: String(populated.senderId._id),
              _id: populated.senderId._id,
              fullName: populated.senderId.fullName,
              username: populated.senderId.username,
              avatar:
                populated.senderId.avatar?.url ||
                (typeof populated.senderId.avatar === "string"
                  ? populated.senderId.avatar
                  : populated.senderId.profilePic || ""),
            }
          : null,
    };

    // 4. Emit real-time events to user room
    io.to(String(recipientId)).emit("notification:new", payload);
    io.to(String(recipientId)).emit("notification:count:updated", {
      count: unreadCount,
      categoryCounts,
    });

    // 5. Enqueue persistent multi-device Web Push / FCM Outbox delivery
    let viewingNow = Boolean(isActiveViewer);
    if (isActiveViewer === null) {
      if (resolvedCategory === "message" && senderId && typeof isUserViewingChat === "function") {
        viewingNow = await isUserViewingChat(recipientId, senderId).catch(() => false);
      } else if (resolvedCategory === "group" && data?.groupId && typeof isUserViewingGroup === "function") {
        viewingNow = await isUserViewingGroup(recipientId, data.groupId).catch(() => false);
      }
    }

    const pushQueueOutcome = await enqueuePushForNotification({
      recipientId,
      senderId,
      notification: populated,
      payload,
      user,
      isActiveViewer: viewingNow,
      broadcastId,
    }).catch((e) => {
      console.warn("[notification.service] enqueuePush error:", e?.message || e);
      return { queued: 0 };
    });

    return {
      ok: true,
      status: socketDelivered ? "delivered" : "sent",
      suppressionReason: null,
      error: null,
      socketDelivered,
      pushQueued: pushQueueOutcome?.queued || 0,
      notificationId: String(populated._id),
      payload,
    };
  } catch (err) {
    if (err?.code === 11000 && dedupKey) {
      const duplicate = await notificationRepo.findRecentDuplicate(
        recipientId,
        type,
        senderId,
        3000,
        dedupKey,
      ).catch(() => null);
      if (duplicate) {
        return {
          ok: true,
          status: "duplicate",
          suppressionReason: "deduplicated",
          error: null,
          socketDelivered: false,
          payload: duplicate,
        };
      }
    }
    console.error("[notification.service] dispatchNotification error:", err?.message || err);
    return {
      ok: false,
      status: "failed",
      suppressionReason: null,
      error: err?.message || "Notification dispatch failed.",
      permanentFailure: err?.name === "ValidationError" || err?.name === "CastError",
      socketDelivered: false,
      payload: null,
    };
  }
};

/**
 * Backward-compatible dispatcher preserving existing signature & return contract.
 */
export const dispatchNotification = async (params) => {
  const result = await dispatchNotificationWithOutcome(params);
  return result.payload || null;
};

/**
 * Backward-compatible wrapper for sendNotification.
 */
export const sendNotification = async ({
  userId,
  senderId = null,
  type,
  title,
  body = "",
  data = {},
  category = null,
  dedupKey = null,
  priority = "normal",
}) => {
  return dispatchNotification({
    recipientId: userId,
    senderId,
    category,
    type,
    title,
    body,
    data,
    dedupKey,
    priority,
  });
};

export const getNotifications = async (userId, query = {}) => {
  assertValidObjectId(userId, "Invalid user ID.");

  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limit = Math.min(50, Math.max(1, parseInt(query.limit, 10) || 20));
  const skip = (page - 1) * limit;

  let isReadFilter = undefined;
  if (query.unreadOnly === "true" || query.isRead === "false") {
    isReadFilter = false;
  } else if (query.isRead === "true") {
    isReadFilter = true;
  }

  const category = query.category || "all";
  const search = query.search || query.q || "";

  const [{ items, total }, unreadCount, categoryCounts] = await Promise.all([
    notificationRepo.findByRecipient(userId, {
      skip,
      limit,
      isRead: isReadFilter,
      category,
      search,
    }),
    notificationRepo.countUnread(userId),
    notificationRepo.countUnreadByCategory(userId),
  ]);

  const formattedItems = items.map((n) => ({
    id: String(n._id),
    _id: n._id,
    category: n.category,
    type: n.type,
    priority: n.priority || "normal",
    deliveryStatus: n.deliveryStatus || "sent",
    deliveredAt: n.deliveredAt || null,
    expiresAt: n.expiresAt || null,
    title: n.title,
    body: n.body,
    data: n.data,
    isRead: n.isRead,
    createdAt: n.createdAt,
    sender: n.senderId
      ? {
          id: String(n.senderId._id),
          _id: n.senderId._id,
          fullName: n.senderId.fullName,
          username: n.senderId.username,
          avatar:
            n.senderId.avatar?.url ||
            (typeof n.senderId.avatar === "string"
              ? n.senderId.avatar
              : n.senderId.profilePic || ""),
        }
      : null,
  }));

  return {
    items: formattedItems,
    total,
    page,
    limit,
    totalPages: Math.ceil(total / limit),
    unreadCount,
    categoryCounts,
  };
};

export const getUnreadCount = async (userId) => {
  assertValidObjectId(userId, "Invalid user ID.");
  const [count, categoryCounts] = await Promise.all([
    notificationRepo.countUnread(userId),
    notificationRepo.countUnreadByCategory(userId),
  ]);
  return { count, categoryCounts };
};

export const markAsRead = async (userId, notificationId) => {
  assertValidObjectId(userId, "Invalid user ID.");
  assertValidObjectId(notificationId, "Invalid notification ID.");

  const updated = await notificationRepo.markRead(userId, notificationId);
  if (!updated) {
    throw new ApiError(StatusCodes.NOT_FOUND, "Notification not found.");
  }

  await NotificationDeliveryLog.updateMany(
    { notificationId: updated._id, status: { $in: ["sent", "delivered"] } },
    { $set: { status: "read", openedAt: new Date() } },
  ).catch(() => {});

  const [unreadCount, categoryCounts] = await Promise.all([
    notificationRepo.countUnread(userId),
    notificationRepo.countUnreadByCategory(userId),
  ]);

  io.to(String(userId)).emit("notification:read", {
    id: String(notificationId),
    category: updated.category,
  });
  io.to(String(userId)).emit("notification:count:updated", {
    count: unreadCount,
    categoryCounts,
  });

  return { id: String(notificationId), isRead: true, unreadCount, categoryCounts };
};

export const markAsUnread = async (userId, notificationId) => {
  assertValidObjectId(userId, "Invalid user ID.");
  assertValidObjectId(notificationId, "Invalid notification ID.");

  const updated = await notificationRepo.markUnread(userId, notificationId);
  if (!updated) {
    throw new ApiError(StatusCodes.NOT_FOUND, "Notification not found.");
  }

  const [unreadCount, categoryCounts] = await Promise.all([
    notificationRepo.countUnread(userId),
    notificationRepo.countUnreadByCategory(userId),
  ]);

  io.to(String(userId)).emit("notification:unread", {
    id: String(notificationId),
    category: updated.category,
  });
  io.to(String(userId)).emit("notification:count:updated", {
    count: unreadCount,
    categoryCounts,
  });

  return { id: String(notificationId), isRead: false, unreadCount, categoryCounts };
};

export const markAllAsRead = async (userId, category = null) => {
  assertValidObjectId(userId, "Invalid user ID.");
  await notificationRepo.markAllRead(userId, category);

  const [unreadCount, categoryCounts] = await Promise.all([
    notificationRepo.countUnread(userId),
    notificationRepo.countUnreadByCategory(userId),
  ]);

  io.to(String(userId)).emit("notification:count:updated", {
    count: unreadCount,
    categoryCounts,
  });

  return { success: true, unreadCount, categoryCounts };
};

export const deleteNotification = async (userId, notificationId) => {
  assertValidObjectId(userId, "Invalid user ID.");
  assertValidObjectId(notificationId, "Invalid notification ID.");

  const deleted = await notificationRepo.deleteById(userId, notificationId);
  if (!deleted) {
    throw new ApiError(StatusCodes.NOT_FOUND, "Notification not found.");
  }

  const [unreadCount, categoryCounts] = await Promise.all([
    notificationRepo.countUnread(userId),
    notificationRepo.countUnreadByCategory(userId),
  ]);

  io.to(String(userId)).emit("notification:deleted", { id: String(notificationId) });
  io.to(String(userId)).emit("notification:count:updated", {
    count: unreadCount,
    categoryCounts,
  });

  return { id: String(notificationId), deleted: true, unreadCount, categoryCounts };
};

export const clearAllNotifications = async (userId, category = null) => {
  assertValidObjectId(userId, "Invalid user ID.");
  await notificationRepo.deleteAll(userId, category);

  const [unreadCount, categoryCounts] = await Promise.all([
    notificationRepo.countUnread(userId),
    notificationRepo.countUnreadByCategory(userId),
  ]);

  io.to(String(userId)).emit("notification:cleared", { category: category || "all" });
  io.to(String(userId)).emit("notification:count:updated", {
    count: unreadCount,
    categoryCounts,
  });

  return { success: true, unreadCount, categoryCounts };
};

export const clearReadNotifications = async (userId, category = null) => {
  assertValidObjectId(userId, "Invalid user ID.");
  await notificationRepo.clearRead(userId, category);

  const [unreadCount, categoryCounts] = await Promise.all([
    notificationRepo.countUnread(userId),
    notificationRepo.countUnreadByCategory(userId),
  ]);

  io.to(String(userId)).emit("notification:cleared", {
    category: category || "all",
  });
  io.to(String(userId)).emit("notification:count:updated", {
    count: unreadCount,
    categoryCounts,
  });

  return { success: true, unreadCount, categoryCounts };
};

export const markOpened = async (userId, notificationId) => {
  assertValidObjectId(userId, "Invalid user ID.");
  assertValidObjectId(notificationId, "Invalid notification ID.");
  const res = await markAsRead(userId, notificationId);
  await NotificationDeliveryLog.updateMany(
    { notificationId: notificationId, recipientId: userId },
    { $set: { openedAt: new Date(), status: "read" } },
  ).catch(() => {});
  return { ...res, opened: true };
};

export const bulkMarkRead = async (userId, ids = []) => {
  assertValidObjectId(userId, "Invalid user ID.");
  const validIds = Array.isArray(ids) ? ids.filter(Boolean).slice(0, 100) : [];
  for (const id of validIds) {
    assertValidObjectId(id, "Invalid notification ID.");
  }
  if (validIds.length > 0) {
    await notificationRepo.bulkMarkRead(userId, validIds);
  }
  const [unreadCount, categoryCounts] = await Promise.all([
    notificationRepo.countUnread(userId),
    notificationRepo.countUnreadByCategory(userId),
  ]);
  for (const id of validIds) {
    io.to(String(userId)).emit("notification:read", { id: String(id) });
  }
  io.to(String(userId)).emit("notification:count:updated", {
    count: unreadCount,
    categoryCounts,
  });
  return { success: true, count: validIds.length, unreadCount, categoryCounts };
};

export const bulkDeleteNotifications = async (userId, ids = []) => {
  assertValidObjectId(userId, "Invalid user ID.");
  const validIds = Array.isArray(ids) ? ids.filter(Boolean).slice(0, 100) : [];
  for (const id of validIds) {
    assertValidObjectId(id, "Invalid notification ID.");
  }
  if (validIds.length > 0) {
    await notificationRepo.bulkDelete(userId, validIds);
  }
  const [unreadCount, categoryCounts] = await Promise.all([
    notificationRepo.countUnread(userId),
    notificationRepo.countUnreadByCategory(userId),
  ]);
  for (const id of validIds) {
    io.to(String(userId)).emit("notification:deleted", { id: String(id) });
  }
  io.to(String(userId)).emit("notification:count:updated", {
    count: unreadCount,
    categoryCounts,
  });
  return { success: true, deletedCount: validIds.length, unreadCount, categoryCounts };
};

export default {
  dispatchNotification,
  dispatchNotificationWithOutcome,
  sendNotification,
  getNotifications,
  getUnreadCount,
  markAsRead,
  markAsUnread,
  markOpened,
  markAllAsRead,
  bulkMarkRead,
  deleteNotification,
  bulkDeleteNotifications,
  clearAllNotifications,
  clearReadNotifications,
};
