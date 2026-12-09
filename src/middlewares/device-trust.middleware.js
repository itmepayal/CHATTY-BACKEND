import { StatusCodes } from "http-status-codes";
import ApiError from "../shared/errors/api-error.js";
import * as deviceKeyRepository from "../modules/e2ee/repositories/device-key.repository.js";
import * as userKeyRepository from "../modules/users/repositories/user-key.repository.js";

export const extractCleanDeviceId = (raw) => {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === "device-session-fallback") return null;
  return trimmed.slice(0, 128);
};

export const resolveEffectiveDeviceId = (req) => {
  return (
    extractCleanDeviceId(req.deviceId) ||
    extractCleanDeviceId(req.sessionDeviceId) ||
    extractCleanDeviceId(req.headers?.["x-device-id"]) ||
    null
  );
};

/**
 * Enforces that the calling device/session is authoritatively verified & non-revoked
 * before permitting access to protected messaging, E2EE backups/keys, or device management.
 */
export const requireTrustedDevice = async (req, _res, next) => {
  try {
    const userId = req.user?._id || req.user?.id;
    if (!userId) {
      throw new ApiError(StatusCodes.UNAUTHORIZED, "Authentication required.");
    }

    const trustStatus = req.deviceTrustStatus || req.sessionDeviceTrustStatus || null;
    if (trustStatus === "revoked") {
      const err = new ApiError(
        StatusCodes.UNAUTHORIZED,
        "This device was removed from your trusted devices. Sign back in to continue.",
      );
      err.errorCode = "DEVICE_REVOKED";
      throw err;
    }

    if (trustStatus === "pending_verification" || trustStatus === "expired") {
      const err = new ApiError(
        StatusCodes.FORBIDDEN,
        "Device verification required before accessing chats or security keys.",
      );
      err.errorCode = "DEVICE_VERIFICATION_REQUIRED";
      throw err;
    }

    const effectiveDeviceId = resolveEffectiveDeviceId(req);
    if (effectiveDeviceId) {
      const dev = await deviceKeyRepository.findDeviceByUserAndId(
        userId,
        effectiveDeviceId,
      );

      if (dev) {
        if (dev.isRevoked || dev.trustStatus === "revoked") {
          const err = new ApiError(
            StatusCodes.UNAUTHORIZED,
            "This device was removed from your trusted devices. Sign back in to continue.",
          );
          err.errorCode = "DEVICE_REVOKED";
          throw err;
        }
        if (
          dev.trustStatus === "pending_verification" ||
          dev.trustStatus === "expired" ||
          dev.trusted === false
        ) {
          const err = new ApiError(
            StatusCodes.FORBIDDEN,
            "Device verification required before accessing chats or security keys.",
          );
          err.errorCode = "DEVICE_VERIFICATION_REQUIRED";
          throw err;
        }
        req.deviceTrustStatus = "verified";
        return next();
      }

      // No DeviceKey record exists yet for this deviceId: check if account already has keys/devices
      const [verifiedCount, revokedCount, keyStatus] = await Promise.all([
        deviceKeyRepository.countTrustedDevicesForUser(userId),
        deviceKeyRepository.countRevokedDevicesForUser(userId),
        userKeyRepository.findE2EEStatus(userId),
      ]);

      if (
        verifiedCount > 0 ||
        revokedCount > 0 ||
        Boolean(keyStatus?.encryptedPrivateKey)
      ) {
        const err = new ApiError(
          StatusCodes.FORBIDDEN,
          "Device verification required before accessing chats or security keys.",
        );
        err.errorCode = "DEVICE_VERIFICATION_REQUIRED";
        throw err;
      }
    }

    return next();
  } catch (err) {
    return next(err);
  }
};

export default requireTrustedDevice;
