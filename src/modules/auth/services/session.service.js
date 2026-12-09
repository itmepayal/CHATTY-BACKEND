import * as userRepository from "../../users/repositories/user.repository.js";
import {
  createSession,
  findOwnedSession,
  findActiveSessionsForUser,
  revokeOtherActiveSessions,
  updateCurrentSessionLocation as updateCurrentSessionLocationRecord,
} from "../repositories/session.repository.js";
import {
  resolveDeviceMetadata,
  sanitizeIp,
} from "../../../shared/utils/device-info.js";
import {
  LOCATION_UNAVAILABLE,
  resolveIpLocation,
} from "../../../shared/utils/ip-geolocation.js";
import {
  normalizeLocationLabel,
  resolveCoordinateLocation,
} from "../../../shared/utils/reverse-geolocation.js";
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
import * as deviceKeyRepository from "../../e2ee/repositories/device-key.repository.js";
import * as userKeyRepository from "../../users/repositories/user-key.repository.js";

export const createLoginSession = async (
  user,
  {
    userAgent,
    ip,
    clientDevice = null,
    deviceId = null,
    mfaVerifiedAt = null,
    adminAuthorizationVersion = null,
  } = {},
) => {
  const deviceInfo = resolveDeviceMetadata({ userAgent, clientDevice });
  const rawDevId =
    deviceId ||
    clientDevice?.deviceId ||
    deviceInfo?.deviceId ||
    null;
  const cleanDeviceId =
    typeof rawDevId === "string" &&
    rawDevId.trim() &&
    rawDevId.trim() !== "device-session-fallback"
      ? rawDevId.trim().slice(0, 128)
      : null;

  const [verifiedCount, revokedCount, existingDevice, e2eeStatus] =
    await Promise.all([
      deviceKeyRepository.countTrustedDevicesForUser(user._id),
      deviceKeyRepository.countRevokedDevicesForUser(user._id),
      cleanDeviceId
        ? deviceKeyRepository.findDeviceByUserAndId(user._id, cleanDeviceId)
        : Promise.resolve(null),
      userKeyRepository.findE2EEStatus(user._id),
    ]);

  // Strict Trust Policy:
  // - Never trust a device based only on username/password or claimed X-Device-Id!
  // - Only the initial uninitialized account bootstrap (no verified devices, no revoked history,
  //   no existing E2EE backup) starts verified as first device.
  // - Returning Device A starts pending_verification on a fresh login until its local private key
  //   completes cryptographic ECDH Proof-of-Possession (/devices/challenge + /devices/verify-possession).
  // - Any new second device or previously revoked device starts strictly pending_verification.
  const hasExistingAccountTrust =
    verifiedCount > 0 ||
    revokedCount > 0 ||
    Boolean(e2eeStatus?.encryptedPrivateKey);

  const initialSessionTrustStatus = hasExistingAccountTrust
    ? "pending_verification"
    : "verified";

  const rawIp = ip;
  const location = await resolveIpLocation(rawIp).catch(
    () => LOCATION_UNAVAILABLE,
  );
  const maskedIp = rawIp ? sanitizeIp(rawIp) : "Unknown";

  const session = await createSession({
    userId: user._id,
    device: deviceInfo,
    deviceId: cleanDeviceId,
    deviceTrustStatus: initialSessionTrustStatus,
    ip: maskedIp,
    location,
    ...(mfaVerifiedAt ? { mfaVerifiedAt } : {}),
    ...(adminAuthorizationVersion !== null && adminAuthorizationVersion !== undefined
      ? { adminAuthorizationVersion }
      : {}),
  });

  if (cleanDeviceId && hasExistingAccountTrust && !existingDevice) {
    await deviceKeyRepository
      .upsertPendingDevice(user._id, {
        deviceId: cleanDeviceId,
        deviceName: deviceInfo.label || deviceInfo.deviceName || "New Device",
        platform: deviceInfo.platform || "unknown",
        sessionId: session._id,
        userAgent,
      })
      .catch(() => {});
  }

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

  return {
    accessToken,
    refreshToken,
    deviceInfo,
    sessionId: String(session._id),
    deviceTrustStatus: initialSessionTrustStatus,
    deviceId: cleanDeviceId,
    wasPreviouslyRevoked: Boolean(existingDevice?.isRevoked || existingDevice?.trustStatus === "revoked"),
  };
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

  const locationMetadata = session.locationMetadata || null;
  const resolvedGpsLocation = normalizeLocationLabel(
    locationMetadata?.resolvedLocation,
  );
  const fallbackLocation = normalizeLocationLabel(session.location);
  const location =
    resolvedGpsLocation ||
    fallbackLocation ||
    LOCATION_UNAVAILABLE;
  const locationSource = resolvedGpsLocation
    ? locationMetadata.source
    : location === LOCATION_UNAVAILABLE
      ? "unavailable"
      : "ip";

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
    locationSource,
    locationAccuracy: Number.isFinite(locationMetadata?.accuracy)
      ? locationMetadata.accuracy
      : null,
    locationCapturedAt: locationMetadata?.capturedAt || null,
    locationPermissionStatus: locationMetadata?.permissionStatus || null,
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

export const updateCurrentSessionLocation = async ({
  userId,
  sessionId,
  payload,
}) => {
  if (!sessionId) {
    throw new ApiError(StatusCodes.UNAUTHORIZED, "Active session required.");
  }

  const { latitude, longitude, accuracy, source, capturedAt, permissionStatus } =
    payload || {};
  if (
    typeof latitude !== "number" ||
    !Number.isFinite(latitude) ||
    latitude < -90 ||
    latitude > 90 ||
    typeof longitude !== "number" ||
    !Number.isFinite(longitude) ||
    longitude < -180 ||
    longitude > 180 ||
    (accuracy !== undefined &&
      (typeof accuracy !== "number" ||
        !Number.isFinite(accuracy) ||
        accuracy < 0 ||
        accuracy > 100000)) ||
    !["gps", "browser"].includes(source) ||
    permissionStatus !== "granted"
  ) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid location data.");
  }

  const capturedAtDate = new Date(capturedAt);
  if (
    !Number.isFinite(capturedAtDate.getTime()) ||
    capturedAtDate.getTime() < Date.now() - 10 * 60 * 1000 ||
    capturedAtDate.getTime() > Date.now() + 60 * 1000
  ) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid location capture time.");
  }

  // Resolve the place from coordinates on the server; never accept a client label.
  const resolvedLocation = await resolveCoordinateLocation(latitude, longitude);
  const updated = await updateCurrentSessionLocationRecord({
    userId,
    sessionId,
    location: {
      latitude,
      longitude,
      accuracy,
      source,
      capturedAt: capturedAtDate,
      permissionStatus,
      resolvedLocation,
    },
  });
  if (!updated) {
    throw new ApiError(StatusCodes.NOT_FOUND, "Active session not found.");
  }

  return {
    location: resolvedLocation || LOCATION_UNAVAILABLE,
    source: resolvedLocation ? source : "unavailable",
    accuracy: accuracy ?? null,
    capturedAt: capturedAtDate,
    permissionStatus,
    attribution: resolvedLocation ? "© OpenStreetMap contributors" : null,
  };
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
