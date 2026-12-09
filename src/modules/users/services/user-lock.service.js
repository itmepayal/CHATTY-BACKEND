import { StatusCodes } from "http-status-codes";
import ApiError from "../../../shared/errors/api-error.js";
import * as userRepository from "../repositories/user.repository.js";
import {
  generateUnlockToken,
  verifyUnlockToken,
  verifyPinHash,
  hashPin,
  UNLOCK_TOKEN_EXPIRY_SECONDS,
} from "../utils/lock-token.util.js";
import { refreshPrivacy } from "../../../infrastructure/socket/socket.js";

const getLockoutCooldownSeconds = (attempts) => {
  if (attempts >= 7) return 300;
  if (attempts >= 6) return 60;
  if (attempts >= 5) return 30;
  return 0;
};

const findDeviceEntry = (user, deviceId) => {
  if (!deviceId || !Array.isArray(user?.deviceAppLocks)) return null;
  return (
    user.deviceAppLocks.find((d) => d?.deviceId === String(deviceId)) || null
  );
};

const toPlainDeviceList = (list) =>
  Array.isArray(list)
    ? list.map((d) =>
        d && typeof d.toObject === "function" ? d.toObject() : { ...d },
      )
    : [];

const buildLockoutError = (remainingSeconds, msgPrefix) => {
  const err = new ApiError(
    StatusCodes.TOO_MANY_REQUESTS,
    `${msgPrefix} ${remainingSeconds} seconds.`,
  );
  err.code = "LOCKED_OUT";
  err.lockoutUntil = new Date(Date.now() + remainingSeconds * 1000);
  err.remainingSeconds = remainingSeconds;
  return err;
};

export const verifyLockPin = async ({
  userId,
  pin,
  chatId,
  scope,
  sessionId,
  deviceId = null,
  ip = "unknown",
}) => {
  if (typeof pin !== "string") {
    throw new ApiError(StatusCodes.BAD_REQUEST, "PIN must be a string.");
  }

  const user = await userRepository
    .findById(userId)
    .select(
      "+appLockPinHash +chatLockPinHash +lockFailedAttempts +lockoutUntil +lockEpoch +chatLockFailedAttempts +chatLockoutUntil +chatLockEpoch +deviceAppLocks",
    );

  if (!user) {
    throw new ApiError(StatusCodes.NOT_FOUND, "User not found.");
  }

  const targetScope = scope || (chatId ? String(chatId) : "app");
  // Chat Lock is account scoped and intentionally independent from device App Lock.
  if (targetScope !== "app") {
    if (targetScope === "chat" || !chatId || String(chatId) !== String(targetScope)) {
      throw new ApiError(StatusCodes.BAD_REQUEST, "A conversation ID is required to verify Chat Lock.");
    }
    const chatHash = user.chatLockPinHash || user.appLockPinHash; // legacy accounts remain unlockable
    if (!chatHash) {
      throw new ApiError(StatusCodes.BAD_REQUEST, "Chat Lock PIN is not configured.");
    }
    if (user.chatLockoutUntil && user.chatLockoutUntil > new Date()) {
      const remaining = Math.max(1, Math.ceil((user.chatLockoutUntil.getTime() - Date.now()) / 1000));
      throw buildLockoutError(remaining, "Too many failed attempts. Locked for");
    }
    const matches = await verifyPinHash(pin, chatHash);
    if (!matches) {
      const attempts = (user.chatLockFailedAttempts || 0) + 1;
      const cooldown = getLockoutCooldownSeconds(attempts);
      await userRepository.findByIdAndUpdate(userId, {
        chatLockFailedAttempts: attempts,
        chatLockoutUntil: cooldown ? new Date(Date.now() + cooldown * 1000) : null,
      });
      if (cooldown) throw buildLockoutError(cooldown, "Too many failed attempts. Locked for");
      throw new ApiError(StatusCodes.UNAUTHORIZED, "Incorrect Chat Lock PIN.", {
        remainingAttempts: Math.max(0, 5 - attempts),
      });
    }
    await userRepository.findByIdAndUpdate(userId, {
      chatLockFailedAttempts: 0,
      chatLockoutUntil: null,
    });
    return {
      unlockToken: generateUnlockToken({
        userId, sessionId, scope: targetScope, lockEpoch: user.chatLockEpoch || 0,
      }),
      scope: targetScope,
      expiresIn: UNLOCK_TOKEN_EXPIRY_SECONDS,
    };
  }
  const cleanDeviceId =
    typeof deviceId === "string" && deviceId.trim() ? deviceId.trim() : null;
  const deviceEntry = findDeviceEntry(user, cleanDeviceId);

  const useDeviceRecord = Boolean(
    cleanDeviceId &&
    (targetScope === "app" || (deviceEntry?.enabled && deviceEntry?.pinHash)),
  );

  if (useDeviceRecord) {
    if (!deviceEntry || !deviceEntry.enabled || !deviceEntry.pinHash) {
      throw new ApiError(
        StatusCodes.BAD_REQUEST,
        "App Lock PIN is not configured on this device.",
      );
    }

    if (deviceEntry.lockoutUntil && deviceEntry.lockoutUntil > new Date()) {
      const remainingSeconds = Math.max(
        1,
        Math.ceil(
          (new Date(deviceEntry.lockoutUntil).getTime() - Date.now()) / 1000,
        ),
      );
      throw buildLockoutError(remainingSeconds, "App is locked. Try again in");
    }

    const isMatch = await verifyPinHash(pin, deviceEntry.pinHash);
    if (!isMatch) {
      const newAttempts = (deviceEntry.lockFailedAttempts || 0) + 1;
      const cooldown = getLockoutCooldownSeconds(newAttempts);
      const lockoutUntil =
        cooldown > 0 ? new Date(Date.now() + cooldown * 1000) : null;

      const plainList = toPlainDeviceList(user.deviceAppLocks);
      const targetIdx = plainList.findIndex(
        (d) => d?.deviceId === cleanDeviceId,
      );
      if (targetIdx >= 0) {
        plainList[targetIdx] = {
          ...plainList[targetIdx],
          lockFailedAttempts: newAttempts,
          lockoutUntil,
          updatedAt: new Date(),
        };
      }

      await userRepository.findByIdAndUpdate(userId, {
        deviceAppLocks: plainList,
      });

      console.warn(
        `[lock:verify] Failed device PIN attempt for user ${userId} from IP ${ip} (attempt ${newAttempts})`,
      );

      if (cooldown > 0) {
        throw buildLockoutError(
          cooldown,
          "Too many failed attempts. Locked for",
        );
      }

      const remainingAttempts = Math.max(0, 5 - newAttempts);
      throw new ApiError(StatusCodes.UNAUTHORIZED, "Incorrect PIN.", {
        remainingAttempts,
      });
    }

    const plainList = toPlainDeviceList(user.deviceAppLocks);
    const targetIdx = plainList.findIndex((d) => d?.deviceId === cleanDeviceId);
    if (targetIdx >= 0) {
      plainList[targetIdx] = {
        ...plainList[targetIdx],
        lockFailedAttempts: 0,
        lockoutUntil: null,
        updatedAt: new Date(),
      };
    }
    await userRepository.findByIdAndUpdate(userId, {
      deviceAppLocks: plainList,
    });

    const unlockToken = generateUnlockToken({
      userId,
      sessionId,
      deviceId: cleanDeviceId,
      scope: targetScope,
      lockEpoch: deviceEntry.lockEpoch || 0,
    });

    return {
      unlockToken,
      scope: targetScope,
      deviceId: cleanDeviceId,
      expiresIn: UNLOCK_TOKEN_EXPIRY_SECONDS,
    };
  }

  if (user.lockoutUntil && user.lockoutUntil > new Date()) {
    const remainingSeconds = Math.max(
      1,
      Math.ceil((user.lockoutUntil.getTime() - Date.now()) / 1000),
    );
    throw buildLockoutError(remainingSeconds, "App is locked. Try again in");
  }

  if (!user.appLockPinHash) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      "App Lock PIN is not configured on the server.",
    );
  }

  const isMatch = await verifyPinHash(pin, user.appLockPinHash);

  if (!isMatch) {
    const newAttempts = (user.lockFailedAttempts || 0) + 1;
    const cooldown = getLockoutCooldownSeconds(newAttempts);
    const lockoutUntil =
      cooldown > 0 ? new Date(Date.now() + cooldown * 1000) : null;

    await userRepository.findByIdAndUpdate(userId, {
      lockFailedAttempts: newAttempts,
      lockoutUntil,
    });

    console.warn(
      `[lock:verify] Failed PIN attempt for user ${userId} from IP ${ip} (attempt ${newAttempts})`,
    );

    if (cooldown > 0) {
      throw buildLockoutError(cooldown, "Too many failed attempts. Locked for");
    }
    const remainingAttempts = Math.max(0, 5 - newAttempts);
    throw new ApiError(StatusCodes.UNAUTHORIZED, "Incorrect PIN.", {
      remainingAttempts,
    });
  }

  await userRepository.findByIdAndUpdate(userId, {
    lockFailedAttempts: 0,
    lockoutUntil: null,
  });

  const unlockToken = generateUnlockToken({
    userId,
    sessionId,
    scope: targetScope,
    lockEpoch: user.lockEpoch || 0,
  });

  return {
    unlockToken,
    scope: targetScope,
    expiresIn: UNLOCK_TOKEN_EXPIRY_SECONDS,
  };
};

export const setupLockPin = async ({
  userId,
  pin,
  timeout = "immediately",
  scope = "app",
  sessionId,
  deviceId = null,
  platform = "unknown",
  ip = "unknown",
}) => {
  if (typeof pin !== "string") {
    throw new ApiError(StatusCodes.BAD_REQUEST, "PIN must be a string.");
  }

  const user = await userRepository
    .findById(userId)
    .select("+lockEpoch +chatLockEpoch +deviceAppLocks");
  if (!user) {
    throw new ApiError(StatusCodes.NOT_FOUND, "User not found.");
  }

  const pinHash = await hashPin(pin);
  const cleanDeviceId =
    typeof deviceId === "string" && deviceId.trim() ? deviceId.trim() : null;

  if (scope === "chat") {
    const nextEpoch = (user.chatLockEpoch || 0) + 1;
    await userRepository.findByIdAndUpdate(userId, {
      $set: {
        chatLockPinHash: pinHash,
        chatLockFailedAttempts: 0,
        chatLockoutUntil: null,
        chatLockEpoch: nextEpoch,
        privacyUpdatedAt: new Date(),
      },
      $inc: { privacyVersion: 1 },
    });
    await refreshPrivacy(userId);
    return {
      unlockToken: generateUnlockToken({ userId, sessionId, scope: "chat", lockEpoch: nextEpoch }),
      scope: "chat",
      expiresIn: UNLOCK_TOKEN_EXPIRY_SECONDS,
      chatLockEnabled: true,
    };
  }

  if (cleanDeviceId) {
    const list = toPlainDeviceList(user.deviceAppLocks);
    const idx = list.findIndex((d) => d?.deviceId === cleanDeviceId);
    const prevEpoch = idx >= 0 ? list[idx].lockEpoch || 0 : 0;
    const nextEpoch = prevEpoch + 1;

    const nextEntry = {
      deviceId: cleanDeviceId,
      platform: String(platform || "unknown"),
      enabled: true,
      timeout,
      pinHash,
      lockFailedAttempts: 0,
      lockoutUntil: null,
      lockEpoch: nextEpoch,
      updatedAt: new Date(),
    };

    if (idx >= 0) {
      list[idx] = nextEntry;
    } else {
      list.push(nextEntry);
    }

    await userRepository.findByIdAndUpdate(userId, {
      deviceAppLocks: list,
    });

    console.log(
      `[lock:setup] Device-scoped App Lock configured for user ${userId} (${platform}) from IP ${ip}`,
    );

    const unlockToken = generateUnlockToken({
      userId,
      sessionId,
      deviceId: cleanDeviceId,
      scope: "app",
      lockEpoch: nextEpoch,
    });

    return {
      unlockToken,
      scope: "app",
      deviceId: cleanDeviceId,
      expiresIn: UNLOCK_TOKEN_EXPIRY_SECONDS,
      appLockEnabled: true,
      appLockTimeout: timeout,
    };
  }

  const nextEpoch = (user.lockEpoch || 0) + 1;

  await userRepository.findByIdAndUpdate(userId, {
    $set: {
      appLockPinHash: pinHash,
      appLockEnabled: false,
      appLockTimeout: timeout,
      lockFailedAttempts: 0,
      lockoutUntil: null,
      lockEpoch: nextEpoch,
      privacyUpdatedAt: new Date(),
    },
    $inc: { privacyVersion: 1 },
  });

  console.log(
    `[lock:setup] Legacy account App Lock PIN configured for user ${userId} from IP ${ip}`,
  );

  await refreshPrivacy(userId);

  const unlockToken = generateUnlockToken({
    userId,
    sessionId,
    scope: scope || "app",
    lockEpoch: nextEpoch,
  });

  return {
    unlockToken,
    scope: scope || "app",
    expiresIn: UNLOCK_TOKEN_EXPIRY_SECONDS,
    appLockEnabled: true,
    appLockTimeout: timeout,
  };
};

export const disableLockPin = async ({
  userId,
  pin,
  password,
  unlockToken,
  deviceId = null,
  ip = "unknown",
}) => {
  const user = await userRepository
    .findById(userId)
    .select("+password +appLockPinHash +lockEpoch +deviceAppLocks");

  if (!user) {
    throw new ApiError(StatusCodes.NOT_FOUND, "User not found.");
  }

  const cleanDeviceId =
    typeof deviceId === "string" && deviceId.trim() ? deviceId.trim() : null;
  const deviceEntry = findDeviceEntry(user, cleanDeviceId);

  let authorized = false;

  if (unlockToken) {
    const decoded = verifyUnlockToken(unlockToken);
    const epochValid = deviceEntry
      ? decoded?.lockEpoch >= (deviceEntry.lockEpoch || 0)
      : decoded?.lockEpoch >= (user.lockEpoch || 0);
    const deviceMatches =
      !decoded?.deviceId ||
      !cleanDeviceId ||
      decoded.deviceId === cleanDeviceId;

    if (
      decoded &&
      decoded.userId === String(userId) &&
      decoded.scope === "app" &&
      deviceMatches &&
      epochValid
    ) {
      authorized = true;
    }
  }

  if (!authorized && typeof pin === "string" && pin.length > 0) {
    if (deviceEntry?.pinHash) {
      authorized = await verifyPinHash(pin, deviceEntry.pinHash);
    } else if (!cleanDeviceId && user.appLockPinHash) {
      authorized = await verifyPinHash(pin, user.appLockPinHash);
    }
  }

  if (!authorized && password && user.password) {
    authorized = await user.isPassword(password);
  }

  if (!authorized) {
    throw new ApiError(
      StatusCodes.FORBIDDEN,
      "Valid PIN, account password, or app unlock token is required to disable App Lock.",
    );
  }

  if (cleanDeviceId) {
    const list = toPlainDeviceList(user.deviceAppLocks);
    const idx = list.findIndex((d) => d?.deviceId === cleanDeviceId);
    if (idx >= 0) {
      list[idx] = {
        ...list[idx],
        enabled: false,
        pinHash: null,
        lockFailedAttempts: 0,
        lockoutUntil: null,
        lockEpoch: (list[idx].lockEpoch || 0) + 1,
        updatedAt: new Date(),
      };
      await userRepository.findByIdAndUpdate(userId, {
        deviceAppLocks: list,
      });
    }

    console.log(
      `[lock:disable] Device-scoped App Lock disabled for user ${userId} from IP ${ip}`,
    );

    return {
      message: "App Lock disabled successfully.",
      deviceId: cleanDeviceId,
      appLockEnabled: false,
    };
  }

  const nextEpoch = (user.lockEpoch || 0) + 1;

  await userRepository.findByIdAndUpdate(userId, {
    $set: {
      appLockEnabled: false,
      appLockPinHash: null,
      lockFailedAttempts: 0,
      lockoutUntil: null,
      lockEpoch: nextEpoch,
      privacyUpdatedAt: new Date(),
    },
    $inc: { privacyVersion: 1 },
  });

  console.log(
    `[lock:disable] App Lock disabled for user ${userId} from IP ${ip}`,
  );

  await refreshPrivacy(userId);

  return {
    message: "App Lock disabled successfully.",
    appLockEnabled: false,
  };
};
