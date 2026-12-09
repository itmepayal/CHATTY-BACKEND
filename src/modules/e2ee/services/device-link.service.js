import crypto from "node:crypto";
import { StatusCodes } from "http-status-codes";
import ApiError from "../../../shared/errors/api-error.js";
import Session from "../../auth/models/session.model.js";
import * as deviceKeyRepository from "../repositories/device-key.repository.js";
import * as deviceLinkRequestRepository from "../repositories/device-link-request.repository.js";
import * as e2eeService from "./e2ee.service.js";
import * as notificationService from "../../notifications/services/notification.service.js";
import {
  resolveDeviceMetadata,
  sanitizeIp,
} from "../../../shared/utils/device-info.js";
import {
  LOCATION_UNAVAILABLE,
  resolveIpLocation,
} from "../../../shared/utils/ip-geolocation.js";
import {
  disconnectUserSession,
  emitToRequestingDevice,
  emitToTrustedDevices,
} from "../../../infrastructure/socket/socket.js";
import { SOCKET_EVENTS } from "../../../shared/constants/socket-events.constants.js";

const LINK_REQUEST_TTL_MS = 5 * 60 * 1000; // 5 minutes
const DISCONNECT_DELAY_MS = 150;

const VALID_PLATFORMS = new Set(["web", "android", "ios", "desktop", "unknown"]);

const normalizePlatform = (rawPlatform, metaPlatform) => {
  const candidate = String(rawPlatform || metaPlatform || "").trim().toLowerCase();
  if (VALID_PLATFORMS.has(candidate)) return candidate;
  return "unknown";
};

const revokeSessionForRequest = async (userId, sessionId) => {
  if (!sessionId) return false;
  try {
    const res = await Session.updateOne(
      { _id: sessionId, userId, revoked: false },
      { $set: { revoked: true, revokedAt: new Date() } },
    );
    const timer = setTimeout(() => {
      void disconnectUserSession(userId, sessionId);
    }, DISCONNECT_DELAY_MS);
    if (typeof timer.unref === "function") timer.unref();
    return Boolean(res?.modifiedCount);
  } catch {
    return false;
  }
};

export const createLinkRequest = async (
  userId,
  {
    deviceId,
    newDevicePublicKey,
    deviceName,
    platform,
    userAgent = "",
    ip = "",
    sessionId = null,
  },
) => {
  if (!deviceId || deviceId === "device-session-fallback") {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      "Valid device identifier is required.",
    );
  }

  if (
    !newDevicePublicKey ||
    typeof newDevicePublicKey !== "object" ||
    "d" in newDevicePublicKey
  ) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      "Invalid device public key.",
    );
  }

  const meta = resolveDeviceMetadata({ userAgent });
  const resolvedName =
    (typeof deviceName === "string" && deviceName.trim()) ||
    (meta.metadataAvailable && meta.label ? meta.label : "New Device");
  const resolvedPlatform = normalizePlatform(platform, meta.platform);

  const location = await resolveIpLocation(ip).catch(
    () => LOCATION_UNAVAILABLE,
  );
  const maskedIp = ip ? sanitizeIp(ip) : "Unknown";

  const requestId = crypto.randomUUID();
  const expiresAt = new Date(Date.now() + LINK_REQUEST_TTL_MS);

  const reqDoc = await deviceLinkRequestRepository.createOrReplacePendingRequest({
    userId,
    requestId,
    deviceId,
    sessionId,
    deviceName: resolvedName,
    platform: resolvedPlatform,
    userAgent,
    ip: maskedIp,
    location,
    newDevicePublicKey: {
      kty: "EC",
      crv: "P-256",
      x: newDevicePublicKey.x,
      y: newDevicePublicKey.y,
    },
    expiresAt,
  });

  const allTrustedDevices = await deviceKeyRepository.findTrustedDevicesForUser(userId);
  const otherTrustedDevices = allTrustedDevices.filter(
    (d) => String(d.deviceId) !== String(deviceId),
  );
  const trustedDeviceIds = otherTrustedDevices.map((d) => String(d.deviceId));
  const trustedMobileDeviceIds = otherTrustedDevices
    .filter((d) => d.platform === "android" || d.platform === "ios")
    .map((d) => String(d.deviceId));

  const socketPayload = {
    id: reqDoc.requestId,
    requestId: reqDoc.requestId,
    deviceId: reqDoc.deviceId,
    deviceName: reqDoc.deviceName,
    platform: reqDoc.platform,
    location: reqDoc.location,
    ip: reqDoc.ip,
    newDevicePublicKey: reqDoc.newDevicePublicKey,
    status: "pending",
    createdAt: reqDoc.createdAt,
    expiresAt: reqDoc.expiresAt,
  };

  if (trustedDeviceIds.length > 0) {
    await emitToTrustedDevices(
      userId,
      trustedDeviceIds,
      SOCKET_EVENTS.DEVICE_LINK_REQUESTED,
      socketPayload,
      {
        excludeSessionId: sessionId,
        excludeDeviceId: deviceId,
      },
    ).catch(() => {});

    const locationSuffix =
      reqDoc.location && reqDoc.location !== LOCATION_UNAVAILABLE
        ? `, ${reqDoc.location}`
        : "";

    notificationService
      .dispatchNotification({
        recipientId: userId,
        allowSelf: true,
        category: "security",
        type: "security_device_link_requested",
        title: "New login request",
        body: `Is this you? ${reqDoc.deviceName}${locationSuffix}, just now`,
        priority: "critical",
        dedupKey: `dev_link_req_${reqDoc.requestId}`,
        data: {
          requestId: reqDoc.requestId,
          linkRequestId: reqDoc.requestId,
          deviceId: reqDoc.deviceId,
          deviceName: reqDoc.deviceName,
          platform: reqDoc.platform,
          location: reqDoc.location,
          deepLink: `chatty://device-approval?requestId=${encodeURIComponent(reqDoc.requestId)}`,
          excludeDeviceId: reqDoc.deviceId,
          ...(trustedMobileDeviceIds.length > 0
            ? { targetDeviceIds: trustedMobileDeviceIds }
            : { targetPlatforms: ["android", "ios"] }),
        },
      })
      .catch(() => {});
  }

  return {
    id: reqDoc.requestId,
    requestId: reqDoc.requestId,
    status: reqDoc.status,
    deviceId: reqDoc.deviceId,
    deviceName: reqDoc.deviceName,
    platform: reqDoc.platform,
    location: reqDoc.location,
    expiresAt: reqDoc.expiresAt,
    hasTrustedDevices: trustedDeviceIds.length > 0,
    trustedDeviceCount: trustedDeviceIds.length,
  };
};

export const getPendingRequestsForTrustedDevice = async (
  userId,
  { callerDeviceId = null, callerSessionId = null } = {},
) => {
  if (callerDeviceId) {
    const dev = await deviceKeyRepository.findDeviceByUserAndId(
      userId,
      callerDeviceId,
    );
    if (!dev || dev.isRevoked || dev.trusted === false) {
      throw new ApiError(
        StatusCodes.FORBIDDEN,
        "Only a trusted device can view pending approval requests.",
      );
    }
  } else {
    const trustedCount = await deviceKeyRepository.countTrustedDevicesForUser(userId);
    if (trustedCount === 0) {
      return { requests: [] };
    }
  }

  const pending = await deviceLinkRequestRepository.findPendingForUser(userId);
  const filtered = pending.filter((reqDoc) => {
    if (callerDeviceId && String(reqDoc.deviceId) === String(callerDeviceId)) {
      return false;
    }
    if (
      callerSessionId &&
      reqDoc.sessionId &&
      String(reqDoc.sessionId) === String(callerSessionId)
    ) {
      return false;
    }
    return true;
  });

  return {
    requests: filtered.map((reqDoc) => ({
      id: reqDoc.requestId,
      requestId: reqDoc.requestId,
      deviceId: reqDoc.deviceId,
      deviceName: reqDoc.deviceName,
      platform: reqDoc.platform,
      location: reqDoc.location,
      ip: reqDoc.ip,
      newDevicePublicKey: reqDoc.newDevicePublicKey,
      status: reqDoc.status,
      createdAt: reqDoc.createdAt,
      expiresAt: reqDoc.expiresAt,
    })),
  };
};

export const getLinkRequestStatus = async (
  userId,
  requestId,
  { callerDeviceId = null, callerSessionId = null } = {},
) => {
  const reqDoc = await deviceLinkRequestRepository.findByRequestId(requestId);
  if (!reqDoc || String(reqDoc.userId) !== String(userId)) {
    throw new ApiError(
      StatusCodes.NOT_FOUND,
      "Device link request not found.",
    );
  }

  // Only the requesting device may poll or fetch the encrypted payload.
  if (callerDeviceId && String(callerDeviceId) !== String(reqDoc.deviceId)) {
    throw new ApiError(
      StatusCodes.FORBIDDEN,
      "Only the requesting device can access this link request.",
    );
  }
  if (
    reqDoc.sessionId &&
    callerSessionId &&
    String(callerSessionId) !== String(reqDoc.sessionId)
  ) {
    throw new ApiError(
      StatusCodes.FORBIDDEN,
      "Only the requesting device can access this link request.",
    );
  }
  if (!callerDeviceId && !(reqDoc.sessionId && callerSessionId)) {
    throw new ApiError(
      StatusCodes.FORBIDDEN,
      "Requesting device identification is required.",
    );
  }

  if (reqDoc.status === "pending" && new Date() > new Date(reqDoc.expiresAt)) {
    await deviceLinkRequestRepository.markExpiredAtomic(requestId);
    await revokeSessionForRequest(userId, reqDoc.sessionId);
    await emitToRequestingDevice(
      userId,
      { sessionId: reqDoc.sessionId, deviceId: reqDoc.deviceId },
      SOCKET_EVENTS.DEVICE_LINK_EXPIRED,
      { id: reqDoc.requestId, requestId: reqDoc.requestId, status: "expired" },
    ).catch(() => {});
    return {
      id: reqDoc.requestId,
      requestId: reqDoc.requestId,
      status: "expired",
      expiresAt: reqDoc.expiresAt,
    };
  }

  if (reqDoc.status === "approved") {
    if (reqDoc.consumedAt) {
      throw new ApiError(
        StatusCodes.GONE,
        "This device link request has already been used.",
      );
    }
    const consumed = await deviceLinkRequestRepository.consumeApprovedPayloadAtomic(
      requestId,
      userId,
    );
    if (!consumed || !consumed.encryptedPayload) {
      throw new ApiError(
        StatusCodes.GONE,
        "This device link request has already been used.",
      );
    }
    return {
      id: consumed.requestId,
      requestId: consumed.requestId,
      status: "approved",
      encryptedPayload: consumed.encryptedPayload,
      approverDeviceId: consumed.approverDeviceId,
      expiresAt: consumed.expiresAt,
    };
  }

  return {
    id: reqDoc.requestId,
    requestId: reqDoc.requestId,
    status: reqDoc.status,
    expiresAt: reqDoc.expiresAt,
  };
};

const verifyApproverAuthority = async (
  userId,
  reqDoc,
  { approverDeviceId, callerSessionId },
) => {
  if (!reqDoc) {
    throw new ApiError(StatusCodes.NOT_FOUND, "Device link request not found.");
  }

  if (String(reqDoc.userId) !== String(userId)) {
    throw new ApiError(
      StatusCodes.FORBIDDEN,
      "Unauthorized device link action.",
    );
  }

  if (!approverDeviceId || approverDeviceId === "device-session-fallback") {
    throw new ApiError(
      StatusCodes.FORBIDDEN,
      "Only a trusted device can approve or deny this request.",
    );
  }

  const approverDev = await deviceKeyRepository.findDeviceByUserAndId(
    userId,
    approverDeviceId,
  );
  if (!approverDev || approverDev.isRevoked || approverDev.trusted === false) {
    throw new ApiError(
      StatusCodes.FORBIDDEN,
      "Only a trusted device can approve or deny this request.",
    );
  }

  if (String(approverDeviceId) === String(reqDoc.deviceId)) {
    throw new ApiError(
      StatusCodes.FORBIDDEN,
      "The requesting device cannot approve or deny itself.",
    );
  }

  if (
    reqDoc.sessionId &&
    callerSessionId &&
    String(reqDoc.sessionId) === String(callerSessionId)
  ) {
    throw new ApiError(
      StatusCodes.FORBIDDEN,
      "The requesting session cannot approve or deny itself.",
    );
  }

  if (new Date() > new Date(reqDoc.expiresAt) || reqDoc.status === "expired") {
    if (reqDoc.status === "pending") {
      await deviceLinkRequestRepository.markExpiredAtomic(reqDoc.requestId);
      await revokeSessionForRequest(userId, reqDoc.sessionId);
    }
    throw new ApiError(StatusCodes.GONE, "This device link request has expired.");
  }

  if (reqDoc.status !== "pending") {
    throw new ApiError(
      StatusCodes.CONFLICT,
      "This device link request has already been processed.",
    );
  }
};

export const approveLinkRequest = async (
  userId,
  requestId,
  { encryptedPayload, approverDeviceId, callerSessionId = null },
) => {
  const reqDoc = await deviceLinkRequestRepository.findByRequestId(requestId);
  await verifyApproverAuthority(userId, reqDoc, {
    approverDeviceId,
    callerSessionId,
  });

  const updated = await deviceLinkRequestRepository.approveRequestAtomic(
    requestId,
    userId,
    { encryptedPayload, approverDeviceId },
  );

  if (!updated) {
    throw new ApiError(
      StatusCodes.CONFLICT,
      "This device link request has already been processed or expired.",
    );
  }

  await emitToRequestingDevice(
    userId,
    { sessionId: reqDoc.sessionId, deviceId: reqDoc.deviceId },
    SOCKET_EVENTS.DEVICE_LINK_APPROVED,
    {
      id: reqDoc.requestId,
      requestId: reqDoc.requestId,
      status: "approved",
      encryptedPayload,
      approverDeviceId,
      deviceId: reqDoc.deviceId,
    },
  ).catch(() => {});

  // Notify other trusted devices to dismiss their approval prompt
  const otherTrusted = (await deviceKeyRepository.findTrustedDevicesForUser(userId))
    .map((d) => String(d.deviceId))
    .filter((id) => id !== String(reqDoc.deviceId));
  if (otherTrusted.length > 0) {
    await emitToTrustedDevices(
      userId,
      otherTrusted,
      "device:link_request_resolved",
      { id: reqDoc.requestId, requestId: reqDoc.requestId, status: "approved" },
      { excludeSessionId: reqDoc.sessionId, excludeDeviceId: reqDoc.deviceId },
    ).catch(() => {});
  }

  return {
    success: true,
    id: reqDoc.requestId,
    requestId: reqDoc.requestId,
    status: "approved",
    deviceId: reqDoc.deviceId,
  };
};

export const denyLinkRequest = async (
  userId,
  requestId,
  { approverDeviceId, callerSessionId = null },
) => {
  const reqDoc = await deviceLinkRequestRepository.findByRequestId(requestId);
  await verifyApproverAuthority(userId, reqDoc, {
    approverDeviceId,
    callerSessionId,
  });

  const updated = await deviceLinkRequestRepository.denyRequestAtomic(
    requestId,
    userId,
    { approverDeviceId },
  );

  if (!updated) {
    throw new ApiError(
      StatusCodes.CONFLICT,
      "This device link request has already been processed or expired.",
    );
  }

  await emitToRequestingDevice(
    userId,
    { sessionId: reqDoc.sessionId, deviceId: reqDoc.deviceId },
    SOCKET_EVENTS.DEVICE_LINK_DENIED,
    {
      id: reqDoc.requestId,
      requestId: reqDoc.requestId,
      status: "denied",
    },
  ).catch(() => {});

  const sessionRevoked = await revokeSessionForRequest(userId, reqDoc.sessionId);

  const otherTrusted = (await deviceKeyRepository.findTrustedDevicesForUser(userId))
    .map((d) => String(d.deviceId))
    .filter((id) => id !== String(reqDoc.deviceId));
  if (otherTrusted.length > 0) {
    await emitToTrustedDevices(
      userId,
      otherTrusted,
      "device:link_request_resolved",
      { id: reqDoc.requestId, requestId: reqDoc.requestId, status: "denied" },
      { excludeSessionId: reqDoc.sessionId, excludeDeviceId: reqDoc.deviceId },
    ).catch(() => {});
  }

  return {
    success: true,
    id: reqDoc.requestId,
    requestId: reqDoc.requestId,
    status: "denied",
    sessionRevoked,
  };
};

export const cancelLinkRequest = async (
  userId,
  requestId,
  { callerDeviceId = null, callerSessionId = null } = {},
) => {
  const reqDoc = await deviceLinkRequestRepository.findByRequestId(requestId);
  if (!reqDoc || String(reqDoc.userId) !== String(userId)) {
    throw new ApiError(StatusCodes.NOT_FOUND, "Device link request not found.");
  }

  if (callerDeviceId && String(callerDeviceId) !== String(reqDoc.deviceId)) {
    throw new ApiError(
      StatusCodes.FORBIDDEN,
      "Only the requesting device can cancel this link request.",
    );
  }
  if (
    reqDoc.sessionId &&
    callerSessionId &&
    String(callerSessionId) !== String(reqDoc.sessionId)
  ) {
    throw new ApiError(
      StatusCodes.FORBIDDEN,
      "Only the requesting device can cancel this link request.",
    );
  }

  await deviceLinkRequestRepository.markExpiredAtomic(requestId);

  const otherTrusted = (await deviceKeyRepository.findTrustedDevicesForUser(userId))
    .map((d) => String(d.deviceId))
    .filter((id) => id !== String(reqDoc.deviceId));
  if (otherTrusted.length > 0) {
    await emitToTrustedDevices(
      userId,
      otherTrusted,
      "device:link_request_resolved",
      { id: reqDoc.requestId, requestId: reqDoc.requestId, status: "expired" },
      { excludeSessionId: reqDoc.sessionId, excludeDeviceId: reqDoc.deviceId },
    ).catch(() => {});
  }

  return { cancelled: true, id: requestId, requestId };
};

export const listDevices = async (
  userId,
  { currentDeviceId = null, currentSessionId = null } = {},
) => {
  const { devices } = await e2eeService.getDevices(userId, {
    includeRevoked: false,
  });

  const rawDevices = await deviceKeyRepository.findActiveDevicesForUser(userId);
  const rawMap = new Map(rawDevices.map((d) => [String(d.deviceId), d]));

  return {
    devices: devices.map((d) => {
      const raw = rawMap.get(String(d.deviceId));
      const isCurrent = Boolean(
        (currentDeviceId && String(d.deviceId) === String(currentDeviceId)) ||
          (currentSessionId &&
            raw?.sessionId &&
            String(raw.sessionId) === String(currentSessionId)),
      );
      return {
        id: d.deviceId,
        deviceId: d.deviceId,
        name: d.deviceName,
        deviceName: d.deviceName,
        platform: d.platform || "unknown",
        publicKey: d.publicKey,
        trusted: raw ? raw.trusted !== false && !raw.isRevoked : true,
        lastActive: d.lastActiveAt,
        lastActiveAt: d.lastActiveAt,
        createdAt: d.createdAt,
        current: isCurrent,
      };
    }),
  };
};

export const removeDevice = async (userId, deviceId, options = {}) => {
  return e2eeService.revokeDevice(userId, deviceId, options);
};

export const expireStaleRequests = async (now = new Date()) => {
  const expired = await deviceLinkRequestRepository.expireStalePendingRequests(now);
  for (const item of expired) {
    await emitToRequestingDevice(
      item.userId,
      { sessionId: item.sessionId, deviceId: item.deviceId },
      SOCKET_EVENTS.DEVICE_LINK_EXPIRED,
      { id: item.requestId, requestId: item.requestId, status: "expired" },
    ).catch(() => {});
    await revokeSessionForRequest(item.userId, item.sessionId);
  }
  return expired.length;
};

export default {
  createLinkRequest,
  getPendingRequestsForTrustedDevice,
  getLinkRequestStatus,
  approveLinkRequest,
  denyLinkRequest,
  cancelLinkRequest,
  listDevices,
  removeDevice,
  expireStaleRequests,
};
