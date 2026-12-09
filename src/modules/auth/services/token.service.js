import jwt from "jsonwebtoken";
import { StatusCodes } from "http-status-codes";
import ApiError from "../../../shared/errors/api-error.js";
import * as userRepository from "../../users/repositories/user.repository.js";
import * as sessionRepository from "../repositories/session.repository.js";
import * as deviceKeyRepository from "../../e2ee/repositories/device-key.repository.js";
import {
  refreshTokenSecret,
  AUTH_MESSAGES,
} from "../constants/auth.constants.js";
import { isAdminAccount } from "../../admin/rbac/permission.service.js";
import { getPlatformSettings } from "../../admin/settings/settings.service.js";

const assertAdminRefreshMfaPolicy = async (user, session = null) => {
  if (!isAdminAccount(user)) return;

  const settings = await getPlatformSettings({
    fresh: true,
    failClosedSecurity: true,
  });
  const mfaRequired =
    settings?.requireAdmin2FA !== false ||
    process.env.ADMIN_REQUIRE_2FA === "true";

  if (!mfaRequired) return;

  if (!user.twoFactorEnabled) {
    const err = new ApiError(
      StatusCodes.FORBIDDEN,
      "Mandatory two-factor authentication must be enrolled before refreshing administrative sessions.",
    );
    err.errorCode = "ADMIN_2FA_ENROLLMENT_REQUIRED";
    throw err;
  }

  if (!session || !session.mfaVerifiedAt) {
    if (session && !session.revoked) {
      session.revoked = true;
      await session.save().catch(() => {});
    }
    const err = new ApiError(
      StatusCodes.FORBIDDEN,
      "Administrative session requires 2FA verification. Please sign in again.",
    );
    err.errorCode = "ADMIN_2FA_SESSION_REQUIRED";
    throw err;
  }
};

export const extractRefreshToken = (req) =>
  req.cookies?.refreshToken ||
  req.body?.refreshToken ||
  req.header("X-Refresh-Token") ||
  req.header("x-refresh-token") ||
  null;

export const rotateTokens = async (token, { callerDeviceId = null } = {}) => {
  if (!token) {
    throw new ApiError(StatusCodes.UNAUTHORIZED, "Refresh token is required.");
  }

  let decoded;
  try {
    decoded = jwt.verify(token, refreshTokenSecret);
  } catch (err) {
    throw new ApiError(
      StatusCodes.UNAUTHORIZED,
      "Invalid or expired refresh token. Please sign in again.",
    );
  }

  if (decoded.sessionId) {
    const session = await sessionRepository.findById(decoded.sessionId);

    if (!session || session.revoked || session.expiresAt < new Date()) {
      throw new ApiError(
        StatusCodes.UNAUTHORIZED,
        AUTH_MESSAGES.SESSION_REVOKED_OR_EXPIRED,
      );
    }

    if (String(session.userId) !== String(decoded.id)) {
      throw new ApiError(
        StatusCodes.UNAUTHORIZED,
        AUTH_MESSAGES.INVALID_SESSION_OWNER,
      );
    }

    const cleanCallerDevice =
      typeof callerDeviceId === "string" &&
      callerDeviceId.trim() &&
      callerDeviceId.trim() !== "device-session-fallback"
        ? callerDeviceId.trim().slice(0, 128)
        : null;

    if (
      session.deviceId &&
      cleanCallerDevice &&
      String(session.deviceId) !== String(cleanCallerDevice)
    ) {
      const err = new ApiError(
        StatusCodes.FORBIDDEN,
        "Refresh token does not belong to this device.",
      );
      err.errorCode = "DEVICE_SESSION_MISMATCH";
      throw err;
    }

    if (session.deviceTrustStatus === "revoked") {
      session.revoked = true;
      session.revokedAt = new Date();
      await session.save().catch(() => {});
      const err = new ApiError(
        StatusCodes.UNAUTHORIZED,
        "This device was removed from your trusted devices. Sign back in to continue.",
      );
      err.errorCode = "DEVICE_REVOKED";
      throw err;
    }

    const effectiveDeviceId = session.deviceId || cleanCallerDevice;
    if (effectiveDeviceId) {
      const dev = await deviceKeyRepository.findDeviceByUserAndId(
        session.userId,
        effectiveDeviceId,
      );
      if (dev?.isRevoked || dev?.trustStatus === "revoked") {
        if (session.deviceTrustStatus !== "pending_verification") {
          session.revoked = true;
          session.revokedAt = new Date();
          session.deviceTrustStatus = "revoked";
          await session.save().catch(() => {});
          const err = new ApiError(
            StatusCodes.UNAUTHORIZED,
            "This device was removed from your trusted devices. Sign back in to continue.",
          );
          err.errorCode = "DEVICE_REVOKED";
          throw err;
        }
      }
    }

    const user = await userRepository
      .findById(decoded.id)
      .select("+tokenVersion adminAuthorizationVersion role adminRoles adminRole twoFactorEnabled");
    if (!user) {
      throw new ApiError(
        StatusCodes.UNAUTHORIZED,
        AUTH_MESSAGES.USER_NOT_FOUND,
      );
    }

    if (user.status && user.status !== "active") {
      const msg =
        user.status === "banned"
          ? AUTH_MESSAGES.ACCOUNT_BANNED
          : user.status === "deactivated"
            ? AUTH_MESSAGES.ACCOUNT_DEACTIVATED
            : AUTH_MESSAGES.ACCOUNT_SUSPENDED;
      throw new ApiError(StatusCodes.FORBIDDEN, msg);
    }

    if (
      decoded.tokenVersion !== undefined &&
      user.tokenVersion !== undefined &&
      decoded.tokenVersion < user.tokenVersion
    ) {
      throw new ApiError(
        StatusCodes.UNAUTHORIZED,
        AUTH_MESSAGES.SESSION_INVALIDATED,
      );
    }

    if (
      session.adminAuthorizationVersion !== null &&
      session.adminAuthorizationVersion !== undefined &&
      session.adminAuthorizationVersion < (user.adminAuthorizationVersion ?? 0)
    ) {
      session.revoked = true;
      await session.save();
      throw new ApiError(
        StatusCodes.UNAUTHORIZED,
        "Administrative authorization changed. Please sign in again.",
      );
    }

    await assertAdminRefreshMfaPolicy(user, session);

    session.lastActivity = new Date();
    await session.save();

    const currentSessionId = session._id;
    const tokenVer = user.tokenVersion ?? 0;
    const newAccessToken = user.generateAccessToken(currentSessionId, tokenVer);
    const newRefreshToken = user.generateRefreshToken(
      currentSessionId,
      tokenVer,
    );

    return {
      accessToken: newAccessToken,
      refreshToken: newRefreshToken,
    };
  }

  const user = await userRepository
    .findById(decoded.id)
    .select("+tokenVersion role adminRoles adminRole twoFactorEnabled");
  if (!user) {
    throw new ApiError(StatusCodes.UNAUTHORIZED, AUTH_MESSAGES.USER_NOT_FOUND);
  }

  if (user.status && user.status !== "active") {
    const msg =
      user.status === "banned"
        ? AUTH_MESSAGES.ACCOUNT_BANNED
        : user.status === "deactivated"
          ? AUTH_MESSAGES.ACCOUNT_DEACTIVATED
          : AUTH_MESSAGES.ACCOUNT_SUSPENDED;
    throw new ApiError(StatusCodes.FORBIDDEN, msg);
  }

  await assertAdminRefreshMfaPolicy(user, null);

  const tokenVer = user.tokenVersion ?? 0;
  const newAccessToken = user.generateAccessToken(null, tokenVer);
  const newRefreshToken = user.generateRefreshToken(null, tokenVer);

  return {
    accessToken: newAccessToken,
    refreshToken: newRefreshToken,
  };
};

const tokenService = {
  extractRefreshToken,
  rotateTokens,
};

export default tokenService;

