import crypto from "crypto";
import { StatusCodes } from "http-status-codes";
import ApiError from "../../../shared/errors/api-error.js";
import * as userRepository from "../../users/repositories/user.repository.js";
import * as sessionRepository from "../repositories/session.repository.js";
import {
  RESET_TOKEN_BYTES,
  RESET_TOKEN_TTL_MS,
  AUTH_MESSAGES,
} from "../constants/auth.constants.js";
import {
  serverUrl,
  clientUrl,
  appSchemeUrl,
} from "../../../shared/constants/app.constants.js";
import { hashToken, isValidResetToken } from "../helpers/token-hash.js";
import {
  sendPasswordResetEmail,
  openAppPageHtml,
} from "../../../infrastructure/email/email-service.js";
import {
  io,
  disconnectUser,
  disconnectOtherUserSessions,
} from "../../../infrastructure/socket/socket.js";
import {
  normalizeEmail,
  validateForgotPasswordInput,
  validateResetPasswordInput,
  validateChangePasswordInput,
} from "../validations/auth.validation.js";
import * as notificationService from "../../notifications/services/notification.service.js";

export const requestPasswordReset = async ({ email, platform }) => {
  const normalised = normalizeEmail(email);
  validateForgotPasswordInput(normalised);

  const isMobile = platform === "mobile";
  const GENERIC_MSG = AUTH_MESSAGES.GENERIC_RESET_MSG;

  const user = await userRepository.findByEmail(normalised);
  if (!user) {
    return { message: GENERIC_MSG };
  }

  const rawToken = crypto.randomBytes(RESET_TOKEN_BYTES).toString("hex");
  user.passwordResetToken = hashToken(rawToken);
  user.passwordResetExpires = new Date(Date.now() + RESET_TOKEN_TTL_MS);
  await user.save({ validateBeforeSave: false });

  const resetUrl = isMobile
    ? `${serverUrl}/api/v1/auth/open-app/reset-password/${rawToken}`
    : `${clientUrl}/reset-password/${rawToken}`;

  try {
    await sendPasswordResetEmail(normalised, resetUrl);
  } catch (err) {
    user.passwordResetToken = undefined;
    user.passwordResetExpires = undefined;
    await user.save({ validateBeforeSave: false });

    console.error("[forgotPassword] email delivery failed:", err.message);
  }

  return { message: GENERIC_MSG };
};

export const getOpenAppResetHtml = (token) => {
  if (!isValidResetToken(token)) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      "Invalid or missing reset token.",
    );
  }

  const deepLink = `${appSchemeUrl}auth/new-password?token=${encodeURIComponent(token)}`;
  return openAppPageHtml(deepLink);
};

export const resetPassword = async ({ token, password, confirmPassword }) => {
  validateResetPasswordInput({ token, password, confirmPassword });

  const user = await userRepository.findByResetToken(hashToken(token));

  if (!user) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      "This password-reset link is invalid or has expired. Please request a new one.",
    );
  }

  user.password = password;
  user.passwordResetToken = undefined;
  user.passwordResetExpires = undefined;
  user.tokenVersion = (user.tokenVersion || 0) + 1;
  user.lockEpoch = (user.lockEpoch || 0) + 1;
  user.chatLockEpoch = (user.chatLockEpoch || 0) + 1;
  await user.save();

  await sessionRepository.revokeAllForUser(user._id).catch(() => {});

  io.to(String(user._id)).emit("session:revoked", { all: true });
  await disconnectUser(user._id);

  return { message: AUTH_MESSAGES.RESET_SUCCESS };
};

export const changePassword = async ({
  userId,
  currentSessionId,
  currentPassword,
  newPassword,
  confirmPassword,
}) => {
  validateChangePasswordInput({
    currentPassword,
    newPassword,
    confirmPassword,
  });

  const user = await userRepository.findByIdSelect(
    userId,
    "+password +lockEpoch +chatLockEpoch +tokenVersion",
  );
  if (!user) {
    throw new ApiError(StatusCodes.UNAUTHORIZED, AUTH_MESSAGES.USER_NOT_FOUND);
  }

  const isCurrentCorrect = await user.isPassword(currentPassword);
  if (!isCurrentCorrect) {
    throw new ApiError(
      StatusCodes.UNAUTHORIZED,
      "Current password is incorrect.",
    );
  }

  user.password = newPassword;
  user.tokenVersion = (user.tokenVersion || 0) + 1;
  user.lockEpoch = (user.lockEpoch || 0) + 1;
  user.chatLockEpoch = (user.chatLockEpoch || 0) + 1;
  await user.save();

  let replacementToken = null;
  const tokenVer = user.tokenVersion ?? 0;

  if (currentSessionId) {
    const activeSession = await sessionRepository.findOwnedSession(
      user._id,
      currentSessionId,
    );

    await sessionRepository
      .revokeOthersForUser(user._id, currentSessionId)
      .catch(() => {});

    io.to(String(user._id)).emit("session:revoke-others", {
      keepSessionId: currentSessionId,
    });
    await disconnectOtherUserSessions(user._id, currentSessionId);

    if (
      activeSession &&
      !activeSession.revoked &&
      activeSession.expiresAt > new Date()
    ) {
      await sessionRepository.touchSession(currentSessionId).catch(() => {});
      replacementToken = {
        accessToken: user.generateAccessToken(currentSessionId, tokenVer),
        refreshToken: user.generateRefreshToken(currentSessionId, tokenVer),
      };
    }
  } else {
    await sessionRepository.revokeAllForUser(user._id).catch(() => {});
    io.to(String(user._id)).emit("session:revoke-others", {
      keepSessionId: null,
    });
    replacementToken = {
      accessToken: user.generateAccessToken(null, tokenVer),
      refreshToken: user.generateRefreshToken(null, tokenVer),
    };
  }

  notificationService
    .dispatchNotification({
      recipientId: user._id,
      category: "security",
      type: "security_password_changed",
      title: "Password Changed",
      body: "Your account password was successfully updated.",
      priority: "critical",
      data: { timestamp: new Date().toISOString() },
    })
    .catch(() => {});

  return {
    message: AUTH_MESSAGES.PASSWORD_CHANGED,
    token: replacementToken,
  };
};

export const verifyPassword = async ({ userId, password }) => {
  if (!password || typeof password !== "string") {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Password is required.");
  }

  const user = await userRepository.findByIdSelect(userId, "+password");
  if (!user) {
    throw new ApiError(StatusCodes.UNAUTHORIZED, AUTH_MESSAGES.USER_NOT_FOUND);
  }

  const isCorrect = await user.isPassword(password);
  if (!isCorrect) {
    throw new ApiError(
      StatusCodes.UNAUTHORIZED,
      "Incorrect password.",
    );
  }

  return { verified: true };
};

const passwordService = {
  requestPasswordReset,
  getOpenAppResetHtml,
  resetPassword,
  changePassword,
  verifyPassword,
};

export default passwordService;
