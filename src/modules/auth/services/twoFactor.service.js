import QRCode from "qrcode";
import { StatusCodes } from "http-status-codes";
import ApiError from "../../../shared/errors/api-error.js";
import * as userRepository from "../../users/repositories/user.repository.js";
import {
  generateSecret,
  buildOtpUri,
  encryptSecret,
  verifyTotpToken,
  generateRecoveryCodes,
  consumeRecoveryCode,
  verifyChallengeToken,
  verifyAdminMfaEnrollmentToken,
} from "../helpers/totp.js";
import User from "../../users/models/users.model.js";
import {
  getNormalizedUserAdminRoles,
  isAdminAccount,
  resolveEffectivePermissions,
  validateUserRoleInvariants,
} from "../../admin/rbac/permission.service.js";
import { recordAuditLog } from "../../admin/audit/services/admin-audit.service.js";
import { recordSecurityEvent } from "../../admin/security/services/security-event.service.js";
import {
  checkRateLimit,
  recordFail,
  clearFail,
} from "../helpers/two-factor-rate-limit.js";
import { createLoginSession } from "./session.service.js";
import {
  validate2FAVerifyLoginInput,
  validateTotpCodeInput,
} from "../validations/two-factor.validation.js";
import { AUTH_MESSAGES } from "../constants/auth.constants.js";
import * as notificationService from "../../notifications/services/notification.service.js";
import {
  evaluateProfileCompletion,
  trackActivity,
} from "../../badges/services/achievement-engine.service.js";
import * as coinEconomyService from "../../gifts/services/coin-economy.service.js";

export const setup2FA = async (userId) => {
  const user = await userRepository.findById(userId).select(
    "+twoFactorPendingSecret +twoFactorSecret",
  );

  if (user.twoFactorEnabled) {
    throw new ApiError(
      StatusCodes.CONFLICT,
      AUTH_MESSAGES.TWO_FA_ALREADY_ENABLED,
    );
  }

  const secret = generateSecret();
  const otpUri = buildOtpUri(secret, user.email);
  const qrCodeUrl = await QRCode.toDataURL(otpUri);
  const encrypted = encryptSecret(secret);

  user.twoFactorPendingSecret = encrypted;
  await user.save({ validateBeforeSave: false });

  return {
    qrCodeUrl,
    manualKey: secret.replace(/(.{4})/g, "$1 ").trim(),
  };
};

export const enable2FA = async ({ userId, code }) => {
  validateTotpCodeInput(code, "Verification code is required.");

  const user = await userRepository.findById(userId).select(
    "+twoFactorPendingSecret +twoFactorSecret",
  );

  if (!user.twoFactorPendingSecret) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      "No pending 2FA setup found. Start setup first.",
    );
  }

  checkRateLimit(userId);

  const valid = verifyTotpToken(
    String(code).trim(),
    user.twoFactorPendingSecret,
  );
  if (!valid) {
    recordFail(userId);
    throw new ApiError(
      StatusCodes.UNAUTHORIZED,
      "Invalid or expired verification code.",
    );
  }

  clearFail(userId);

  const { codes, hashes } = await generateRecoveryCodes();
  user.twoFactorSecret = user.twoFactorPendingSecret;
  user.twoFactorPendingSecret = undefined;
  user.twoFactorEnabled = true;
  user.twoFactorEnrolledAt = new Date();
  user.recoveryCodes = hashes;
  await user.save({ validateBeforeSave: false });

  notificationService
    .dispatchNotification({
      recipientId: userId,
      category: "security",
      type: "security_2fa_enabled",
      title: "Two-Factor Authentication Enabled",
      body: "2FA protection is now active on your account.",
      priority: "critical",
      data: { timestamp: new Date().toISOString() },
    })
    .catch(() => {});

  trackActivity(userId, "two_factor_enabled", 1, { absoluteValue: 1 });
  evaluateProfileCompletion(userId);

  return {
    recoveryCodes: codes,
    warning: AUTH_MESSAGES.RECOVERY_CODES_WARNING,
  };
};

export const verifyLogin2FA = async ({
  challengeToken,
  code,
  useRecoveryCode,
  userAgent,
  ip,
  clientDevice = null,
  deviceId = null,
  req = null,
}) => {
  validate2FAVerifyLoginInput({ challengeToken, code });

  let decoded;
  try {
    decoded = verifyChallengeToken(challengeToken);
  } catch {
    throw new ApiError(
      StatusCodes.UNAUTHORIZED,
      "Challenge expired or invalid. Please log in again.",
    );
  }

  const user = await userRepository.findById(decoded.id).select(
    "+twoFactorSecret +recoveryCodes +loginAlerts",
  );

  if (!user || !user.twoFactorEnabled) {
    throw new ApiError(
      StatusCodes.UNAUTHORIZED,
      "2FA is not enabled for this account.",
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

  if (isAdminAccount(user)) {
    const roleCheck = validateUserRoleInvariants(user);
    if (!roleCheck.valid) {
      throw new ApiError(
        StatusCodes.FORBIDDEN,
        roleCheck.reason || "Invalid administrative role configuration.",
      );
    }
  }

  try {
    checkRateLimit(user._id);
  } catch (rateErr) {
    if (isAdminAccount(user)) {
      await recordSecurityEvent({
        req,
        actor: user,
        type: "admin_2fa_lockout",
        severity: "high",
        userId: user._id,
        email: user.email,
        ip,
        userAgent,
        details: { reason: "too_many_2fa_attempts" },
      }).catch(() => {});
    }
    throw rateErr;
  }

  if (useRecoveryCode) {
    const idx = await consumeRecoveryCode(
      String(code).trim(),
      user.recoveryCodes || [],
    );
    if (idx === -1) {
      recordFail(user._id);
      throw new ApiError(StatusCodes.UNAUTHORIZED, "Invalid recovery code.");
    }
    user.recoveryCodes.splice(idx, 1);
    user.markModified("recoveryCodes");
    await user.save({ validateBeforeSave: false });
  } else {
    const verified = verifyTotpToken(String(code).trim(), user.twoFactorSecret);
    if (!verified) {
      recordFail(user._id);
      throw new ApiError(
        StatusCodes.UNAUTHORIZED,
        "Invalid or expired authenticator code.",
      );
    }
  }

  clearFail(user._id);

  const now = new Date();
  await user
    .updateOne({
      $set: {
        lastLoginAt: now,
        failedLoginCount: 0,
        ...(isAdminAccount(user) ? { lastAdminLoginAt: now } : {}),
      },
    })
    .catch(() => {});

  const sessionRes = await createLoginSession(user, {
    userAgent,
    ip,
    clientDevice,
    deviceId,
    mfaVerifiedAt: now,
    adminAuthorizationVersion: user.adminAuthorizationVersion ?? 0,
  });
  const { accessToken, refreshToken } = sessionRes;

  if (isAdminAccount(user)) {
    const adminRoles = getNormalizedUserAdminRoles(user);
    const permissionCount = resolveEffectivePermissions(user).length;
    if (useRecoveryCode) {
      await recordSecurityEvent({
        req,
        actor: user,
        type: "admin_2fa_recovery_used",
        severity: "medium",
        userId: user._id,
        email: user.email,
        ip,
        userAgent,
        details: {
          adminRoles,
          permissionCount,
          authenticationMethod: "recovery_code",
        },
      }).catch(() => {});
    }
    await recordSecurityEvent({
      req,
      actor: user,
      type: "admin_login_success",
      severity: "info",
      userId: user._id,
      email: user.email,
      ip,
      userAgent,
      details: {
        adminRoles,
        permissionCount,
        authenticationMethod: useRecoveryCode ? "recovery_code" : "totp",
      },
    }).catch(() => {});
    await recordAuditLog({
      req,
      actor: user,
      action: "admin.login_2fa",
      targetType: "auth",
      targetId: String(user._id),
      metadata: { adminRoles, twoFactor: true },
    }).catch(() => {});
  }

  if (!isAdminAccount(user)) {
    await coinEconomyService.awardDailyLogin(user._id).catch((error) => {
      console.warn("[CoinEconomy] Daily login reward could not be issued:", error?.message || error);
    });
  }

  return {
    user,
    accessToken,
    refreshToken,
    deviceTrustStatus: sessionRes.deviceTrustStatus,
    deviceId: sessionRes.deviceId,
  };
};

export const completeAdminMfaEnrollment = async ({
  enrollmentToken,
  code,
  userAgent,
  ip,
  clientDevice = null,
  req = null,
}) => {
  validate2FAVerifyLoginInput({ challengeToken: enrollmentToken, code });

  let decoded;
  try {
    decoded = verifyAdminMfaEnrollmentToken(enrollmentToken);
  } catch {
    throw new ApiError(
      StatusCodes.UNAUTHORIZED,
      "MFA enrollment session expired or invalid. Please log in again.",
    );
  }

  const user = await User.findById(decoded.id).select(
    "+twoFactorPendingSecret +twoFactorSecret +recoveryCodes",
  );
  if (!user || !isAdminAccount(user) || user.status !== "active") {
    throw new ApiError(StatusCodes.FORBIDDEN, "Administrative access denied.");
  }

  const roleCheck = validateUserRoleInvariants(user);
  if (!roleCheck.valid) {
    throw new ApiError(
      StatusCodes.FORBIDDEN,
      roleCheck.reason || "Invalid administrative role configuration.",
    );
  }

  if (!user.twoFactorPendingSecret) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      "No pending MFA enrollment found. Please initiate login again.",
    );
  }

  try {
    checkRateLimit(user._id);
  } catch (rateErr) {
    if (isAdminAccount(user)) {
      await recordSecurityEvent({
        req,
        actor: user,
        type: "admin_2fa_lockout",
        severity: "high",
        userId: user._id,
        email: user.email,
        ip,
        userAgent,
        details: { reason: "too_many_2fa_attempts" },
      }).catch(() => {});
    }
    throw rateErr;
  }
  const valid = verifyTotpToken(String(code).trim(), user.twoFactorPendingSecret);
  if (!valid) {
    recordFail(user._id);
    throw new ApiError(
      StatusCodes.UNAUTHORIZED,
      "Invalid authenticator code. Check your clock and try again.",
    );
  }
  clearFail(user._id);

  const { codes, hashes } = await generateRecoveryCodes();
  const now = new Date();
  user.twoFactorSecret = user.twoFactorPendingSecret;
  user.twoFactorPendingSecret = undefined;
  user.twoFactorEnabled = true;
  user.twoFactorEnrolledAt = now;
  user.recoveryCodes = hashes;
  user.lastLoginAt = now;
  user.lastAdminLoginAt = now;
  user.failedLoginCount = 0;
  await user.save({ validateBeforeSave: false });

  const sessionRes = await createLoginSession(user, {
    userAgent,
    ip,
    clientDevice,
    deviceId,
    mfaVerifiedAt: now,
    adminAuthorizationVersion: user.adminAuthorizationVersion ?? 0,
  });
  const { accessToken, refreshToken } = sessionRes;

  const adminRoles = getNormalizedUserAdminRoles(user);
  const permissionCount = resolveEffectivePermissions(user).length;
  await recordSecurityEvent({
    req,
    actor: user,
    type: "admin_login_success",
    severity: "info",
    userId: user._id,
    email: user.email,
    ip,
    userAgent,
    details: {
      adminRoles,
      permissionCount,
      authenticationMethod: "totp_enrollment",
    },
  }).catch(() => {});

  await recordAuditLog({
    req,
    actor: user,
    action: "admin.mfa_enrolled",
    targetType: "auth",
    targetId: String(user._id),
    newState: { twoFactorEnabled: true },
  }).catch(() => {});

  return {
    user,
    accessToken,
    refreshToken,
    recoveryCodes: codes,
  };
};

export const disable2FA = async ({ userId, code }) => {
  validateTotpCodeInput(
    code,
    "Current authenticator code is required to disable 2FA.",
  );

  const user = await userRepository.findById(userId).select("+twoFactorSecret");

  if (isAdminAccount(user)) {
    throw new ApiError(
      StatusCodes.FORBIDDEN,
      "Administrators cannot disable mandatory two-factor authentication.",
    );
  }

  if (!user.twoFactorEnabled) {
    throw new ApiError(StatusCodes.CONFLICT, AUTH_MESSAGES.TWO_FA_NOT_ENABLED);
  }

  checkRateLimit(userId);

  const valid = verifyTotpToken(String(code).trim(), user.twoFactorSecret);
  if (!valid) {
    recordFail(userId);
    throw new ApiError(StatusCodes.UNAUTHORIZED, "Invalid authenticator code.");
  }

  clearFail(userId);

  user.twoFactorEnabled = false;
  user.twoFactorSecret = undefined;
  user.recoveryCodes = [];
  await user.save({ validateBeforeSave: false });

  notificationService
    .dispatchNotification({
      recipientId: userId,
      category: "security",
      type: "security_2fa_disabled",
      title: "Two-Factor Authentication Disabled",
      body: "2FA protection was disabled for your account.",
      priority: "critical",
      data: { timestamp: new Date().toISOString() },
    })
    .catch(() => {});
};

export const regenerateRecoveryCodes = async ({ userId, code }) => {
  validateTotpCodeInput(code, "Current authenticator code is required.");

  const user = await userRepository.findById(userId).select(
    "+twoFactorSecret +recoveryCodes",
  );

  if (!user.twoFactorEnabled) {
    throw new ApiError(StatusCodes.CONFLICT, AUTH_MESSAGES.TWO_FA_NOT_ENABLED);
  }

  checkRateLimit(userId);

  const valid = verifyTotpToken(String(code).trim(), user.twoFactorSecret);
  if (!valid) {
    recordFail(userId);
    throw new ApiError(StatusCodes.UNAUTHORIZED, "Invalid authenticator code.");
  }

  clearFail(userId);

  const { codes, hashes } = await generateRecoveryCodes();
  user.recoveryCodes = hashes;
  await user.save({ validateBeforeSave: false });

  return {
    recoveryCodes: codes,
    warning: AUTH_MESSAGES.RECOVERY_CODES_REGEN_WARNING,
  };
};

const twoFactorService = {
  setup2FA,
  enable2FA,
  verifyLogin2FA,
  disable2FA,
  regenerateRecoveryCodes,
};

export default twoFactorService;
