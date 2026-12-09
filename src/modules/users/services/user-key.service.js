/**
 * User Key Service
 * Manages user cryptographic public keys for End-to-End Encryption (E2EE).
 */

import { StatusCodes } from "http-status-codes";
import * as userKeyRepository from "../repositories/user-key.repository.js";
import * as deviceKeyRepository from "../../e2ee/repositories/device-key.repository.js";
import * as groupKeyRepository from "../../groups/repositories/group-key.repository.js";
import ApiError from "../../../shared/errors/api-error.js";
import { isValidObjectId } from "../../../shared/utils/object-id.util.js";
import { isBlocked } from "../../privacy/services/block.service.js";

export const savePublicKey = async (userId, body) => {
  const pk = body?.publicKey;

  const valid =
    pk &&
    pk.kty === "EC" &&
    pk.crv === "P-256" &&
    typeof pk.x === "string" &&
    typeof pk.y === "string" &&
    pk.x.length > 0 &&
    pk.y.length > 0;

  if (!valid)
    throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid public key.");

  const publicKey = { kty: "EC", crv: "P-256", x: pk.x, y: pk.y };

  const existing = await userKeyRepository.findUserWithPublicKey(userId);
  if (!existing) throw new ApiError(StatusCodes.NOT_FOUND, "User not found.");

  const activeDevices = await deviceKeyRepository.findActiveDevicesForUser(userId);
  const requestedDeviceId =
    typeof body.deviceId === "string" && body.deviceId.trim()
      ? body.deviceId.trim().slice(0, 128)
      : null;

  if (requestedDeviceId) {
    const devRecord = await deviceKeyRepository.findDeviceByUserAndId(
      userId,
      requestedDeviceId,
    );
    if (devRecord?.isRevoked) {
      throw new ApiError(
        StatusCodes.FORBIDDEN,
        "Revoked device cannot update public keys.",
      );
    }
  }

  const same =
    existing.publicKey &&
    existing.publicKey.x === publicKey.x &&
    existing.publicKey.y === publicKey.y;

  if (same) {
    if (!existing.encryptedPrivateKey && body.encryptedPrivateKey) {
      await userKeyRepository.updateEncryptedBackup(userId, {
        encryptedPrivateKey: String(body.encryptedPrivateKey),
        backupVersion: body.backupVersion || 1,
      });
    }
    if (requestedDeviceId) {
      await deviceKeyRepository.upsertDeviceKey(userId, {
        deviceId: requestedDeviceId,
        publicKey,
        deviceName: body.deviceName,
      });
    }
    return {
      duplicate: true,
      publicKey: existing.publicKey,
      publicKeyUpdatedAt: existing.publicKeyUpdatedAt || null,
    };
  }

  // Reject silent desync of existing registered devices unless a specific deviceId or syncDevices is given.
  const hasConflictingDevice = (activeDevices || []).some(
    (d) =>
      d.publicKey &&
      (d.publicKey.x !== publicKey.x || d.publicKey.y !== publicKey.y) &&
      (!requestedDeviceId || d.deviceId !== requestedDeviceId),
  );
  if (hasConflictingDevice && body.syncDevices !== true) {
    throw new ApiError(
      StatusCodes.CONFLICT,
      "Active devices exist with a different key. Use /e2ee/devices/rotate or pass syncDevices: true to keep devices in sync.",
    );
  }

  const isReplacing = Boolean(existing.publicKey);

  if (isReplacing) {
    if (body.replace !== true) {
      throw new ApiError(
        StatusCodes.CONFLICT,
        "A key already exists. Replacing it makes old encrypted messages unreadable on new devices.",
      );
    }
    if (!(await existing.isPassword(String(body.password || "")))) {
      throw new ApiError(StatusCodes.UNAUTHORIZED, "Password is incorrect.");
    }
  }

  const updated = await userKeyRepository.updateUserPublicKey(
    userId,
    publicKey,
  );

  if (!updated) throw new ApiError(StatusCodes.NOT_FOUND, "User not found.");

  if (body.encryptedPrivateKey) {
    await userKeyRepository.updateEncryptedBackup(userId, {
      encryptedPrivateKey: String(body.encryptedPrivateKey),
      backupVersion: body.backupVersion || 1,
    });
  }

  if (requestedDeviceId) {
    await deviceKeyRepository.upsertDeviceKey(userId, {
      deviceId: requestedDeviceId,
      publicKey,
      deviceName: body.deviceName,
      incrementVersion: Boolean(activeDevices?.some((d) => d.deviceId === requestedDeviceId)),
    });
  } else if (body.syncDevices === true && Array.isArray(activeDevices)) {
    for (const dev of activeDevices) {
      await deviceKeyRepository.upsertDeviceKey(userId, {
        deviceId: dev.deviceId,
        publicKey,
        deviceName: dev.deviceName,
        incrementVersion: true,
      });
    }
  }

  if (isReplacing) {
    await groupKeyRepository.deleteForUser(userId);
  }

  return {
    duplicate: false,
    publicKey: updated.publicKey,
    publicKeyUpdatedAt: updated.publicKeyUpdatedAt,
  };
};

export const fetchUserPublicKey = async (targetId, viewerId = null) => {
  if (!isValidObjectId(targetId))
    throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid user ID.");

  if (viewerId && String(viewerId) !== String(targetId)) {
    if (await isBlocked(viewerId, targetId)) {
      throw new ApiError(
        StatusCodes.FORBIDDEN,
        "Cannot access encryption key for this user.",
      );
    }
  }

  const user = await userKeyRepository.findPublicKeyByUserId(targetId);
  if (!user) throw new ApiError(StatusCodes.NOT_FOUND, "User not found.");

  if (!user.publicKey)
    throw new ApiError(
      StatusCodes.NOT_FOUND,
      "This user has no encryption key yet.",
    );

  return {
    publicKey: user.publicKey,
    publicKeyUpdatedAt: user.publicKeyUpdatedAt || null,
  };
};

const userKeyService = {
  savePublicKey,
  fetchUserPublicKey,
};

export default userKeyService;
