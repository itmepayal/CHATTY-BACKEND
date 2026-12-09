import * as userRepository from "../../users/repositories/user.repository.js";
import {
  createSession,
  findOwnedSession,
  findActiveSessionsForUser,
  revokeOtherActiveSessions,
} from "../repositories/session.repository.js";
import {
  resolveDeviceMetadata,
  sanitizeIp,
} from "../../../shared/utils/device-info.js";
import {
  LOCATION_UNAVAILABLE,
  resolveIpLocation,
} from "../../../shared/utils/ip-geolocation.js";
import { sendLoginAlertEmail } from "../../../infrastructure/email/email-service.js";
import ApiError from "../../../shared/errors/api-error.js";
import { StatusCodes } from "http-status-codes";
import {
  io,
  disconnectUserSession,
  disconnectOtherUserSessions,
  emitToUserSession,
} from "../../../infrastructure/socket/socket.js";
import { formatDistanceToNow } from "../../../shared/utils/time-utils.js";
import * as notificationService from "../../notifications/services/notification.service.js";
import { revokePushEndpointsByDevice } from "../../notifications/services/push-outbox.service.js";

export const createLoginSession = async (
  user,
  {
    userAgent,
    ip,
    clientDevice = null,
    mfaVerifiedAt = null,
    adminAuthorizationVersion = null,
  } = {},
) => {
  const deviceInfo = resolveDeviceMetadata({ userAgent, clientDevice });
  const rawIp = ip;
  const location = await resolveIpLocation(rawIp).catch(
    () => LOCATION_UNAVAILABLE,
  );
  const maskedIp = rawIp ? sanitizeIp(rawIp) : "Unknown";

  const session = await createSession({
    userId: user._id,
    device: deviceInfo,
    ip: maskedIp,
    location,
    ...(mfaVerifiedAt ? { mfaVerifiedAt } : {}),
    ...(adminAuthorizationVersion !== null && adminAuthorizationVersion !== undefined
      ? { adminAuthorizationVersion }
      : {}),
  });

  const { accessToken, refreshToken } = await userRepository.generateUserTokens(
    user._id,
    session._id,
  );

  if (user.loginAlerts) {
    const time = new Date().toLocaleString("en-IN", {
      timeZone: "Asia/Kolkata",
      dateStyle: "medium",
      timeStyle: "short",
    });
    sendLoginAlertEmail(user.email, {
      deviceLabel: deviceInfo.label,
      location,
      time,
    }).catch(() => {});
  }

  notificationService
    .dispatchNotification({
      recipientId: user._id,
      category: "security",
      type: "security_new_device",
      title: "New Device Login",
      body: `Logged in from ${deviceInfo.label || "a device"}`,
      priority: "critical",
      data: {
        sessionId: String(session._id),
        device: deviceInfo.label,
        ip: maskedIp,
        location,
      },
    })
    .catch(() => {});

  return { accessToken, refreshToken, deviceInfo };
};

const cleanDisplayField = (value, unknownPattern) => {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (unknownPattern instanceof RegExp && unknownPattern.test(trimmed)) return null;
  if (typeof unknownPattern === "string" && trimmed.toLowerCase() === unknownPattern.toLowerCase()) {
    return null;
  }
  return trimmed;
};

const formatSession = (session, currentSessionId) => {
  const d = session.device || {};
  const label = cleanDisplayField(d.deviceName || d.label, /^unknown(\s+device)?$/i);
  const browser = cleanDisplayField(d.browser, /^unknown(\s+browser)?$/i);
  const os = cleanDisplayField(d.os, /^unknown(\s+os)?$/i);
  const manufacturer = cleanDisplayField(d.manufacturer);
  const model = cleanDisplayField(d.model);
  const osVersion = cleanDisplayField(d.osVersion);
  const platform = cleanDisplayField(d.platform);
  const appVersion = cleanDisplayField(d.appVersion);

  const hasKnownDeviceData =
    typeof d.metadataAvailable === "boolean"
      ? d.metadataAvailable
      : Boolean(label || browser || os || manufacturer || model || platform);

  const deviceType = hasKnownDeviceData
    ? cleanDisplayField(d.type)
    : null;

  const ipAddress =
    typeof session.ip === "string" &&
    session.ip.trim() &&
    session.ip !== "Unknown"
      ? session.ip.trim()
      : null;

  const location =
    cleanDisplayField(session.location, /^unknown(\s+location)?$/i) ||
    LOCATION_UNAVAILABLE;

  return {
    id: session._id,
    device: hasKnownDeviceData ? label : null,
    deviceName: hasKnownDeviceData ? label : null,
    manufacturer,
    model,
    browser,
    os,
    osVersion,
    platform,
    appVersion,
    deviceType,
    metadataAvailable: hasKnownDeviceData,
    ipAddress,
    location,
    lastActivity: session.lastActivity,
    createdAt: session.createdAt,
    lastActiveLabel: formatDistanceToNow(session.lastActivity),
    current: currentSessionId
      ? String(session._id) === String(currentSessionId)
      : false,
  };
};

export const listUserSessions = async ({ userId, currentSessionId }) => {
  const sessions = await findActiveSessionsForUser(userId);

  return sessions.map((session) => formatSession(session, currentSessionId));
};

export const revokeUserSession = async ({ userId, sessionId }) => {
  const session = await findOwnedSession(userId, sessionId);

  if (!session) {
    throw new ApiError(StatusCodes.NOT_FOUND, "Session not found.");
  }
  if (session.revoked) {
    throw new ApiError(StatusCodes.CONFLICT, "Session is already revoked.");
  }

  session.revoked = true;
  await session.save();

  await emitToUserSession(userId, session._id, "session:revoked", {
    sessionId: String(session._id),
  });
  await disconnectUserSession(userId, session._id);

  if (session.device?.deviceId) {
    await revokePushEndpointsByDevice(
      userId,
      session.device.deviceId,
      "session_revoked",
    ).catch(() => {});
  }

  notificationService
    .dispatchNotification({
      recipientId: userId,
      category: "security",
      type: "security_session_revoked",
      title: "Session Revoked",
      body: `A session (${session.device?.label || "device"}) was signed out`,
      priority: "high",
      data: { sessionId: String(session._id) },
    })
    .catch(() => {});
};

export const revokeOtherUserSessions = async ({ userId, currentSessionId }) => {
  const { modifiedCount } = await revokeOtherActiveSessions(
    userId,
    currentSessionId,
  );

  io.to(String(userId)).emit("session:revoke-others", {
    keepSessionId: currentSessionId || null,
  });
  await disconnectOtherUserSessions(userId, currentSessionId);

  return { revokedCount: modifiedCount };
};

const sessionService = {
  createLoginSession,
  listUserSessions,
  revokeUserSession,
  revokeOtherUserSessions,
};

export default sessionService;
