import { createHash } from "node:crypto";
import mongoose from "mongoose";
import User from "../../users/models/users.model.js";
import DeviceKey from "../../e2ee/models/device-key.model.js";
import Notification from "../models/notification.model.js";
import { PushEndpoint, PUSH_PLATFORMS, PUSH_PROVIDERS } from "../models/push-endpoint.model.js";
import { NotificationOutbox, OUTBOX_STATUSES } from "../models/notification-outbox.model.js";
import { NotificationDeliveryLog } from "../models/notification-delivery-log.model.js";
import { deliverFcmNotification, isFcmConfigured } from "./fcm.service.js";
import { deliverExpoPushNotification, isExpoPushToken } from "./expo-push.service.js";
import { deliverWebPushEndpoint, getVapidPublicKey } from "./web-push.service.js";

const WORKER_ID = `worker_${process.pid}`;
const OUTBOX_POLL_MS = 10_000;
const STRANDED_LOCK_MS = 2 * 60 * 1000;
const RETRY_BACKOFF_MS = [15_000, 60_000, 300_000, 900_000];

let pollTimer = null;
let batchInFlight = null;
let lastSweepAt = null;
let totalProcessedThisBoot = 0;

const sha256 = (value) => createHash("sha256").update(String(value)).digest("hex");

export const computeCollapseKey = ({ type, category, senderId, data = {} }) => {
  if (data?.callId) return `call_${String(data.callId)}`;
  if (data?.groupId) return `group_${String(data.groupId)}`;
  if (category === "message" && senderId) return `dm_${String(senderId)}`;
  if (category === "contact" && senderId) return `contact_${String(senderId)}`;
  if (data?.storyId) return `story_${String(data.storyId)}`;
  if (category === "security") return `sec_${String(type)}`;
  return `notif_${String(type || category || "general")}`;
};

export const resolveAndroidChannelId = ({ category, type, priority }) => {
  if (priority === "urgent" || category === "call" || String(type || "").startsWith("call_")) {
    return "chatty_calls_urgent_v2";
  }
  if (category === "security" || priority === "critical" || String(type || "").startsWith("security_")) {
    return "chatty_security_high";
  }
  if (category === "group") return "chatty_groups_normal";
  if (category === "contact" || category === "story") return "chatty_social";
  if (category === "message") return "chatty_messages_normal";
  return "chatty_system";
};

export const resolvePreferenceChannelId = (baseId, soundEnabled, vibrationEnabled) => {
  const normalized = baseId === "chatty_calls_urgent" ? "chatty_calls_urgent_v2" : baseId;
  const suffix = soundEnabled
    ? vibrationEnabled ? "" : "_no_vibration"
    : vibrationEnabled ? "_silent" : "_silent_no_vibration";
  return `${normalized}${suffix}`;
};

export const registerPushEndpoint = async (userId, input = {}) => {
  if (!userId) throw new Error("User ID is required.");

  const rawToken = String(input.token || "").trim();
  const provider =
    input.provider === PUSH_PROVIDERS.EXPO || (rawToken && isExpoPushToken(rawToken))
      ? PUSH_PROVIDERS.EXPO
      : input.provider === PUSH_PROVIDERS.FCM || rawToken
        ? PUSH_PROVIDERS.FCM
        : PUSH_PROVIDERS.WEB_PUSH;

  const deviceId = input.deviceId ? String(input.deviceId).trim().slice(0, 128) : null;
  if (deviceId) {
    const devKey = await DeviceKey.findOne({ userId, deviceId }).select("isRevoked").lean();
    if (devKey?.isRevoked) {
      const err = new Error("This device has been revoked and cannot register push notifications.");
      err.statusCode = 403;
      err.code = "DEVICE_REVOKED";
      throw err;
    }
  }

  let endpointHash;
  let token = null;
  let subscription = null;
  let platform = input.platform;

  if (provider === PUSH_PROVIDERS.EXPO) {
    token = rawToken;
    if (!token || !isExpoPushToken(token)) {
      const err = new Error("Valid Expo push token is required.");
      err.statusCode = 400;
      throw err;
    }
    endpointHash = sha256(`expo:${token}`);
    if (!Object.values(PUSH_PLATFORMS).includes(platform)) {
      platform = PUSH_PLATFORMS.ANDROID;
    }
  } else if (provider === PUSH_PROVIDERS.FCM) {
    token = rawToken;
    if (!token) {
      const err = new Error("FCM registration token is required.");
      err.statusCode = 400;
      throw err;
    }
    endpointHash = sha256(`fcm:${token}`);
    if (!Object.values(PUSH_PLATFORMS).includes(platform)) {
      platform = PUSH_PLATFORMS.ANDROID;
    }
  } else {
    const sub = input.subscription || input;
    if (!sub?.endpoint || !sub?.keys?.p256dh || !sub?.keys?.auth) {
      const err = new Error("Valid Web Push subscription endpoint and keys are required.");
      err.statusCode = 400;
      throw err;
    }
    subscription = {
      endpoint: String(sub.endpoint).trim(),
      keys: {
        p256dh: String(sub.keys.p256dh).trim(),
        auth: String(sub.keys.auth).trim(),
      },
    };
    endpointHash = sha256(`web_push:${subscription.endpoint}`);
    if (!Object.values(PUSH_PLATFORMS).includes(platform)) {
      platform = PUSH_PLATFORMS.WEB;
    }
  }

  // Token rotation: if same user+deviceId+provider registers a new token, deactivate older stale tokens
  if (deviceId) {
    await PushEndpoint.updateMany(
      {
        userId,
        deviceId,
        provider,
        endpointHash: { $ne: endpointHash },
        isActive: true,
      },
      {
        $set: {
          isActive: false,
          isRevoked: true,
          revokedAt: new Date(),
          revokedReason: "token_rotated",
        },
      },
    );
  }

  const endpointDoc = await PushEndpoint.findOneAndUpdate(
    { userId, endpointHash },
    {
      $set: {
        deviceId,
        provider,
        platform,
        token,
        subscription: provider === PUSH_PROVIDERS.WEB_PUSH ? subscription : undefined,
        deviceName: String(input.deviceName || "").trim().slice(0, 120),
        userAgent: String(input.userAgent || "").trim().slice(0, 512),
        appVersion: String(input.appVersion || "").trim().slice(0, 40),
        isActive: true,
        isRevoked: false,
        revokedAt: null,
        revokedReason: null,
        failureCount: 0,
        lastFailureReason: null,
        lastSeenAt: new Date(),
      },
    },
    { upsert: true, new: true },
  ).lean();

  // Keep User.notificationPreferences.pushSubscriptions in sync for existing Web Push features
  if (provider === PUSH_PROVIDERS.WEB_PUSH && subscription) {
    await User.findByIdAndUpdate(userId, {
      $pull: {
        "notificationPreferences.pushSubscriptions": { endpoint: subscription.endpoint },
      },
    });
    await User.findByIdAndUpdate(userId, {
      $push: {
        "notificationPreferences.pushSubscriptions": {
          endpoint: subscription.endpoint,
          keys: subscription.keys,
          userAgent: String(input.userAgent || "").slice(0, 256),
          createdAt: new Date(),
        },
      },
    });
  }

  return endpointDoc;
};

export const unregisterPushEndpoint = async (
  userId,
  { deviceId = null, endpoint = null, token = null, reason = "user_unregistered" } = {},
) => {
  const filters = [];
  if (deviceId) filters.push({ deviceId: String(deviceId).trim() });
  if (endpoint) filters.push({ endpointHash: sha256(`web_push:${String(endpoint).trim()}`) });
  if (token) {
    const cleanTok = String(token).trim();
    filters.push({ endpointHash: sha256(`fcm:${cleanTok}`) });
    filters.push({ endpointHash: sha256(`expo:${cleanTok}`) });
  }

  if (filters.length === 0) {
    const err = new Error("deviceId, endpoint, or token is required.");
    err.statusCode = 400;
    throw err;
  }

  const matching = await PushEndpoint.find({ userId, $or: filters }).lean();
  const matchingIds = matching.map((m) => m._id);

  await PushEndpoint.updateMany(
    { userId, _id: { $in: matchingIds } },
    {
      $set: {
        isActive: false,
        isRevoked: reason === "device_revoked",
        revokedAt: new Date(),
        revokedReason: reason,
      },
    },
  );

  if (matchingIds.length > 0) {
    await NotificationOutbox.updateMany(
      {
        endpointId: { $in: matchingIds },
        status: { $in: [OUTBOX_STATUSES.PENDING, OUTBOX_STATUSES.FAILED] },
      },
      { $set: { status: OUTBOX_STATUSES.CANCELLED, lastError: reason } },
    );
  }

  const webEndpoints = matching
    .map((m) => m.subscription?.endpoint)
    .filter(Boolean);
  if (endpoint) webEndpoints.push(String(endpoint).trim());
  if (webEndpoints.length > 0) {
    await User.findByIdAndUpdate(userId, {
      $pull: {
        "notificationPreferences.pushSubscriptions": {
          endpoint: { $in: Array.from(new Set(webEndpoints)) },
        },
      },
    });
  }

  return { removed: matching.length };
};

export const revokePushEndpointsByDevice = async (
  userId,
  deviceId,
  reason = "device_revoked",
) => {
  if (!userId || !deviceId) return { removed: 0 };
  return unregisterPushEndpoint(userId, { deviceId, reason });
};

export const listUserPushEndpoints = async (userId) => {
  return PushEndpoint.find({ userId, isActive: true, isRevoked: false })
    .select("deviceId provider platform deviceName userAgent appVersion isActive lastSeenAt lastSuccessAt failureCount createdAt")
    .sort({ lastSeenAt: -1 })
    .lean();
};

const formatPushSafeText = async ({
  notification,
  payload,
  recipientId,
  senderId,
  userSettings = {},
}) => {
  const category = notification.category;
  const type = notification.type;
  const data = notification.data || {};
  const previewPref =
    userSettings.previewPrivacy ||
    (userSettings.showPreview === false ? "hidden" : "full");

  let title = payload?.title || notification.title || "Chatty";
  let body = payload?.body || notification.body || "";

  // Strict E2EE guarantee: never expose encrypted plaintext or sensitive text in push payloads
  const isE2EEPayload = Boolean(data.isE2EE || data.e2ee || data.encrypted);
  if (isE2EEPayload && category === "message") {
    title = "New message";
    body = "You received a new encrypted message.";
  }

  // Group multiple unread messages from same sender/group without spamming separate push alerts
  let groupedCount = 1;
  if (type === "message_received" && senderId) {
    groupedCount = await Notification.countDocuments({
      recipientId,
      senderId,
      category: "message",
      isRead: false,
    }).catch(() => 1);
    if (groupedCount > 1) {
      if (isE2EEPayload || previewPref !== "full") {
        title = "Chatty";
        body = `You have ${groupedCount} new messages`;
      } else {
        const senderName = payload?.sender?.fullName || title || "Someone";
        title = `${senderName} (${groupedCount} new messages)`;
      }
    }
  } else if (type === "group_message_received" && data.groupId) {
    groupedCount = await Notification.countDocuments({
      recipientId,
      category: "group",
      isRead: false,
      "data.groupId": String(data.groupId),
    }).catch(() => 1);
    if (groupedCount > 1 && previewPref !== "hidden") {
      body = `${groupedCount} new messages in ${data.groupName || "group"}`;
    }
  }

  if (previewPref === "hidden" && category !== "security") {
    title = "Chatty";
    body = groupedCount > 1
      ? `You have ${groupedCount} new notifications`
      : "You have a new notification";
  }

  return { title, body, groupedCount };
};

export const enqueuePushForNotification = async ({
  recipientId,
  senderId = null,
  notification,
  payload,
  user = null,
  isActiveViewer = false,
  broadcastId = null,
}) => {
  if (mongoose.connection.readyState !== 1) return { queued: 0 };

  const prefs = user?.notificationPreferences || {};
  const settings = user?.notificationSettings || {};
  const isUrgentOrCritical =
    notification.priority === "urgent" ||
    notification.priority === "critical" ||
    notification.category === "security" ||
    notification.type === "call_incoming_voice" ||
    notification.type === "call_incoming_video";

  // Active-conversation smart suppression for ordinary chat notifications
  if (isActiveViewer && !isUrgentOrCritical) {
    return { queued: 0, skippedReason: "active_conversation" };
  }

  // Respect user push preference strictly (except mandatory critical security alerts)
  const isMandatorySecurity =
    notification.category === "security" &&
    (notification.priority === "critical" ||
      notification.type === "security_device_link_requested" ||
      notification.type === "security_device_removed" ||
      notification.type === "security_password_changed" ||
      notification.type === "security_suspicious_login");
  if (prefs.pushNotifications === false && !isMandatorySecurity) {
    return { queued: 0, skippedReason: "push_disabled" };
  }

  let endpoints = await PushEndpoint.find({
    userId: recipientId,
    isActive: true,
    isRevoked: false,
  }).lean();

  const excludeDeviceId = notification.data?.excludeDeviceId
    ? String(notification.data.excludeDeviceId)
    : null;
  const targetDeviceIds = Array.isArray(notification.data?.targetDeviceIds)
    ? new Set(notification.data.targetDeviceIds.map(String))
    : null;
  const targetPlatforms = Array.isArray(notification.data?.targetPlatforms)
    ? new Set(notification.data.targetPlatforms.map(String))
    : null;

  if (excludeDeviceId || targetDeviceIds || targetPlatforms) {
    endpoints = endpoints.filter((ep) => {
      if (excludeDeviceId && ep.deviceId && String(ep.deviceId) === excludeDeviceId) {
        return false;
      }
      if (targetDeviceIds && (!ep.deviceId || !targetDeviceIds.has(String(ep.deviceId)))) {
        return false;
      }
      if (targetPlatforms && !targetPlatforms.has(String(ep.platform))) {
        return false;
      }
      return true;
    });
  }

  // Also ensure any legacy pushSubscriptions that are not yet in PushEndpoint get auto-migrated once
  if (endpoints.length === 0 && Array.isArray(prefs.pushSubscriptions) && prefs.pushSubscriptions.length > 0) {
    for (const sub of prefs.pushSubscriptions) {
      if (sub?.endpoint && sub?.keys?.p256dh && sub?.keys?.auth) {
        const ep = await registerPushEndpoint(recipientId, {
          provider: PUSH_PROVIDERS.WEB_PUSH,
          platform: PUSH_PLATFORMS.WEB,
          subscription: sub,
          userAgent: sub.userAgent || "",
        }).catch(() => null);
        if (ep) endpoints.push(ep);
      }
    }
  }

  if (endpoints.length === 0) return { queued: 0, skippedReason: "no_endpoints" };

  const { title, body, groupedCount } = await formatPushSafeText({
    notification,
    payload,
    recipientId,
    senderId,
    userSettings: settings,
  });

  const collapseKey = computeCollapseKey({
    type: notification.type,
    category: notification.category,
    senderId,
    data: notification.data,
  });
  const androidChannelId = resolveAndroidChannelId({
    category: notification.category,
    type: notification.type,
    priority: notification.priority,
  });
  const ttlSeconds =
    notification.type === "call_incoming_voice" ||
    notification.type === "call_incoming_video"
      ? 45
      : 86400;

  let queued = 0;
  for (const ep of endpoints) {
    const idempotencyKey = `${String(notification._id)}:${String(ep._id)}`;
    let deliveryLog = null;
    try {
      const duplicateJob = await NotificationOutbox.exists({ idempotencyKey });
      if (duplicateJob) continue;

      deliveryLog = await NotificationDeliveryLog.create({
        broadcastId: broadcastId || undefined,
        notificationId: notification._id,
        recipientId,
        type: notification.type,
        priority: notification.priority || "normal",
        channel: ep.provider,
        endpointId: ep._id,
        platform: ep.platform,
        status: "queued",
        attemptCount: 0,
        maxAttempts: 4,
      });

      await NotificationOutbox.create({
        notificationId: notification._id,
        recipientId,
        senderId: senderId || undefined,
        endpointId: ep._id,
        deliveryLogId: deliveryLog._id,
        provider: ep.provider,
        platform: ep.platform,
        category: notification.category,
        type: notification.type,
        priority: notification.priority || "normal",
        title,
        body,
        data: {
          ...(notification.data || {}),
          notificationId: String(notification._id),
          category: notification.category,
          type: notification.type,
          groupedCount,
          collapseKey,
        },
        collapseKey,
        androidChannelId,
        ttlSeconds,
        status: OUTBOX_STATUSES.PENDING,
        attemptCount: 0,
        maxAttempts: 4,
        nextAttemptAt: new Date(),
        idempotencyKey,
      });
      queued += 1;
    } catch (err) {
      if (err?.code === 11000 && deliveryLog?._id) {
        await NotificationDeliveryLog.deleteOne({ _id: deliveryLog._id }).catch(() => {});
      } else if (err?.code !== 11000) {
        console.warn("[push-outbox] enqueue error:", err?.message || err);
      }
    }
  }

  if (queued > 0 && process.env.DISABLE_AUTO_OUTBOX_FLUSH !== "true") {
    queueMicrotask(() => {
      void processPendingOutboxBatch({ limit: queued + 5 }).catch(() => {});
    });
  }

  return { queued, collapseKey };
};

export const enqueueEphemeralPushUpdate = async ({
  recipientId,
  type,
  title = "Chatty",
  body = "",
  data = {},
  collapseKey,
  priority = "high",
  ttlSeconds = 30,
}) => {
  if (mongoose.connection.readyState !== 1) return { queued: 0 };
  const endpoints = await PushEndpoint.find({
    userId: recipientId,
    isActive: true,
    isRevoked: false,
  }).lean();
  if (endpoints.length === 0) return { queued: 0 };

  let queued = 0;
  for (const ep of endpoints) {
    try {
      await NotificationOutbox.create({
        notificationId: null,
        recipientId,
        endpointId: ep._id,
        provider: ep.provider,
        platform: ep.platform,
        category: "call",
        type,
        priority,
        title,
        body,
        data: { ...data, type, category: "call", collapseKey },
        collapseKey,
        androidChannelId: "chatty_calls_urgent_v2",
        ttlSeconds,
        status: OUTBOX_STATUSES.PENDING,
        attemptCount: 0,
        maxAttempts: 2,
        nextAttemptAt: new Date(),
      });
      queued += 1;
    } catch {}
  }

  if (queued > 0 && process.env.DISABLE_AUTO_OUTBOX_FLUSH !== "true") {
    queueMicrotask(() => {
      void processPendingOutboxBatch({ limit: queued + 5 }).catch(() => {});
    });
  }
  return { queued };
};

export const recoverStrandedOutboxJobs = async (now = new Date()) => {
  const cutoff = new Date(now.getTime() - STRANDED_LOCK_MS);
  await NotificationOutbox.updateMany(
    { status: OUTBOX_STATUSES.PROCESSING, lockedAt: { $lte: cutoff } },
    { $set: { status: OUTBOX_STATUSES.PENDING, lockedAt: null, lockedBy: null } },
  ).catch(() => {});
};

const handlePermanentEndpointInvalid = async (endpoint, reason) => {
  await PushEndpoint.updateOne(
    { _id: endpoint._id },
    {
      $set: {
        isActive: false,
        isRevoked: true,
        revokedAt: new Date(),
        revokedReason: String(reason || "provider_unregistered").slice(0, 120),
        lastFailureReason: String(reason || "provider_unregistered").slice(0, 300),
      },
      $inc: { failureCount: 1 },
    },
  );
  if (endpoint.subscription?.endpoint) {
    await User.updateOne(
      { _id: endpoint.userId },
      {
        $pull: {
          "notificationPreferences.pushSubscriptions": {
            endpoint: endpoint.subscription.endpoint,
          },
        },
      },
    ).catch(() => {});
  }
  await NotificationOutbox.updateMany(
    {
      endpointId: endpoint._id,
      status: { $in: [OUTBOX_STATUSES.PENDING, OUTBOX_STATUSES.FAILED] },
    },
    { $set: { status: OUTBOX_STATUSES.CANCELLED, lastError: "endpoint_invalid" } },
  );
};

export const executeOutboxJob = async (jobDoc) => {
  const endpoint = await PushEndpoint.findById(jobDoc.endpointId).lean();
  if (!endpoint || !endpoint.isActive || endpoint.isRevoked) {
    await NotificationOutbox.updateOne(
      { _id: jobDoc._id },
      { $set: { status: OUTBOX_STATUSES.CANCELLED, lastError: "endpoint_inactive" } },
    );
    return { status: OUTBOX_STATUSES.CANCELLED };
  }

  const nextAttempt = (jobDoc.attemptCount || 0) + 1;
  const user = await User.findById(endpoint.userId)
    .select("notificationSettings.soundEnabled notificationPreferences.vibrationEnabled")
    .lean();
  const soundEnabled = user?.notificationSettings?.soundEnabled !== false;
  const vibrationEnabled = user?.notificationPreferences?.vibrationEnabled !== false;
  const androidChannelId = resolvePreferenceChannelId(
    jobDoc.androidChannelId || "chatty_system",
    soundEnabled,
    vibrationEnabled,
  );
  let outcome;

  if (jobDoc.provider === PUSH_PROVIDERS.EXPO) {
    outcome = await deliverExpoPushNotification({
      token: endpoint.token,
      title: jobDoc.title,
      body: jobDoc.body,
      data: jobDoc.data,
      priority: jobDoc.priority,
      channelId: androidChannelId,
      sound: soundEnabled ? "default" : null,
      ttlSeconds: jobDoc.ttlSeconds,
    });
  } else if (jobDoc.provider === PUSH_PROVIDERS.FCM) {
    outcome = await deliverFcmNotification({
      token: endpoint.token,
      title: jobDoc.title,
      body: jobDoc.body,
      data: jobDoc.data,
      priority: jobDoc.priority,
      collapseKey: jobDoc.collapseKey,
      androidChannelId,
      ttlSeconds: jobDoc.ttlSeconds,
      platform: endpoint.platform,
      silentDataOnly: jobDoc.type === "call_ended" || jobDoc.type === "call_declined",
      soundEnabled,
      vibrationEnabled,
    });
  } else {
    outcome = await deliverWebPushEndpoint({
      subscription: endpoint.subscription,
      payload: {
        title: jobDoc.title,
        body: jobDoc.body,
        tag: jobDoc.collapseKey || undefined,
        priority: jobDoc.priority,
        data: {
          ...(jobDoc.data || {}),
          title: jobDoc.title,
          body: jobDoc.body,
          priority: jobDoc.priority,
        },
      },
      priority: jobDoc.priority,
      topic: jobDoc.collapseKey,
      ttlSeconds: jobDoc.ttlSeconds,
    });
  }

  if (outcome?.ok) {
    const sentAt = new Date();
    await NotificationOutbox.updateOne(
      { _id: jobDoc._id },
      {
        $set: {
          status: OUTBOX_STATUSES.SENT,
          attemptCount: nextAttempt,
          providerMessageId: outcome.messageId || null,
          lastError: null,
          sentAt,
          lockedAt: null,
          lockedBy: null,
        },
      },
    );
    await PushEndpoint.updateOne(
      { _id: endpoint._id },
      {
        $set: {
          failureCount: 0,
          lastFailureReason: null,
          lastSuccessAt: sentAt,
          lastSeenAt: sentAt,
        },
      },
    );
    if (jobDoc.deliveryLogId) {
      await NotificationDeliveryLog.updateOne(
        { _id: jobDoc.deliveryLogId },
        {
          $set: {
            status: "delivered",
            attemptCount: nextAttempt,
            lastAttemptAt: sentAt,
            providerMessageId: outcome.messageId || null,
            failureReason: null,
            nextRetryAt: null,
          },
          $push: {
            retryHistory: {
              attempt: nextAttempt,
              status: "delivered",
              reason: "Provider accepted push payload",
              timestamp: sentAt,
            },
          },
        },
      ).catch(() => {});
    }
    if (jobDoc.notificationId) {
      await Notification.updateOne(
        { _id: jobDoc.notificationId, deliveryStatus: { $in: ["queued", "sent"] } },
        { $set: { deliveryStatus: "delivered", deliveredAt: sentAt } },
      ).catch(() => {});
    }
    totalProcessedThisBoot += 1;
    return { status: OUTBOX_STATUSES.SENT };
  }

  const errReason = String(outcome?.error || "Delivery failed").slice(0, 300);

  if (outcome?.permanentInvalid) {
    await handlePermanentEndpointInvalid(endpoint, errReason);
    await NotificationOutbox.updateOne(
      { _id: jobDoc._id },
      {
        $set: {
          status: OUTBOX_STATUSES.DEAD_LETTER,
          attemptCount: nextAttempt,
          lastError: errReason,
          lockedAt: null,
          lockedBy: null,
        },
      },
    );
    if (jobDoc.deliveryLogId) {
      await NotificationDeliveryLog.updateOne(
        { _id: jobDoc.deliveryLogId },
        {
          $set: {
            status: "failed",
            attemptCount: nextAttempt,
            lastAttemptAt: new Date(),
            failureReason: errReason,
            permanentFailure: true,
            nextRetryAt: null,
          },
          $push: {
            retryHistory: {
              attempt: nextAttempt,
              status: "failed",
              reason: errReason,
              timestamp: new Date(),
            },
          },
        },
      ).catch(() => {});
    }
    return { status: OUTBOX_STATUSES.DEAD_LETTER, permanentInvalid: true };
  }

  // Provider unconfigured (e.g. missing VAPID or FCM env keys in dev/test): cancel job cleanly without fake success
  if (outcome?.disabled) {
    await NotificationOutbox.updateOne(
      { _id: jobDoc._id },
      {
        $set: {
          status: OUTBOX_STATUSES.CANCELLED,
          attemptCount: nextAttempt,
          lastError: errReason,
          lockedAt: null,
          lockedBy: null,
        },
      },
    );
    if (jobDoc.deliveryLogId) {
      await NotificationDeliveryLog.updateOne(
        { _id: jobDoc.deliveryLogId },
        {
          $set: {
            status: "suppressed",
            suppressionReason: errReason.slice(0, 80),
            attemptCount: nextAttempt,
            lastAttemptAt: new Date(),
            failureReason: errReason,
          },
        },
      ).catch(() => {});
    }
    return { status: OUTBOX_STATUSES.CANCELLED, disabled: true };
  }

  // Transient error -> exponential backoff retry or dead letter
  const exhausted = nextAttempt >= (jobDoc.maxAttempts || 4);
  const backoff = RETRY_BACKOFF_MS[Math.min(nextAttempt - 1, RETRY_BACKOFF_MS.length - 1)];
  const nextRetryAt = exhausted ? null : new Date(Date.now() + backoff);

  await NotificationOutbox.updateOne(
    { _id: jobDoc._id },
    {
      $set: {
        status: exhausted ? OUTBOX_STATUSES.DEAD_LETTER : OUTBOX_STATUSES.FAILED,
        attemptCount: nextAttempt,
        lastError: errReason,
        nextAttemptAt: nextRetryAt || new Date(),
        lockedAt: null,
        lockedBy: null,
      },
    },
  );
  await PushEndpoint.updateOne(
    { _id: endpoint._id },
    { $set: { lastFailureReason: errReason }, $inc: { failureCount: 1 } },
  ).catch(() => {});

  if (jobDoc.deliveryLogId) {
    await NotificationDeliveryLog.updateOne(
      { _id: jobDoc.deliveryLogId },
      {
        $set: {
          status: exhausted ? "failed" : "retrying",
          attemptCount: nextAttempt,
          lastAttemptAt: new Date(),
          failureReason: errReason,
          permanentFailure: exhausted,
          nextRetryAt,
        },
        $push: {
          retryHistory: {
            attempt: nextAttempt,
            status: exhausted ? "failed" : "retrying",
            reason: errReason,
            timestamp: new Date(),
          },
        },
      },
    ).catch(() => {});
  }

  totalProcessedThisBoot += 1;
  return { status: exhausted ? OUTBOX_STATUSES.DEAD_LETTER : OUTBOX_STATUSES.FAILED, nextRetryAt };
};

export const processPendingOutboxBatch = async ({ limit = 25, now = new Date() } = {}) => {
  if (mongoose.connection.readyState !== 1) return { claimed: 0, sent: 0, failed: 0 };
  lastSweepAt = now;
  await recoverStrandedOutboxJobs(now);

  let claimed = 0;
  let sent = 0;
  let failed = 0;

  while (claimed < limit) {
    const job = await NotificationOutbox.findOneAndUpdate(
      {
        status: { $in: [OUTBOX_STATUSES.PENDING, OUTBOX_STATUSES.FAILED] },
        nextAttemptAt: { $lte: now },
      },
      {
        $set: {
          status: OUTBOX_STATUSES.PROCESSING,
          lockedAt: new Date(),
          lockedBy: WORKER_ID,
        },
      },
      { sort: { priority: 1, nextAttemptAt: 1 }, new: true },
    ).lean();

    if (!job) break;
    claimed += 1;

    try {
      const res = await executeOutboxJob(job);
      if (res.status === OUTBOX_STATUSES.SENT) sent += 1;
      else if (res.status === OUTBOX_STATUSES.FAILED || res.status === OUTBOX_STATUSES.DEAD_LETTER) {
        failed += 1;
      }
    } catch (err) {
      failed += 1;
      await NotificationOutbox.updateOne(
        { _id: job._id },
        {
          $set: {
            status: OUTBOX_STATUSES.FAILED,
            lastError: String(err?.message || err).slice(0, 300),
            nextAttemptAt: new Date(Date.now() + 15_000),
            lockedAt: null,
            lockedBy: null,
          },
        },
      ).catch(() => {});
    }
  }

  return { claimed, sent, failed };
};

export const startPushOutboxWorker = async () => {
  if (pollTimer) return;
  await processPendingOutboxBatch().catch(() => {});
  pollTimer = setInterval(() => {
    if (batchInFlight) return;
    batchInFlight = processPendingOutboxBatch()
      .catch((err) => console.error("[PushOutboxWorker] sweep error:", err?.message || err))
      .finally(() => {
        batchInFlight = null;
      });
  }, OUTBOX_POLL_MS);
  if (typeof pollTimer.unref === "function") {
    pollTimer.unref();
  }
};

export const stopPushOutboxWorker = () => {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
};

export const getPushWorkerStatus = () => ({
  running: Boolean(pollTimer),
  workerId: WORKER_ID,
  pollIntervalMs: OUTBOX_POLL_MS,
  lastSweepAt,
  totalProcessedThisBoot,
  fcmConfigured: isFcmConfigured(),
  webPushVapidConfigured: Boolean(getVapidPublicKey()),
});

export default {
  registerPushEndpoint,
  unregisterPushEndpoint,
  revokePushEndpointsByDevice,
  listUserPushEndpoints,
  enqueuePushForNotification,
  enqueueEphemeralPushUpdate,
  processPendingOutboxBatch,
  startPushOutboxWorker,
  stopPushOutboxWorker,
  getPushWorkerStatus,
};
