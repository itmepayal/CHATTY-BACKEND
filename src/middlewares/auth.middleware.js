import jwt from "jsonwebtoken";
import User from "../modules/users/models/users.model.js";
import Session from "../modules/auth/models/session.model.js";
import DeviceKey from "../modules/e2ee/models/device-key.model.js";
import ApiError from "../shared/errors/api-error.js";
import { StatusCodes } from "http-status-codes";
import {
  accessToken,
  AUTH_MESSAGES,
} from "../modules/auth/constants/auth.constants.js";

const authMiddleware = async (req, res, next) => {
  try {
    const token =
      req.cookies?.accessToken ||
      req.header("Authorization")?.replace("Bearer ", "");

    if (!token) {
      throw new ApiError(StatusCodes.UNAUTHORIZED, AUTH_MESSAGES.AUTH_REQUIRED);
    }

    let decoded;
    try {
      decoded = jwt.verify(token, accessToken);
    } catch (error) {
      if (error instanceof jwt.JsonWebTokenError) {
        throw new ApiError(
          StatusCodes.UNAUTHORIZED,
          AUTH_MESSAGES.INVALID_TOKEN,
        );
      }
      throw error;
    }

    const rawHeaderDeviceId = req.headers?.["x-device-id"];
    const headerDeviceId =
      typeof rawHeaderDeviceId === "string" &&
      rawHeaderDeviceId.trim() &&
      rawHeaderDeviceId.trim() !== "device-session-fallback"
        ? rawHeaderDeviceId.trim().slice(0, 128)
        : null;

    let sessionDoc = null;
    if (decoded.sessionId) {
      sessionDoc = await Session.findById(decoded.sessionId)
        .select("revoked expiresAt userId deviceId deviceTrustStatus")
        .lean();

      if (
        !sessionDoc ||
        sessionDoc.revoked ||
        sessionDoc.expiresAt < new Date()
      ) {
        throw new ApiError(
          StatusCodes.UNAUTHORIZED,
          AUTH_MESSAGES.SESSION_REVOKED,
        );
      }

      if (String(sessionDoc.userId) !== String(decoded.id)) {
        throw new ApiError(
          StatusCodes.UNAUTHORIZED,
          AUTH_MESSAGES.INVALID_SESSION,
        );
      }

      if (
        sessionDoc.deviceId &&
        headerDeviceId &&
        String(sessionDoc.deviceId) !== String(headerDeviceId)
      ) {
        const err = new ApiError(
          StatusCodes.FORBIDDEN,
          "Session does not belong to this device.",
        );
        err.errorCode = "DEVICE_SESSION_MISMATCH";
        throw err;
      }

      Session.updateOne(
        {
          _id: decoded.sessionId,
          lastActivity: { $lt: new Date(Date.now() - 5 * 60 * 1000) },
        },
        { $set: { lastActivity: new Date() } },
      ).catch(() => {});
    }

    const effectiveDeviceId = sessionDoc?.deviceId || headerDeviceId || null;
    let resolvedTrustStatus = sessionDoc?.deviceTrustStatus || null;

    if (sessionDoc?.deviceTrustStatus === "revoked") {
      if (decoded.sessionId) {
        await Session.updateOne(
          { _id: decoded.sessionId, revoked: false },
          { $set: { revoked: true, revokedAt: new Date() } },
        ).catch(() => {});
      }
      const err = new ApiError(
        StatusCodes.UNAUTHORIZED,
        "This device was removed from your trusted devices. Sign back in to continue.",
      );
      err.errorCode = "DEVICE_REVOKED";
      throw err;
    }

    if (effectiveDeviceId) {
      const dev = await DeviceKey.findOne({
        userId: decoded.id,
        deviceId: effectiveDeviceId,
      })
        .select("isRevoked trusted trustStatus sessionId")
        .lean();

      if (dev?.isRevoked || dev?.trustStatus === "revoked") {
        if (sessionDoc?.deviceTrustStatus !== "pending_verification") {
          if (decoded.sessionId) {
            await Session.updateOne(
              { _id: decoded.sessionId, revoked: false },
              {
                $set: {
                  revoked: true,
                  revokedAt: new Date(),
                  deviceTrustStatus: "revoked",
                },
              },
            ).catch(() => {});
          }
          const err = new ApiError(
            StatusCodes.UNAUTHORIZED,
            "This device was removed from your trusted devices. Sign back in to continue.",
          );
          err.errorCode = "DEVICE_REVOKED";
          throw err;
        }
        resolvedTrustStatus = "pending_verification";
      } else if (sessionDoc?.deviceTrustStatus === "pending_verification") {
        resolvedTrustStatus = "pending_verification";
      } else if (dev) {
        resolvedTrustStatus =
          dev.trustStatus ||
          (dev.trusted === false ? "pending_verification" : "verified");
      }
    }

    const user = await User.findById(decoded.id)
      .select("-password +tokenVersion")
      .lean();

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

    if (decoded.tokenVersion === undefined) {
      throw new ApiError(
        StatusCodes.UNAUTHORIZED,
        AUTH_MESSAGES.INVALID_TOKEN_FORMAT,
      );
    }

    if (
      user.tokenVersion !== undefined &&
      decoded.tokenVersion < user.tokenVersion
    ) {
      throw new ApiError(
        StatusCodes.UNAUTHORIZED,
        AUTH_MESSAGES.SESSION_INVALIDATED,
      );
    }

    const { tokenVersion: _tv, ...safeUser } = user;
    safeUser.id = String(safeUser._id);

    req.sessionId = decoded.sessionId || null;
    req.sessionDeviceId = sessionDoc?.deviceId || null;
    req.sessionDeviceTrustStatus = sessionDoc?.deviceTrustStatus || null;
    req.deviceId = effectiveDeviceId;
    req.deviceTrustStatus = resolvedTrustStatus;
    req.user = safeUser;
    req.token = token;
    next();
  } catch (error) {
    next(error);
  }
};

export default authMiddleware;
