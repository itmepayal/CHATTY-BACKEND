import crypto from "crypto";
import { StatusCodes } from "http-status-codes";
import ApiError from "../../../shared/errors/api-error.js";
import { isValidObjectId } from "../../../shared/utils/object-id.util.js";
import * as userKeyRepository from "../../users/repositories/user-key.repository.js";
import * as groupKeyRepository from "../../groups/repositories/group-key.repository.js";
import * as deviceKeyRepository from "../repositories/device-key.repository.js";
import * as deviceLinkRepository from "../repositories/device-link.repository.js";
import * as mlsRepository from "../repositories/mls.repository.js";
import Contact from "../../contacts/models/contact.model.js";
import Session from "../../auth/models/session.model.js";
import User from "../../users/models/users.model.js";
import {
  disconnectUserDevice,
  disconnectUserSession,
  emitToChatViewers,
  emitToUserDevice,
  emitToUserSession,
  io,
  promoteSessionSocketTrust,
} from "../../../infrastructure/socket/socket.js";
import * as deviceLinkRequestRepository from "../repositories/device-link-request.repository.js";
import {
  issueDevicePopChallenge,
  verifyAndConsumeDevicePopChallenge,
} from "../utils/device-pop.util.js";
import {
  E2EE_ERROR_MESSAGES,
  E2EE_RESET_CONFIRM_KEYWORD,
  MAX_BATCH_PUBLIC_KEYS,
} from "../constants/e2ee.constants.js";
import * as notificationService from "../../notifications/services/notification.service.js";
import { revokePushEndpointsByDevice } from "../../notifications/services/push-outbox.service.js";
import { trackActivity } from "../../badges/services/achievement-engine.service.js";

export const getStatus = async (userId) => {
  const user = await userKeyRepository.findE2EEStatus(userId);
  if (!user) {
    throw new ApiError(
      StatusCodes.NOT_FOUND,
      E2EE_ERROR_MESSAGES.USER_NOT_FOUND,
    );
  }

  const hasPublicKey = Boolean(user.publicKey);
  const hasBackup = Boolean(user.encryptedPrivateKey);

  return {
    hasPublicKey,
    hasKey: hasPublicKey,
    hasBackup,
    publicKeyUpdatedAt: user.publicKeyUpdatedAt || null,
    backupVersion: hasBackup ? user.e2eeBackupVersion || 1 : null,
    backupUpdatedAt: user.e2eeBackupUpdatedAt || null,
  };
};

export const registerKeys = async (
  userId,
  {
    publicKey,
    encryptedPrivateKey,
    backupVersion = 1,
    deviceId,
    deviceName,
    platform,
    keyAlgorithm,
    supportedProtocols,
    sessionId,
    userAgent,
    callerDeviceId = null,
    callerHeaderDeviceId = null,
    callerSessionDeviceTrustStatus = null,
  },
) => {
  if (
    callerSessionDeviceTrustStatus === "pending_verification" ||
    callerSessionDeviceTrustStatus === "revoked" ||
    callerSessionDeviceTrustStatus === "expired"
  ) {
    const err = new ApiError(
      StatusCodes.FORBIDDEN,
      "Device verification required before registering account keys.",
    );
    err.errorCode = "DEVICE_VERIFICATION_REQUIRED";
    throw err;
  }

  if (callerDeviceId && deviceId && String(callerDeviceId) !== String(deviceId)) {
    throw new ApiError(
      StatusCodes.FORBIDDEN,
      "Device identity mismatch.",
    );
  }

  const existing = await userKeyRepository.findE2EEStatus(userId);
  if (!existing) {
    throw new ApiError(
      StatusCodes.NOT_FOUND,
      E2EE_ERROR_MESSAGES.USER_NOT_FOUND,
    );
  }

  let baseResult = null;

  if (existing.publicKey) {
    const isSameKey =
      existing.publicKey.kty === publicKey.kty &&
      existing.publicKey.crv === publicKey.crv &&
      existing.publicKey.x === publicKey.x &&
      existing.publicKey.y === publicKey.y;

    if (isSameKey) {
      if (!existing.encryptedPrivateKey && encryptedPrivateKey) {
        const updated = await userKeyRepository.updateEncryptedBackup(userId, {
          encryptedPrivateKey,
          backupVersion: backupVersion || 1,
        });

        baseResult = {
          duplicate: false,
          attachedBackup: true,
          hasPublicKey: true,
          hasKey: true,
          hasBackup: true,
          publicKey: existing.publicKey,
          publicKeyUpdatedAt: existing.publicKeyUpdatedAt || null,
          backupVersion: updated.e2eeBackupVersion || 1,
          backupUpdatedAt: updated.e2eeBackupUpdatedAt || null,
        };
      } else {
        baseResult = {
          duplicate: true,
          hasPublicKey: true,
          hasKey: true,
          hasBackup: Boolean(existing.encryptedPrivateKey),
          publicKey: existing.publicKey,
          publicKeyUpdatedAt: existing.publicKeyUpdatedAt || null,
          backupVersion: existing.e2eeBackupVersion || 1,
          backupUpdatedAt: existing.e2eeBackupUpdatedAt || null,
        };
      }
    } else {
      // Different key submitted: strictly reject silent identity replacement
      throw new ApiError(
        StatusCodes.CONFLICT,
        E2EE_ERROR_MESSAGES.KEY_ALREADY_EXISTS,
      );
    }
  } else {
    // Atomic initial registration (concurrency safe)
    const registered = await userKeyRepository.registerInitialKeysAtomic(userId, {
      publicKey: {
        kty: "EC",
        crv: "P-256",
        x: publicKey.x,
        y: publicKey.y,
      },
      encryptedPrivateKey,
      backupVersion: backupVersion || 1,
      deviceId: deviceId || callerDeviceId || null,
      sessionId: sessionId || null,
    });

    if (!registered) {
      // If update returned null, another request registered concurrently
      const refreshed = await userKeyRepository.findE2EEStatus(userId);
      if (refreshed?.publicKey) {
        throw new ApiError(
          StatusCodes.CONFLICT,
          E2EE_ERROR_MESSAGES.KEY_ALREADY_EXISTS,
        );
      }
      throw new ApiError(
        StatusCodes.NOT_FOUND,
        E2EE_ERROR_MESSAGES.USER_NOT_FOUND,
      );
    }

    // Downgrade any other open sessions created before initial key setup (prevents race bypass)
    if (sessionId) {
      await Session.updateMany(
        {
          userId,
          _id: { $ne: sessionId },
          revoked: false,
          ...(deviceId ? { deviceId: { $ne: String(deviceId) } } : {}),
        },
        { $set: { deviceTrustStatus: "pending_verification" } },
      ).catch(() => {});
    }

    baseResult = {
      hasPublicKey: true,
      hasKey: true,
      hasBackup: Boolean(registered.encryptedPrivateKey),
      publicKey: registered.publicKey,
      publicKeyUpdatedAt: registered.publicKeyUpdatedAt,
      backupVersion: registered.e2eeBackupVersion || 1,
      backupUpdatedAt: registered.e2eeBackupUpdatedAt,
    };
  }

  if (deviceId) {
    const device = await registerDevice(userId, {
      deviceId,
      publicKey: {
        kty: "EC",
        crv: "P-256",
        x: publicKey.x,
        y: publicKey.y,
      },
      deviceName,
      platform,
      keyAlgorithm,
      supportedProtocols,
      sessionId,
      userAgent,
      callerSessionDeviceId: callerDeviceId,
      callerHeaderDeviceId,
      callerSessionDeviceTrustStatus,
    });
    return {
      ...baseResult,
      device,
    };
  }

  return baseResult;
};

/**
 * Verifies that a client's public key (and optional deviceId) matches the registered server identity.
 */
export const verifyPublicKey = async (userId, { publicKey, deviceId }) => {
  const existing = await userKeyRepository.findE2EEStatus(userId);
  if (!existing) {
    throw new ApiError(
      StatusCodes.NOT_FOUND,
      E2EE_ERROR_MESSAGES.USER_NOT_FOUND,
    );
  }

  const hasPublicKey = Boolean(existing.publicKey);
  const matchesAccountKey = Boolean(
    existing.publicKey &&
      existing.publicKey.kty === publicKey.kty &&
      existing.publicKey.crv === publicKey.crv &&
      existing.publicKey.x === publicKey.x &&
      existing.publicKey.y === publicKey.y,
  );

  let matchesDeviceKey = null;
  let deviceRevoked = false;
  if (deviceId) {
    const dev = await deviceKeyRepository.findDeviceByUserAndId(userId, deviceId);
    deviceRevoked = Boolean(dev?.isRevoked);
    matchesDeviceKey = Boolean(
      dev &&
        !dev.isRevoked &&
        dev.publicKey &&
        dev.publicKey.kty === publicKey.kty &&
        dev.publicKey.crv === publicKey.crv &&
        dev.publicKey.x === publicKey.x &&
        dev.publicKey.y === publicKey.y,
    );
  }

  const verified = deviceId
    ? matchesAccountKey && matchesDeviceKey === true
    : matchesAccountKey;

  return {
    verified,
    hasPublicKey,
    matchesAccountKey,
    ...(deviceId ? { matchesDeviceKey, deviceRevoked } : {}),
    publicKeyUpdatedAt: existing.publicKeyUpdatedAt || null,
    backupVersion: existing.encryptedPrivateKey ? existing.e2eeBackupVersion || 1 : null,
  };
};

/**
 * Retrieves the encrypted private key backup for the authenticated user.
 */
export const getBackup = async (userId) => {
  const user = await userKeyRepository.findEncryptedBackup(userId);
  if (!user) {
    throw new ApiError(
      StatusCodes.NOT_FOUND,
      E2EE_ERROR_MESSAGES.USER_NOT_FOUND,
    );
  }

  if (!user.encryptedPrivateKey) {
    throw new ApiError(
      StatusCodes.NOT_FOUND,
      E2EE_ERROR_MESSAGES.BACKUP_NOT_FOUND,
    );
  }

  return {
    encryptedPrivateKey: user.encryptedPrivateKey,
    backupVersion: user.e2eeBackupVersion || 1,
    backupUpdatedAt: user.e2eeBackupUpdatedAt || null,
    publicKey: user.publicKey || null,
  };
};

/**
 * Updates the encrypted private key backup without altering the user's public key.
 */
export const updateBackup = async (
  userId,
  { encryptedPrivateKey, backupVersion, expectedVersion, deviceId },
) => {
  const user = await userKeyRepository.findE2EEStatus(userId);
  if (!user) {
    throw new ApiError(
      StatusCodes.NOT_FOUND,
      E2EE_ERROR_MESSAGES.USER_NOT_FOUND,
    );
  }

  if (!user.publicKey) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      E2EE_ERROR_MESSAGES.PUBLIC_KEY_REQUIRED,
    );
  }

  // If deviceId provided, verify it is not revoked
  if (deviceId) {
    const dev = await deviceKeyRepository.findDeviceByUserAndId(
      userId,
      deviceId,
    );
    if (dev?.isRevoked) {
      throw new ApiError(
        StatusCodes.FORBIDDEN,
        "Revoked device cannot update encryption backup.",
      );
    }
  }

  // Prevent stale backup overwrites & concurrent collision
  const currentVersion = user.e2eeBackupVersion || 1;
  if (expectedVersion !== undefined && expectedVersion !== currentVersion) {
    throw new ApiError(
      StatusCodes.CONFLICT,
      `Concurrent backup update detected. Expected version ${expectedVersion}, but current is ${currentVersion}.`,
    );
  }

  if (backupVersion && backupVersion < currentVersion) {
    throw new ApiError(
      StatusCodes.CONFLICT,
      `Cannot overwrite newer backup version ${currentVersion} with older version ${backupVersion}.`,
    );
  }

  const nextVersion =
    backupVersion || (user.e2eeBackupVersion ? user.e2eeBackupVersion + 1 : 1);

  const updated = await userKeyRepository.updateEncryptedBackup(userId, {
    encryptedPrivateKey,
    backupVersion: nextVersion,
  });

  try {
    io.to(String(userId)).emit("e2ee:backup:updated", {
      backupVersion: updated.e2eeBackupVersion,
      backupUpdatedAt: updated.e2eeBackupUpdatedAt,
    });
  } catch (err) {
    console.warn(
      "[e2ee] Failed to emit backup:updated socket event:",
      err?.message,
    );
  }

  trackActivity(userId, "e2ee_backup_configured", 1, { absoluteValue: 1 });

  return {
    hasBackup: true,
    backupVersion: updated.e2eeBackupVersion,
    backupUpdatedAt: updated.e2eeBackupUpdatedAt,
  };
};

/**
 * Explicitly destructive reset operation requiring account password and keyword confirmation.
 */
export const resetKeys = async (userId, { password, confirm }) => {
  if (confirm !== E2EE_RESET_CONFIRM_KEYWORD) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      E2EE_ERROR_MESSAGES.CONFIRMATION_REQUIRED,
    );
  }

  const user = await userKeyRepository.findUserWithPublicKey(userId);
  if (!user) {
    throw new ApiError(
      StatusCodes.NOT_FOUND,
      E2EE_ERROR_MESSAGES.USER_NOT_FOUND,
    );
  }

  const isPasswordValid = await user.isPassword(String(password || ""));
  if (!isPasswordValid) {
    throw new ApiError(
      StatusCodes.UNAUTHORIZED,
      E2EE_ERROR_MESSAGES.PASSWORD_INCORRECT,
    );
  }

  await userKeyRepository.resetE2EEIdentity(userId);

  // Invalidate any registered device keys for this user
  await deviceKeyRepository.deleteDevicesForUser(userId);

  // Invalidate any pending device link sessions for this user
  await deviceLinkRepository.deleteSessionsForUser(userId);

  // Invalidate any wrapped group keys distributed for the previous identity
  await groupKeyRepository.deleteForUser(userId);

  try {
    io.to(String(userId)).emit("e2ee:reset", { reset: true });
  } catch (err) {
    console.warn(
      "[e2ee] Failed to emit e2ee:reset socket event:",
      err?.message,
    );
  }

  return {
    reset: true,
    warning:
      "Historical encrypted messages cannot be decrypted with future keys unless restored from an external backup.",
  };
};

/**
 * Fetches the public key of a specific user.
 */
export const getPublicKey = async (targetId) => {
  if (!isValidObjectId(targetId)) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      E2EE_ERROR_MESSAGES.INVALID_USER_ID,
    );
  }

  const user = await userKeyRepository.findPublicKeyByUserId(targetId);
  if (!user) {
    throw new ApiError(
      StatusCodes.NOT_FOUND,
      E2EE_ERROR_MESSAGES.USER_NOT_FOUND,
    );
  }

  if (!user.publicKey) {
    throw new ApiError(
      StatusCodes.NOT_FOUND,
      E2EE_ERROR_MESSAGES.KEY_NOT_FOUND,
    );
  }

  return {
    userId: String(user._id),
    publicKey: user.publicKey,
    publicKeyUpdatedAt: user.publicKeyUpdatedAt || null,
  };
};

/**
 * Batch lookup of public keys for multiple users.
 */
export const getPublicKeysBatch = async (userIds) => {
  if (!Array.isArray(userIds) || userIds.length === 0) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      E2EE_ERROR_MESSAGES.BATCH_EMPTY,
    );
  }

  const uniqueIds = [...new Set(userIds.map(String))];
  if (uniqueIds.length > MAX_BATCH_PUBLIC_KEYS) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      E2EE_ERROR_MESSAGES.BATCH_LIMIT_EXCEEDED,
    );
  }

  for (const id of uniqueIds) {
    if (!isValidObjectId(id)) {
      throw new ApiError(
        StatusCodes.BAD_REQUEST,
        `${E2EE_ERROR_MESSAGES.INVALID_USER_ID}: ${id}`,
      );
    }
  }

  const users = await userKeyRepository.findPublicKeysBatch(uniqueIds);
  const userMap = new Map(users.map((u) => [String(u._id), u]));

  const publicKeys = {};
  const keys = uniqueIds.map((id) => {
    const user = userMap.get(id);
    const hasKey = Boolean(user?.publicKey);
    if (hasKey) {
      publicKeys[id] = user.publicKey;
    }
    return {
      userId: id,
      hasKey,
      publicKey: user?.publicKey || null,
      publicKeyUpdatedAt: user?.publicKeyUpdatedAt || null,
    };
  });

  return {
    keys,
    publicKeys,
    count: Object.keys(publicKeys).length,
  };
};

/**
 * Registers or updates a device's public key for multi-device E2EE.
 */
export const registerDevice = async (
  userId,
  {
    deviceId,
    publicKey,
    deviceName,
    platform,
    keyAlgorithm,
    signedPreKey,
    oneTimePreKeys,
    supportedProtocols,
    mlsSignatureKey,
    mlsCredentialType,
    mlsCiphersuite,
    sessionId,
    userAgent,
    callerSessionDeviceId = null,
    callerHeaderDeviceId = null,
    callerSessionDeviceTrustStatus = null,
  },
) => {
  if (deviceId === "device-session-fallback") {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      "Static fallback device ID is not permitted.",
    );
  }

  // Reject any accidental private key coordinate ("d") before persistence
  if (publicKey && typeof publicKey === "object" && "d" in publicKey) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      "Private key material must never be uploaded to the server.",
    );
  }

  if (
    callerSessionDeviceId &&
    String(callerSessionDeviceId) !== String(deviceId)
  ) {
    const err = new ApiError(
      StatusCodes.FORBIDDEN,
      "Session device identity mismatch.",
    );
    err.errorCode = "DEVICE_SESSION_MISMATCH";
    throw err;
  }

  if (
    callerHeaderDeviceId &&
    String(callerHeaderDeviceId) !== String(deviceId)
  ) {
    const err = new ApiError(
      StatusCodes.FORBIDDEN,
      "Header device identifier does not match device registration payload.",
    );
    err.errorCode = "DEVICE_ID_MISMATCH";
    throw err;
  }

  const user = await userKeyRepository.findE2EEStatus(userId);
  if (!user) {
    throw new ApiError(
      StatusCodes.NOT_FOUND,
      E2EE_ERROR_MESSAGES.USER_NOT_FOUND,
    );
  }

  // Strictly block pending/revoked/expired sessions from self-registering as trusted
  if (
    callerSessionDeviceTrustStatus === "pending_verification" ||
    callerSessionDeviceTrustStatus === "revoked" ||
    callerSessionDeviceTrustStatus === "expired"
  ) {
    const err = new ApiError(
      StatusCodes.FORBIDDEN,
      "Device verification required. Self-registration of an untrusted device is not permitted.",
    );
    err.errorCode = "DEVICE_VERIFICATION_REQUIRED";
    throw err;
  }

  // Prevent silent re-registration of explicitly revoked devices
  const existing = await deviceKeyRepository.findDeviceByUserAndId(
    userId,
    deviceId,
  );
  if (existing?.isRevoked || existing?.trustStatus === "revoked") {
    throw new ApiError(
      StatusCodes.FORBIDDEN,
      "This device has been revoked and cannot be registered without re-authorization.",
    );
  }

  if (existing?.trustStatus === "pending_verification" || existing?.trusted === false) {
    const err = new ApiError(
      StatusCodes.FORBIDDEN,
      "This device is pending verification and must be approved by a trusted device.",
    );
    err.errorCode = "DEVICE_VERIFICATION_REQUIRED";
    throw err;
  }

  // If this is a brand-new device for an account that ALREADY has verified trusted device(s):
  // Any client identifying with X-Device-Id (or distinct session) CANNOT bypass link-request verification.
  const isExistingVerified =
    Boolean(existing) &&
    !existing.isRevoked &&
    existing.trusted !== false &&
    (!existing.trustStatus || existing.trustStatus === "verified");

  if (!isExistingVerified) {
    const verifiedCount =
      await deviceKeyRepository.countTrustedDevicesForUser(userId);
    if (verifiedCount > 0 && (callerHeaderDeviceId || callerSessionDeviceId)) {
      const err = new ApiError(
        StatusCodes.FORBIDDEN,
        "Second device cannot register itself as trusted without cryptographic verification.",
      );
      err.errorCode = "DEVICE_VERIFICATION_REQUIRED";
      throw err;
    }

    // Atomic initial bootstrap claim so simultaneous requests cannot race past verifiedCount === 0
    if (verifiedCount === 0) {
      const claim = await User.findOneAndUpdate(
        {
          _id: userId,
          $or: [
            { initialTrustedDeviceId: null },
            { initialTrustedDeviceId: { $exists: false } },
            { initialTrustedDeviceId: String(deviceId) },
          ],
        },
        {
          $set: {
            initialTrustedDeviceId: String(deviceId),
            ...(sessionId ? { initialTrustedSessionId: sessionId } : {}),
          },
        },
        { new: true },
      ).select("+initialTrustedDeviceId");

      if (!claim && (callerHeaderDeviceId || callerSessionDeviceId)) {
        const err = new ApiError(
          StatusCodes.FORBIDDEN,
          "Another device is already claimed as the initial trusted device. Complete verification first.",
        );
        err.errorCode = "DEVICE_VERIFICATION_REQUIRED";
        throw err;
      }

      if (sessionId) {
        await Session.updateMany(
          {
            userId,
            _id: { $ne: sessionId },
            revoked: false,
            deviceId: { $ne: String(deviceId) },
          },
          { $set: { deviceTrustStatus: "pending_verification" } },
        ).catch(() => {});
      }
    }
  }

  // Prevent silent identity key replacement on active devices
  if (existing && !existing.isRevoked && existing.publicKey) {
    if (
      existing.publicKey.x !== publicKey.x ||
      existing.publicKey.y !== publicKey.y
    ) {
      throw new ApiError(
        StatusCodes.CONFLICT,
        "Device identity key cannot be replaced for an active device. Revoke the device first or re-link securely.",
      );
    }
  }

  const isBrandNewDevice = !existing;

  const device = await deviceKeyRepository.upsertDeviceKey(userId, {
    deviceId,
    publicKey: {
      kty: "EC",
      crv: "P-256",
      x: publicKey.x,
      y: publicKey.y,
    },
    deviceName,
    platform,
    keyAlgorithm,
    signedPreKey,
    oneTimePreKeys,
    supportedProtocols,
    mlsSignatureKey,
    mlsCredentialType,
    mlsCiphersuite,
    trusted: true,
    trustStatus: "verified",
    verificationMethod: existing?.verificationMethod || "initial_device",
    sessionId,
    userAgent,
  });

  if (sessionId && (callerHeaderDeviceId || callerSessionDeviceId || isBrandNewDevice)) {
    await Session.updateOne(
      { _id: sessionId, userId, revoked: false },
      {
        $set: {
          ...(callerSessionDeviceId || callerHeaderDeviceId ? { deviceId: String(deviceId) } : {}),
          deviceTrustStatus: "verified",
        },
      },
    ).catch(() => {});
    if (callerSessionDeviceId || callerHeaderDeviceId) {
      await promoteSessionSocketTrust(userId, sessionId, deviceId).catch(() => {});
    }
  }

  try {
    io.to(String(userId)).emit("e2ee:device:registered", {
      deviceId: device.deviceId,
      deviceName: device.deviceName,
      platform: device.platform || "unknown",
      publicKey: device.publicKey,
      supportedProtocols: device.supportedProtocols || ["legacy-v2"],
      createdAt: device.createdAt,
    });
    const deviceChangedPayload = {
      userId: String(userId),
      type: "registered",
      deviceId: device.deviceId,
      deviceName: device.deviceName,
      platform: device.platform || "unknown",
    };
    void emitToChatViewers(userId, "e2ee:device:changed", deviceChangedPayload);

    if (isBrandNewDevice) {
      const watchers = await Contact.find({ contactId: userId })
        .select("ownerId")
        .lean()
        .catch(() => []);
      for (const w of watchers) {
        const oid = String(w.ownerId || "");
        if (oid && oid !== String(userId)) {
          io.to(oid).emit("e2ee:device:changed", deviceChangedPayload);
        }
      }
    }
  } catch (err) {
    console.warn(
      "[e2ee] Failed to emit device:registered socket event:",
      err?.message,
    );
  }

  if (isBrandNewDevice) {
    notificationService
      .dispatchNotification({
        recipientId: userId,
        category: "security",
        type: "security_new_device",
        title: "New Encryption Device Added",
        body: `${device.deviceName || device.deviceId} was registered for encrypted messaging.`,
        priority: "high",
        data: {
          deviceId: device.deviceId,
          deviceName: device.deviceName || null,
          platform: device.platform || "unknown",
        },
      })
      .catch(() => {});
  }

  deviceKeyRepository
    .countTrustedDevicesForUser(userId)
    .then((trustedCount) => {
      if (trustedCount > 0) {
        trackActivity(userId, "trusted_devices_count", 1, {
          absoluteValue: trustedCount,
        });
      }
    })
    .catch(() => {});

  return {
    deviceId: device.deviceId,
    deviceName: device.deviceName,
    platform: device.platform || "unknown",
    keyAlgorithm: device.keyAlgorithm || "ECDH-P256",
    signedPreKey: device.signedPreKey || null,
    oneTimePreKeysCount: Array.isArray(device.oneTimePreKeys)
      ? device.oneTimePreKeys.length
      : 0,
    supportedProtocols: device.supportedProtocols || ["legacy-v2"],
    mlsSignatureKey: device.mlsSignatureKey || null,
    mlsCredentialType: device.mlsCredentialType || null,
    mlsCiphersuite: device.mlsCiphersuite || null,
    publicKey: device.publicKey,
    keyVersion: device.keyVersion || 1,
    isRevoked: device.isRevoked,
    revokedAt: device.revokedAt || null,
    lastActiveAt: device.lastActiveAt,
    createdAt: device.createdAt,
  };
};

export const renameDevice = async (userId, deviceId, deviceName) => {
  const cleanName = String(deviceName || "").trim();
  if (!cleanName) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Device name is required.");
  }

  const existing = await deviceKeyRepository.findDeviceByUserAndId(
    userId,
    deviceId,
  );
  if (!existing) {
    throw new ApiError(StatusCodes.NOT_FOUND, "Device not found.");
  }
  if (existing.isRevoked) {
    throw new ApiError(
      StatusCodes.FORBIDDEN,
      "Revoked devices cannot be renamed.",
    );
  }

  const updated = await deviceKeyRepository.renameDeviceByUserAndId(
    userId,
    deviceId,
    cleanName,
  );
  if (!updated) {
    throw new ApiError(StatusCodes.NOT_FOUND, "Device not found.");
  }

  try {
    const payload = {
      userId: String(userId),
      type: "renamed",
      deviceId: updated.deviceId,
      deviceName: updated.deviceName,
      platform: updated.platform || "unknown",
    };
    io.to(String(userId)).emit("e2ee:device:changed", payload);
    void emitToChatViewers(userId, "e2ee:device:changed", payload);
  } catch (err) {
    console.warn(
      "[e2ee] Failed to emit device renamed socket event:",
      err?.message,
    );
  }

  return {
    deviceId: updated.deviceId,
    deviceName: updated.deviceName,
    platform: updated.platform || "unknown",
    keyVersion: updated.keyVersion || 1,
    isRevoked: Boolean(updated.isRevoked),
    lastActiveAt: updated.lastActiveAt,
    createdAt: updated.createdAt,
  };
};

/**
 * Updates last active timestamp for an existing device.
 */
export const heartbeatDevice = async (userId, deviceId) => {
  if (!deviceId || deviceId === "device-session-fallback") {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Valid device ID is required.");
  }

  const result = await deviceKeyRepository.updateDeviceActivity(
    userId,
    deviceId,
  );
  if (!result || result.matchedCount === 0) {
    const existing = await deviceKeyRepository.findDeviceByUserAndId(
      userId,
      deviceId,
    );
    if (existing?.isRevoked) {
      throw new ApiError(StatusCodes.FORBIDDEN, "Device is revoked.");
    }
    return { active: false, registered: false, deviceId };
  }

  return { active: true, registered: true, deviceId, lastActiveAt: new Date() };
};

/**
 * Retrieves registered devices for the authenticated user.
 * Supports filtering active devices only (default) or including revoked devices.
 */
export const getDevices = async (userId, { includeRevoked = false } = {}) => {
  const devices = includeRevoked
    ? await deviceKeyRepository.findAllDevicesForUser(userId)
    : await deviceKeyRepository.findActiveDevicesForUser(userId);

  return {
    devices: devices.map((d) => ({
      deviceId: d.deviceId,
      deviceName: d.deviceName,
      platform: d.platform || "unknown",
      keyAlgorithm: d.keyAlgorithm || "ECDH-P256",
      supportedProtocols: d.supportedProtocols || ["legacy-v2"],
      mlsSignatureKey: d.mlsSignatureKey || null,
      mlsCredentialType: d.mlsCredentialType || null,
      mlsCiphersuite: d.mlsCiphersuite || null,
      publicKey: d.publicKey,
      keyVersion: d.keyVersion || 1,
      isRevoked: Boolean(d.isRevoked),
      revokedAt: d.revokedAt || null,
      lastActiveAt: d.lastActiveAt,
      createdAt: d.createdAt,
    })),
  };
};

/**
 * Revokes a device so it is no longer included in message key envelope wrapping.
 * Emits real-time notification to the user's active devices.
 */
export const revokeDevice = async (
  userId,
  deviceId,
  { callerSessionId = null, callerDeviceId = null } = {},
) => {
  const existing = await deviceKeyRepository.findDeviceByUserAndId(
    userId,
    deviceId,
  );
  if (!existing) {
    throw new ApiError(StatusCodes.NOT_FOUND, "Device not found.");
  }

  const updated = await deviceKeyRepository.revokeDevice(userId, deviceId);
  if (!updated) {
    throw new ApiError(StatusCodes.NOT_FOUND, "Device not found.");
  }

  // Expire any pending link requests for this device immediately
  await deviceLinkRequestRepository
    .expirePendingRequestsForDevice(userId, deviceId)
    .catch(() => {});

  const now = new Date();
  let sessionRevoked = false;

  // Revoke ALL login sessions explicitly bound to this deviceId
  try {
    const devSessRes = await Session.updateMany(
      { userId, deviceId: String(deviceId), revoked: false },
      { $set: { revoked: true, revokedAt: now, deviceTrustStatus: "revoked" } },
    );
    if (devSessRes?.modifiedCount > 0) {
      sessionRevoked = true;
    }
  } catch {
    // non-fatal
  }

  // Also revoke existing.sessionId if distinct from caller (or explicit self-revocation)
  const isSelfRevoke = Boolean(
    callerDeviceId && String(callerDeviceId) === String(deviceId),
  );
  const shouldRevokeRecordedSession =
    existing.sessionId &&
    (!callerSessionId ||
      String(existing.sessionId) !== String(callerSessionId) ||
      isSelfRevoke);

  if (shouldRevokeRecordedSession) {
    try {
      const sessRes = await Session.updateOne(
        { _id: existing.sessionId, userId, revoked: false },
        { $set: { revoked: true, revokedAt: now, deviceTrustStatus: "revoked" } },
      );
      if (sessRes?.modifiedCount) sessionRevoked = true;
      await emitToUserSession(userId, existing.sessionId, "session:revoked", {
        sessionId: String(existing.sessionId),
      });
    } catch {
      // non-fatal
    }
  }

  // Notify device sockets BEFORE disconnecting them
  try {
    await emitToUserDevice(userId, updated.deviceId, "device:revoked", {
      deviceId: updated.deviceId,
      id: updated.deviceId,
      revokedAt: updated.revokedAt || now,
    });
  } catch {}

  // Disconnect all sockets for this device immediately
  await disconnectUserDevice(userId, updated.deviceId).catch(() => {});
  if (shouldRevokeRecordedSession) {
    await disconnectUserSession(userId, existing.sessionId).catch(() => {});
  }

  // Immediately revoke unused MLS KeyPackages & push endpoints for this device.
  await Promise.all([
    mlsRepository.revokeKeyPackagesForDevice(userId, deviceId).catch(() => {}),
    revokePushEndpointsByDevice(userId, updated.deviceId, "device_revoked").catch(() => {}),
  ]);

  try {
    io.to(String(userId)).emit("e2ee:device:revoked", {
      deviceId: updated.deviceId,
      revokedAt: updated.lastActiveAt || new Date(),
    });
    io.to(String(userId)).emit("device:revoked", {
      deviceId: updated.deviceId,
      id: updated.deviceId,
      revokedAt: updated.lastActiveAt || new Date(),
    });
    void emitToChatViewers(userId, "e2ee:device:changed", {
      userId: String(userId),
      type: "revoked",
      deviceId: updated.deviceId,
    });
  } catch (err) {
    console.warn(
      "[e2ee] Failed to emit device:revoked socket event:",
      err?.message,
    );
  }

  notificationService
    .dispatchNotification({
      recipientId: userId,
      category: "security",
      type: "security_device_unlinked",
      title: "Device Unlinked",
      body: `Device ${updated.deviceName || updated.deviceId} was revoked`,
      priority: "high",
      data: { deviceId: updated.deviceId },
    })
    .catch(() => {});

  const remainingDevices = await deviceKeyRepository
    .findTrustedDevicesForUser(userId)
    .catch(() => []);

  return {
    revoked: true,
    id: updated.deviceId,
    deviceId: updated.deviceId,
    sessionRevoked,
    needsKeyRotation: remainingDevices.length > 0,
  };
};

/**
 * Rotates an active device's public key securely.
 */
export const rotateDeviceKey = async (
  userId,
  { deviceId, newPublicKey, deviceName },
) => {
  if (!deviceId || deviceId === "device-session-fallback") {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Valid device ID is required.");
  }

  const existing = await deviceKeyRepository.findDeviceByUserAndId(
    userId,
    deviceId,
  );
  if (!existing) {
    throw new ApiError(StatusCodes.NOT_FOUND, "Device not found.");
  }
  if (existing.isRevoked) {
    throw new ApiError(
      StatusCodes.FORBIDDEN,
      "Cannot rotate keys for a revoked device.",
    );
  }

  const updated = await deviceKeyRepository.upsertDeviceKey(userId, {
    deviceId,
    publicKey: {
      kty: "EC",
      crv: "P-256",
      x: newPublicKey.x,
      y: newPublicKey.y,
    },
    deviceName: deviceName || existing.deviceName,
    incrementVersion: true,
  });

  const nextVersion = updated.keyVersion || (existing.keyVersion || 1) + 1;

  try {
    io.to(String(userId)).emit("e2ee:device:rotated", {
      deviceId: updated.deviceId,
      publicKey: updated.publicKey,
      keyVersion: nextVersion,
      rotatedAt: updated.lastActiveAt,
    });
    void emitToChatViewers(userId, "e2ee:device:changed", {
      userId: String(userId),
      type: "rotated",
      deviceId: updated.deviceId,
      keyVersion: nextVersion,
    });
  } catch (err) {
    console.warn(
      "[e2ee] Failed to emit device:rotated socket event:",
      err?.message,
    );
  }

  return {
    rotated: true,
    deviceId: updated.deviceId,
    deviceName: updated.deviceName,
    publicKey: updated.publicKey,
    keyVersion: nextVersion,
    lastActiveAt: updated.lastActiveAt,
  };
};

/**
 * Batch lookup of active device public keys for an array of userIds.
 * Supports multi-device envelopes: returns all active devices per user.
 * If a user has no device keys registered yet, includes fallback to primary account publicKey.
 */
export const getDevicesPublicKeys = async (userIds) => {
  if (!Array.isArray(userIds) || userIds.length === 0) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      E2EE_ERROR_MESSAGES.BATCH_EMPTY,
    );
  }

  const uniqueIds = [...new Set(userIds.map(String))];
  if (uniqueIds.length > MAX_BATCH_PUBLIC_KEYS) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      E2EE_ERROR_MESSAGES.BATCH_LIMIT_EXCEEDED,
    );
  }

  for (const id of uniqueIds) {
    if (!isValidObjectId(id)) {
      throw new ApiError(
        StatusCodes.BAD_REQUEST,
        `${E2EE_ERROR_MESSAGES.INVALID_USER_ID}: ${id}`,
      );
    }
  }

  const [activeDevices, primaryUsers] = await Promise.all([
    deviceKeyRepository.findActiveDevicesForUsers(uniqueIds),
    userKeyRepository.findPublicKeysBatch(uniqueIds),
  ]);

  const primaryUserMap = new Map(primaryUsers.map((u) => [String(u._id), u]));
  const userDevices = {};

  for (const uid of uniqueIds) {
    userDevices[uid] = [];
  }

  for (const device of activeDevices) {
    const uid = String(device.userId);
    if (userDevices[uid]) {
      userDevices[uid].push({
        deviceId: device.deviceId,
        deviceName: device.deviceName,
        publicKey: device.publicKey,
        keyVersion: device.keyVersion || 1,
      });
    }
  }

  // Fallback: If a user has no device keys registered, but has a primary publicKey,
  // provide a default device entry ("default") so sender wraps key for primary key
  for (const uid of uniqueIds) {
    if (userDevices[uid].length === 0) {
      const primaryUser = primaryUserMap.get(uid);
      if (primaryUser?.publicKey) {
        userDevices[uid].push({
          deviceId: "default",
          deviceName: "Primary Device",
          publicKey: primaryUser.publicKey,
          keyVersion: 1,
        });
      }
    }
  }

  const allDevices = [];
  for (const [userId, devices] of Object.entries(userDevices)) {
    for (const d of devices) {
      allDevices.push({
        userId,
        deviceId: d.deviceId,
        deviceName: d.deviceName,
        publicKey: d.publicKey,
        keyVersion: d.keyVersion || 1,
      });
    }
  }

  return {
    devices: allDevices,
    userDevices,
    count: allDevices.length,
  };
};

const generatePin = () => {
  return String(crypto.randomInt(100000, 1000000));
};

/**
 * Initiates a device linking session for a new device.
 */
export const requestDeviceLink = async (
  userId,
  { ephemeralPublicKey, deviceId, deviceName },
) => {
  if (!deviceId || deviceId === "device-session-fallback") {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      "Static fallback device ID is not permitted.",
    );
  }

  const user = await userKeyRepository.findE2EEStatus(userId);
  if (!user) {
    throw new ApiError(
      StatusCodes.NOT_FOUND,
      E2EE_ERROR_MESSAGES.USER_NOT_FOUND,
    );
  }

  const linkSessionId = crypto.randomUUID();
  const linkingPin = generatePin();
  const expiresAt = new Date(Date.now() + 10 * 60 * 1000); // 10 minutes (TTL)

  await deviceLinkRepository.createLinkSession({
    userId,
    linkSessionId,
    linkingPin,
    ephemeralPublicKey,
    newDeviceId: deviceId,
    newDeviceName: deviceName || "New Device",
    expiresAt,
  });

  console.log("[e2ee:device-link:create]", {
    linkSessionId,
    status: "pending",
    expiresAt: expiresAt.toISOString(),
  });

  try {
    io.to(String(userId)).emit("e2ee:device-link:requested", {
      linkSessionId,
      linkingPin,
      newDeviceId: deviceId,
      newDeviceName: deviceName || "New Device",
      expiresAt,
    });
  } catch (err) {
    console.warn(
      "[e2ee] Failed to emit device-link:requested socket event:",
      err?.message,
    );
  }

  notificationService
    .dispatchNotification({
      recipientId: userId,
      allowSelf: true,
      category: "security",
      type: "security_device_link_requested",
      title: "Device Approval Request",
      body: `${deviceName || "A new device"} requested permission to link to your account.`,
      priority: "high",
      dedupKey: `dev_link_req_${linkSessionId}`,
      data: {
        linkSessionId,
        newDeviceId: deviceId,
        newDeviceName: deviceName || "New Device",
      },
    })
    .catch(() => {});

  return {
    linkSessionId,
    linkingPin,
    expiresAt,
  };
};

/**
 * Checks the status of a pending device linking session.
 */
export const getDeviceLinkStatus = async (userId, linkSessionId) => {
  const session = await deviceLinkRepository.findLinkSessionById(linkSessionId);
  if (!session || String(session.userId) !== String(userId)) {
    throw new ApiError(
      StatusCodes.NOT_FOUND,
      "Device linking session not found or unauthorized.",
    );
  }

  if (new Date() > new Date(session.expiresAt)) {
    return { status: "expired" };
  }

  if (session.status === "approved" && session.encryptedPayload) {
    return {
      status: "approved",
      encryptedPayload: session.encryptedPayload,
      approverDeviceId: session.approverDeviceId,
    };
  }

  return {
    status: session.status,
    linkingPin: session.linkingPin,
    expiresAt: session.expiresAt,
  };
};

/**
 * Looks up a pending device link session by linking PIN for the authenticated user.
 */
export const lookupPendingLinkSession = async (userId, linkingPin) => {
  const cleanPin = String(linkingPin || "")
    .trim()
    .replace(/[\s-]+/g, "");
  const now = new Date();

  console.log("[e2ee:device-link:lookup]", {
    status: "requested",
  });

  if (!cleanPin || cleanPin.length !== 6 || !/^\d{6}$/.test(cleanPin)) {
    console.log("[e2ee:device-link:lookup]", {
      status: "invalid_format",
    });
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      "Invalid linking code. Please enter a valid 6-digit code.",
    );
  }

  const session = await deviceLinkRepository.findSessionByPin(userId, cleanPin);

  if (!session) {
    console.log("[e2ee:device-link:lookup]", {
      status: "not_found",
    });
    throw new ApiError(
      StatusCodes.NOT_FOUND,
      "Invalid linking code. Pending session not found.",
    );
  }

  console.log("[e2ee:device-link:lookup]", {
    linkSessionId: session.linkSessionId,
    status: session.status,
  });

  if (now > new Date(session.expiresAt) || session.status === "expired") {
    console.log("[e2ee:device-link:lookup]", {
      linkSessionId: session.linkSessionId,
      status: "expired",
    });
    throw new ApiError(
      StatusCodes.GONE,
      "This device linking session has expired.",
    );
  }

  if (session.status === "cancelled") {
    console.log("[e2ee:device-link:lookup]", {
      linkSessionId: session.linkSessionId,
      status: "cancelled",
    });
    throw new ApiError(
      StatusCodes.GONE,
      "This device linking session was cancelled.",
    );
  }

  if (session.status === "approved") {
    console.log("[e2ee:device-link:lookup]", {
      linkSessionId: session.linkSessionId,
      status: "already_approved",
    });
    throw new ApiError(
      StatusCodes.CONFLICT,
      "Device linking session already used.",
    );
  }

  if (session.status !== "pending") {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      "This device linking session is no longer active.",
    );
  }

  try {
    io.to(String(userId)).emit("e2ee:device-link:connecting", {
      linkSessionId: session.linkSessionId,
      newDeviceId: session.newDeviceId,
      newDeviceName: session.newDeviceName,
    });
  } catch (err) {
    console.warn(
      "[e2ee] Failed to emit device-link:connecting socket event:",
      err?.message,
    );
  }

  return {
    linkSessionId: session.linkSessionId,
    linkingPin: session.linkingPin,
    ephemeralPublicKey: session.ephemeralPublicKey,
    newDeviceId: session.newDeviceId,
    newDeviceName: session.newDeviceName,
    expiresAt: session.expiresAt,
  };
};

/**
 * Approves a device linking session from an existing trusted device.
 */
export const approveDeviceLink = async (
  userId,
  { linkSessionId, linkingPin, encryptedPayload, approverDeviceId },
) => {
  const now = new Date();
  const cleanPin = linkingPin
    ? String(linkingPin)
        .trim()
        .replace(/[\s-]+/g, "")
    : undefined;

  console.log("[e2ee:device-link:approve]", {
    linkSessionId: linkSessionId || null,
    status: "requested",
  });

  let session = null;
  if (linkSessionId) {
    session = await deviceLinkRepository.findLinkSessionById(linkSessionId);
  } else if (cleanPin) {
    session = await deviceLinkRepository.findSessionByPin(userId, cleanPin);
  }

  if (!session) {
    console.log("[e2ee:device-link:approve]", {
      linkSessionId: linkSessionId || null,
      status: "not_found",
    });
    throw new ApiError(
      StatusCodes.NOT_FOUND,
      "Invalid linking code. Device linking session not found.",
    );
  }

  console.log("[e2ee:device-link:approve]", {
    linkSessionId: session.linkSessionId,
    status: session.status,
  });

  if (String(session.userId) !== String(userId)) {
    console.log("[e2ee:device-link:approve]", {
      linkSessionId: session.linkSessionId,
      status: "forbidden",
    });
    throw new ApiError(
      StatusCodes.FORBIDDEN,
      "Unauthorized device link approval.",
    );
  }

  if (now > new Date(session.expiresAt) || session.status === "expired") {
    console.log("[e2ee:device-link:approve]", {
      linkSessionId: session.linkSessionId,
      status: "expired",
    });
    throw new ApiError(
      StatusCodes.GONE,
      "This device linking session has expired.",
    );
  }

  if (session.status === "cancelled") {
    console.log("[e2ee:device-link:approve]", {
      linkSessionId: session.linkSessionId,
      status: "cancelled",
    });
    throw new ApiError(
      StatusCodes.GONE,
      "This device linking session was cancelled.",
    );
  }

  if (session.status === "approved") {
    // Idempotent retry: if already approved by this approver or payload already set
    console.log("[e2ee:device-link:approve]", {
      linkSessionId: session.linkSessionId,
      status: "already_approved",
    });
    if (
      session.approverDeviceId === approverDeviceId ||
      (!session.approverDeviceId && session.encryptedPayload)
    ) {
      return {
        success: true,
        linkSessionId: session.linkSessionId,
        newDeviceId: session.newDeviceId,
        alreadyApproved: true,
      };
    }
    throw new ApiError(
      StatusCodes.CONFLICT,
      "Device linking session already used.",
    );
  }

  if (session.status !== "pending") {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      "Device linking session is no longer pending.",
    );
  }

  await deviceLinkRepository.approveLinkSession(session.linkSessionId, {
    encryptedPayload,
    approverDeviceId,
  });

  console.log("[e2ee:device-link:approve]", {
    linkSessionId: session.linkSessionId,
    status: "approved",
  });

  try {
    io.to(String(userId)).emit("e2ee:device-link:approved", {
      linkSessionId: session.linkSessionId,
      encryptedPayload,
      approverDeviceId,
      newDeviceId: session.newDeviceId,
    });
    io.to(String(userId)).emit("e2ee:device-link:completed", {
      deviceId: session.newDeviceId,
      deviceName: session.newDeviceName,
      approverDeviceId,
    });
  } catch (err) {
    console.warn(
      "[e2ee] Failed to emit device-link:approved socket event:",
      err?.message,
    );
  }

  notificationService
    .dispatchNotification({
      recipientId: userId,
      category: "security",
      type: "security_device_linked",
      title: "New E2EE Device Linked",
      body: `Device ${session.newDeviceName || session.newDeviceId} was linked`,
      priority: "critical",
      data: {
        deviceId: session.newDeviceId,
        deviceName: session.newDeviceName,
      },
    })
    .catch(() => {});

  return {
    success: true,
    linkSessionId: session.linkSessionId,
    newDeviceId: session.newDeviceId,
  };
};

/**
 * Cancels an active or pending device linking session.
 */
export const cancelDeviceLinkSession = async (userId, linkSessionId) => {
  const session = await deviceLinkRepository.findLinkSessionById(linkSessionId);
  if (!session || String(session.userId) !== String(userId)) {
    throw new ApiError(
      StatusCodes.NOT_FOUND,
      "Device linking session not found or unauthorized.",
    );
  }

  await deviceLinkRepository.cancelSession(linkSessionId, userId);

  try {
    io.to(String(userId)).emit("e2ee:device-link:cancelled", {
      linkSessionId,
    });
  } catch (err) {
    console.warn(
      "[e2ee] Failed to emit device-link:cancelled socket event:",
      err?.message,
    );
  }

  return {
    cancelled: true,
    linkSessionId,
  };
};

export const beginRecoveryVerification = async (
  userId,
  { deviceId, sessionId = null } = {},
) => {
  if (!deviceId || deviceId === "device-session-fallback") {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Valid device ID is required.");
  }

  const user = await userKeyRepository.findEncryptedBackup(userId);
  if (!user) {
    throw new ApiError(StatusCodes.NOT_FOUND, E2EE_ERROR_MESSAGES.USER_NOT_FOUND);
  }
  if (!user.encryptedPrivateKey || !user.publicKey) {
    throw new ApiError(
      StatusCodes.NOT_FOUND,
      E2EE_ERROR_MESSAGES.BACKUP_NOT_FOUND,
    );
  }

  const existingDev = await deviceKeyRepository.findDeviceByUserAndId(
    userId,
    deviceId,
  );
  if (existingDev && (existingDev.isRevoked || existingDev.trustStatus === "revoked")) {
    const trustedOthers = await deviceKeyRepository.countTrustedDevicesForUser(userId);
    if (trustedOthers > 0) {
      const err = new ApiError(
        StatusCodes.FORBIDDEN,
        "This device was revoked. Request approval from one of your other trusted devices.",
      );
      err.errorCode = "DEVICE_REVOKED";
      throw err;
    }
  }

  const challenge = issueDevicePopChallenge({
    userId,
    deviceId,
    sessionId,
    purpose: "recovery",
    expectedPublicKey: user.publicKey,
  });

  return {
    ...challenge,
    encryptedPrivateKey: user.encryptedPrivateKey,
    backupVersion: user.e2eeBackupVersion || 1,
    publicKey: user.publicKey,
  };
};

export const completeRecoveryVerification = async (
  userId,
  {
    deviceId,
    sessionId = null,
    challengeId,
    proofMac,
    publicKey = null,
    deviceName = null,
    platform = "unknown",
    userAgent = "",
  } = {},
) => {
  if (!deviceId || deviceId === "device-session-fallback") {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Valid device ID is required.");
  }

  const user = await userKeyRepository.findE2EEStatus(userId);
  if (!user || !user.publicKey) {
    throw new ApiError(StatusCodes.NOT_FOUND, E2EE_ERROR_MESSAGES.KEY_NOT_FOUND);
  }

  if (
    publicKey &&
    (publicKey.x !== user.publicKey.x || publicKey.y !== user.publicKey.y)
  ) {
    throw new ApiError(
      StatusCodes.FORBIDDEN,
      "Recovered key does not match account public key.",
    );
  }

  const check = verifyAndConsumeDevicePopChallenge({
    challengeId,
    proofMac,
    userId,
    deviceId,
    sessionId,
    purpose: "recovery",
  });
  if (!check.valid) {
    throw new ApiError(
      StatusCodes.FORBIDDEN,
      "Recovery cryptographic proof-of-possession verification failed.",
    );
  }

  const device = await deviceKeyRepository.upsertDeviceKey(userId, {
    deviceId,
    publicKey: user.publicKey,
    deviceName: deviceName || "Recovered Device",
    platform: platform || "unknown",
    trusted: true,
    trustStatus: "verified",
    trustedAt: new Date(),
    verificationMethod: "recovery_key",
    sessionId,
    userAgent,
  });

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

  return {
    verified: true,
    trustStatus: "verified",
    device,
  };
};

const e2eeService = {
  getStatus,
  registerKeys,
  verifyPublicKey,
  getBackup,
  updateBackup,
  resetKeys,
  getPublicKey,
  getPublicKeysBatch,
  registerDevice,
  heartbeatDevice,
  getDevices,
  revokeDevice,
  renameDevice,
  rotateDeviceKey,
  getDevicesPublicKeys,
  beginRecoveryVerification,
  completeRecoveryVerification,
  requestDeviceLink,
  getDeviceLinkStatus,
  lookupPendingLinkSession,
  approveDeviceLink,
  cancelDeviceLinkSession,
};

export default e2eeService;
