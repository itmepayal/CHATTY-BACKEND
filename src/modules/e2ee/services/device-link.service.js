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
  disconnectUserDevice,
  disconnectUserSession,
  emitToRequestingDevice,
  emitToTrustedDevices,
  promoteSessionSocketTrust,
} from "../../../infrastructure/socket/socket.js";
import * as userKeyRepository from "../../users/repositories/user-key.repository.js";
import {
  issueDevicePopChallenge as createDevicePopChallenge,
  verifyAndConsumeDevicePopChallenge,
} from "../utils/device-pop.util.js";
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

  await deviceKeyRepository
    .upsertPendingDevice(userId, {
      deviceId,
      deviceName: resolvedName,
      platform: resolvedPlatform,
      sessionId,
      userAgent,
      deviceAuthPublicKey: reqDoc.newDevicePublicKey,
      trustExpiresAt: expiresAt,
    })
    .catch(() => {});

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
      challengeNonce: consumed.challengeNonce || null,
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
  { approverDeviceId, callerSessionDeviceId = null, callerSessionId = null },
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

  const effectiveApproverDeviceId =
    callerSessionDeviceId || approverDeviceId || null;

  if (
    callerSessionDeviceId &&
    approverDeviceId &&
    String(callerSessionDeviceId) !== String(approverDeviceId)
  ) {
    throw new ApiError(
      StatusCodes.FORBIDDEN,
      "Approver device does not match the active session device.",
    );
  }

  if (
    !effectiveApproverDeviceId ||
    effectiveApproverDeviceId === "device-session-fallback"
  ) {
    throw new ApiError(
      StatusCodes.FORBIDDEN,
      "Only a trusted device can approve or deny this request.",
    );
  }

  const approverDev = await deviceKeyRepository.findDeviceByUserAndId(
    userId,
    effectiveApproverDeviceId,
  );
  if (
    !approverDev ||
    approverDev.isRevoked ||
    approverDev.trusted === false ||
    (approverDev.trustStatus && approverDev.trustStatus !== "verified")
  ) {
    throw new ApiError(
      StatusCodes.FORBIDDEN,
      "Only a trusted device can approve or deny this request.",
    );
  }

  if (String(effectiveApproverDeviceId) === String(reqDoc.deviceId)) {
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

  return effectiveApproverDeviceId;
};

export const approveLinkRequest = async (
  userId,
  requestId,
  {
    encryptedPayload,
    approverDeviceId,
    callerSessionDeviceId = null,
    callerSessionId = null,
  },
) => {
  const reqDoc = await deviceLinkRequestRepository.findByRequestId(requestId);
  const resolvedApproverDeviceId = await verifyApproverAuthority(userId, reqDoc, {
    approverDeviceId,
    callerSessionDeviceId,
    callerSessionId,
  });

  const challengeNonce = crypto.randomBytes(32).toString("base64url");

  const updated = await deviceLinkRequestRepository.approveRequestAtomic(
    requestId,
    userId,
    {
      encryptedPayload,
      approverDeviceId: resolvedApproverDeviceId,
      challengeNonce,
    },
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
      challengeNonce,
      approverDeviceId: resolvedApproverDeviceId,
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
  { approverDeviceId, callerSessionDeviceId = null, callerSessionId = null },
) => {
  const reqDoc = await deviceLinkRequestRepository.findByRequestId(requestId);
  const resolvedApproverDeviceId = await verifyApproverAuthority(userId, reqDoc, {
    approverDeviceId,
    callerSessionDeviceId,
    callerSessionId,
  });

  const updated = await deviceLinkRequestRepository.denyRequestAtomic(
    requestId,
    userId,
    { approverDeviceId: resolvedApproverDeviceId },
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
  await disconnectUserDevice(userId, reqDoc.deviceId).catch(() => {});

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

const isEcP256PublicJwk = (pub) =>
  Boolean(
    pub &&
      typeof pub === "object" &&
      pub.kty === "EC" &&
      pub.crv === "P-256" &&
      pub.x &&
      pub.y,
  );

export const issueDevicePopChallenge = async (
  userId,
  { deviceId, sessionId = null, purpose = "device_verify", requestId = null } = {},
) => {
  if (!deviceId || deviceId === "device-session-fallback") {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Valid device ID is required.");
  }

  let expectedPublicKey = null;

  if (purpose === "link_complete") {
    if (!requestId) {
      throw new ApiError(StatusCodes.BAD_REQUEST, "Link request ID is required.");
    }
    const reqDoc = await deviceLinkRequestRepository.findByRequestId(requestId);
    if (!reqDoc || String(reqDoc.userId) !== String(userId)) {
      throw new ApiError(StatusCodes.NOT_FOUND, "Device link request not found.");
    }
    if (String(reqDoc.deviceId) !== String(deviceId)) {
      throw new ApiError(StatusCodes.FORBIDDEN, "Only the requesting device can verify this link request.");
    }
    if (reqDoc.sessionId && sessionId && String(reqDoc.sessionId) !== String(sessionId)) {
      throw new ApiError(StatusCodes.FORBIDDEN, "Session mismatch for link verification.");
    }
    if (reqDoc.status !== "approved" || reqDoc.completedAt) {
      throw new ApiError(StatusCodes.CONFLICT, "Link request is not awaiting completion.");
    }
    if (new Date() > new Date(reqDoc.expiresAt)) {
      throw new ApiError(StatusCodes.GONE, "Device link request has expired.");
    }
    const userKeys = await userKeyRepository.findE2EEStatus(userId);
    if (isEcP256PublicJwk(userKeys?.publicKey)) {
      expectedPublicKey = userKeys.publicKey;
    } else if (reqDoc.approverDeviceId) {
      const approverDev = await deviceKeyRepository.findDeviceByUserAndId(
        userId,
        reqDoc.approverDeviceId,
      );
      expectedPublicKey = isEcP256PublicJwk(approverDev?.publicKey)
        ? approverDev.publicKey
        : reqDoc.newDevicePublicKey || null;
    } else {
      expectedPublicKey = reqDoc.newDevicePublicKey || null;
    }
  } else if (purpose === "recovery") {
    const userKeys = await userKeyRepository.findE2EEStatus(userId);
    if (!userKeys?.publicKey || !userKeys?.encryptedPrivateKey) {
      throw new ApiError(StatusCodes.NOT_FOUND, "No account recovery backup exists.");
    }
    expectedPublicKey = userKeys.publicKey;
  } else {
    // device_verify: returning verified device authenticating a fresh login session via local key PoP
    const dev = await deviceKeyRepository.findDeviceByUserAndId(userId, deviceId);
    if (!dev || dev.isRevoked || dev.trustStatus === "revoked") {
      const err = new ApiError(
        StatusCodes.FORBIDDEN,
        "This device was revoked and must be re-approved by a trusted device.",
      );
      err.errorCode = "DEVICE_REVOKED";
      throw err;
    }
    if (dev.trustStatus !== "verified" || dev.trusted === false || !dev.publicKey) {
      const err = new ApiError(
        StatusCodes.FORBIDDEN,
        "Device is not yet verified. Request approval from a trusted device.",
      );
      err.errorCode = "DEVICE_VERIFICATION_REQUIRED";
      throw err;
    }
    expectedPublicKey = dev.publicKey;
  }

  if (!expectedPublicKey) {
    throw new ApiError(StatusCodes.CONFLICT, "Account public key is unavailable.");
  }

  return createDevicePopChallenge({
    userId,
    deviceId,
    sessionId,
    purpose,
    requestId,
    expectedPublicKey,
  });
};

export const verifyDevicePossession = async (
  userId,
  { deviceId, sessionId = null, challengeId, proofMac } = {},
) => {
  if (!deviceId || deviceId === "device-session-fallback") {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Valid device ID is required.");
  }
  const dev = await deviceKeyRepository.findDeviceByUserAndId(userId, deviceId);
  if (!dev || dev.isRevoked || dev.trustStatus === "revoked") {
    const err = new ApiError(
      StatusCodes.FORBIDDEN,
      "This device was revoked and cannot be auto-verified.",
    );
    err.errorCode = "DEVICE_REVOKED";
    throw err;
  }
  if (dev.trustStatus !== "verified" || dev.trusted === false) {
    const err = new ApiError(
      StatusCodes.FORBIDDEN,
      "Device requires trusted device approval before verification.",
    );
    err.errorCode = "DEVICE_VERIFICATION_REQUIRED";
    throw err;
  }

  const check = verifyAndConsumeDevicePopChallenge({
    challengeId,
    proofMac,
    userId,
    deviceId,
    sessionId,
    purpose: "device_verify",
  });
  if (!check.valid) {
    throw new ApiError(
      StatusCodes.FORBIDDEN,
      "Cryptographic device proof verification failed.",
    );
  }

  if (sessionId) {
    await Session.updateOne(
      { _id: sessionId, userId, revoked: false },
      {
        $set: {
          deviceId: String(deviceId),
          deviceTrustStatus: "verified",
          lastActivity: new Date(),
        },
      },
    );
    await promoteSessionSocketTrust(userId, sessionId, deviceId).catch(() => {});
  }

  await deviceKeyRepository.upsertDeviceKey(userId, {
    deviceId,
    publicKey: dev.publicKey,
    deviceName: dev.deviceName,
    platform: dev.platform,
    trustStatus: "verified",
    trusted: true,
    sessionId: sessionId || dev.sessionId,
  });

  return {
    verified: true,
    deviceId: String(deviceId),
    trustStatus: "verified",
  };
};

export const completeLinkRequest = async (
  userId,
  requestId,
  {
    callerDeviceId = null,
    callerSessionId = null,
    challengeId,
    proofMac,
    challengeNonce = null,
    publicKey = null,
    deviceName = null,
    platform = null,
    keyAlgorithm = null,
    supportedProtocols = null,
    userAgent = "",
  } = {},
) => {
  const reqDoc = await deviceLinkRequestRepository.findByRequestId(requestId);
  if (!reqDoc || String(reqDoc.userId) !== String(userId)) {
    throw new ApiError(StatusCodes.NOT_FOUND, "Device link request not found.");
  }

  if (!callerDeviceId || String(callerDeviceId) !== String(reqDoc.deviceId)) {
    throw new ApiError(
      StatusCodes.FORBIDDEN,
      "Only the requesting device can complete this link request.",
    );
  }

  if (
    reqDoc.sessionId &&
    callerSessionId &&
    String(reqDoc.sessionId) !== String(callerSessionId)
  ) {
    throw new ApiError(
      StatusCodes.FORBIDDEN,
      "Session mismatch for device link completion.",
    );
  }

  if (reqDoc.status === "denied") {
    throw new ApiError(StatusCodes.FORBIDDEN, "This link request was denied.");
  }

  if (new Date() > new Date(reqDoc.expiresAt) || reqDoc.status === "expired") {
    throw new ApiError(StatusCodes.GONE, "This device link request has expired.");
  }

  if (reqDoc.status !== "approved") {
    throw new ApiError(StatusCodes.CONFLICT, "Link request is not approved.");
  }

  if (reqDoc.completedAt) {
    throw new ApiError(StatusCodes.GONE, "This link request has already been completed.");
  }

  if (reqDoc.challengeNonce && challengeNonce) {
    const a = Buffer.from(String(reqDoc.challengeNonce), "utf8");
    const b = Buffer.from(String(challengeNonce), "utf8");
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      throw new ApiError(StatusCodes.FORBIDDEN, "Invalid link verification nonce.");
    }
  } else if (reqDoc.challengeNonce && !challengeNonce && !challengeId) {
    throw new ApiError(StatusCodes.FORBIDDEN, "Cryptographic verification proof is required.");
  }

  const check = verifyAndConsumeDevicePopChallenge({
    challengeId,
    proofMac,
    userId,
    deviceId: callerDeviceId,
    sessionId: callerSessionId,
    purpose: "link_complete",
    requestId,
  });
  if (!check.valid) {
    throw new ApiError(
      StatusCodes.FORBIDDEN,
      "Cryptographic key possession verification failed.",
    );
  }

  const existingDev = await deviceKeyRepository.findDeviceByUserAndId(
    userId,
    callerDeviceId,
  );
  if (
    existingDev &&
    (existingDev.isRevoked || existingDev.trustStatus === "revoked") &&
    existingDev.revokedAt &&
    new Date(reqDoc.createdAt).getTime() <= new Date(existingDev.revokedAt).getTime()
  ) {
    throw new ApiError(
      StatusCodes.FORBIDDEN,
      "Cannot use an approval created prior to device revocation.",
    );
  }

  const completed = await deviceLinkRequestRepository.completeRequestAtomic(
    requestId,
    userId,
    callerDeviceId,
  );
  if (!completed) {
    throw new ApiError(StatusCodes.GONE, "This link request has already been completed.");
  }

  const userKeys = await userKeyRepository.findE2EEStatus(userId);
  const accountEcPublicKey = isEcP256PublicJwk(userKeys?.publicKey)
    ? userKeys.publicKey
    : null;
  const authoritativePubKey =
    accountEcPublicKey ||
    check.verifiedPublicKey ||
    (publicKey && !("d" in publicKey) ? publicKey : null);

  if (!authoritativePubKey) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Device public key is required.");
  }

  const expectedKeyForComparison = accountEcPublicKey || check.verifiedPublicKey;
  if (
    publicKey &&
    expectedKeyForComparison &&
    (publicKey.x !== expectedKeyForComparison.x ||
      publicKey.y !== expectedKeyForComparison.y)
  ) {
    throw new ApiError(
      StatusCodes.FORBIDDEN,
      "Submitted public key does not match the account identity key.",
    );
  }

  const device = await deviceKeyRepository.upsertDeviceKey(userId, {
    deviceId: callerDeviceId,
    publicKey: authoritativePubKey,
    deviceName: deviceName || reqDoc.deviceName || "Linked Device",
    platform: platform || reqDoc.platform || "unknown",
    keyAlgorithm: keyAlgorithm || "ECDH-P256",
    supportedProtocols: supportedProtocols || ["legacy-v2"],
    trustStatus: "verified",
    trusted: true,
    trustedAt: new Date(),
    approvedByDeviceId: reqDoc.approverDeviceId || null,
    approvedLinkRequestId: reqDoc.requestId,
    verificationMethod: "device_link_v2",
    sessionId: callerSessionId || reqDoc.sessionId || null,
    userAgent: userAgent || reqDoc.userAgent || "",
  });

  if (callerSessionId) {
    await Session.updateOne(
      { _id: callerSessionId, userId, revoked: false },
      {
        $set: {
          deviceId: String(callerDeviceId),
          deviceTrustStatus: "verified",
          lastActivity: new Date(),
        },
      },
    );
    await promoteSessionSocketTrust(userId, callerSessionId, callerDeviceId).catch(() => {});
  }

  return {
    verified: true,
    trustStatus: "verified",
    requestId: reqDoc.requestId,
    device,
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
  const currentDevRecord = currentDeviceId
    ? await deviceKeyRepository.findDeviceByUserAndId(userId, currentDeviceId)
    : null;

  return {
    currentDeviceTrustStatus: currentDevRecord
      ? currentDevRecord.trustStatus ||
        (currentDevRecord.isRevoked
          ? "revoked"
          : currentDevRecord.trusted === false
            ? "pending_verification"
            : "verified")
      : null,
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
        trusted: raw ? raw.trusted !== false && !raw.isRevoked && raw.trustStatus !== "pending_verification" : true,
        trustStatus: raw?.trustStatus || "verified",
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
  completeLinkRequest,
  issueDevicePopChallenge,
  verifyDevicePossession,
  cancelLinkRequest,
  listDevices,
  removeDevice,
  expireStaleRequests,
};
