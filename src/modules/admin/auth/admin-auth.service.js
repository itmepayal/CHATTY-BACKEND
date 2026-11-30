import { StatusCodes } from "http-status-codes";
import ApiError from "../../../shared/errors/api-error.js";
import * as userRepository from "../../users/repositories/user.repository.js";
import { createLoginSession } from "../../auth/services/session.service.js";
import * as authService from "../../auth/services/auth.service.js";
import * as twoFactorService from "../../auth/services/twoFactor.service.js";
import tokenService from "../../auth/services/token.service.js";
import {
  verifyChallengeToken,
  verifyTotpToken,
  consumeRecoveryCode,
} from "../../auth/helpers/totp.js";
import {
  getNormalizedUserAdminRoles,
  isAdminAccount,
  resolveEffectivePermissions,
  validateUserRoleInvariants,
} from "../rbac/permission.service.js";
import { authorizeAdminRequest } from "../rbac/authorization.service.js";
import { getPlatformSettings } from "../settings/settings.service.js";
import { recordAuditLog } from "../audit/services/admin-audit.service.js";
import { recordSecurityEvent } from "../security/services/security-event.service.js";
import { disconnectAdminSockets } from "../socket/admin.socket.js";
import User from "../../users/models/users.model.js";
import Session from "../../auth/models/session.model.js";
import jwt from "jsonwebtoken";
import { accessToken as accessTokenSecret } from "../../auth/constants/auth.constants.js";

/**
 * Formats an admin user payload with canonical roles and authoritative permissions.
 */
export const formatAdminProfile = (user, extra = {}) => {
  const plain = typeof user?.toObject === "function" ? user.toObject() : { ...user };
  const adminRoles = getNormalizedUserAdminRoles(plain);
  const permissions = resolveEffectivePermissions(plain);
  return {
    id: String(plain._id || plain.id),
    _id: plain._id || plain.id,
    fullName: plain.fullName,
    email: plain.email,
    username: plain.username || null,
    avatar: plain.avatar || null,
    role: plain.role,
    adminRole: adminRoles[0] || null,
    adminRoles,
    permissions,
    status: plain.status || "active",
    twoFactorEnabled: Boolean(plain.twoFactorEnabled),
    lastLoginAt: plain.lastAdminLoginAt || plain.lastLoginAt || null,
    ...extra,
  };
};

export const loginAdmin = async ({ email, password, userAgent, ip, req }) => {
  const normalizedEmail = String(email || "").trim().toLowerCase();
  const user = await User.findOne({ email: normalizedEmail }).select(
    "+password +twoFactorSecret +tokenVersion",
  );

  if (!user) {
    await recordSecurityEvent({
      req,
      type: "admin_login_failed",
      severity: "medium",
      email: normalizedEmail,
      details: { reason: "unknown_email" },
    });
    await recordAuditLog({
      req,
      actorLabel: normalizedEmail || "anonymous",
      action: "admin.login_failed",
      targetType: "auth",
      status: "failure",
      failureCode: "UNKNOWN_EMAIL",
      metadata: { email: normalizedEmail },
    }).catch(() => {});
    throw new ApiError(StatusCodes.UNAUTHORIZED, "Invalid admin credentials.");
  }

  const isPasswordValid = await user.isPassword(password);
  if (!isPasswordValid) {
    await user.updateOne({ $inc: { failedLoginCount: 1 } }).catch(() => {});
    await recordSecurityEvent({
      req,
      type: "admin_login_failed",
      severity: "medium",
      userId: user._id,
      email: user.email,
      details: { reason: "wrong_password" },
    });
    await recordAuditLog({
      req,
      actor: user,
      action: "admin.login_failed",
      targetType: "auth",
      targetId: String(user._id),
      status: "failure",
      failureCode: "INVALID_PASSWORD",
    }).catch(() => {});
    throw new ApiError(StatusCodes.UNAUTHORIZED, "Invalid admin credentials.");
  }

  if (user.status && user.status !== "active") {
    await recordSecurityEvent({
      req,
      type: "admin_login_failed",
      severity: "high",
      userId: user._id,
      email: user.email,
      details: { reason: `account_${user.status}` },
    });
    throw new ApiError(StatusCodes.FORBIDDEN, `Account is ${user.status}.`);
  }

  const roleCheck = validateUserRoleInvariants(user);
  if (!isAdminAccount(user) || !roleCheck.valid) {
    await recordSecurityEvent({
      req,
      type: "unauthorized_admin_attempt",
      severity: "high",
      userId: user._id,
      email: user.email,
      details: { role: user.role, reason: roleCheck.reason },
    });
    throw new ApiError(
      StatusCodes.FORBIDDEN,
      roleCheck.valid ? "Administrative privileges required." : roleCheck.reason,
    );
  }

  const settings = await getPlatformSettings({
    fresh: true,
    failClosedSecurity: true,
  });
  const mfaRequired =
    settings?.requireAdmin2FA !== false ||
    process.env.ADMIN_REQUIRE_2FA === "true";

  if (!user.twoFactorEnabled && mfaRequired) {
    const mfaSetup = await twoFactorService.setup2FA(user._id);
    const { signAdminMfaEnrollmentToken } = await import("../../auth/helpers/totp.js");
    const enrollmentToken = signAdminMfaEnrollmentToken(user);
    return {
      mfaEnrollmentRequired: true,
      enrollmentToken,
      qrCodeDataUrl: mfaSetup.qrCodeUrl,
      secret: String(mfaSetup.manualKey || "").replace(/\s+/g, ""),
      nextStep: "ENROLL_MFA",
    };
  }

  if (user.twoFactorEnabled) {
    const loginResult = await authService.login({
      email: normalizedEmail,
      password,
      userAgent,
      ip,
    });
    return {
      twoFactorRequired: true,
      challengeToken: loginResult.challengeToken,
    };
  }

  const now = new Date();
  const { accessToken, refreshToken } = await createLoginSession(user, {
    userAgent,
    ip,
    adminAuthorizationVersion: user.adminAuthorizationVersion ?? 0,
  });
  await user
    .updateOne({ $set: { lastLoginAt: now, lastAdminLoginAt: now, failedLoginCount: 0 } })
    .catch(() => {});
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
      adminRoles: roleCheck.roles,
      permissionCount: resolveEffectivePermissions(user).length,
      authenticationMethod: "password",
    },
  }).catch(() => {});
  await recordAuditLog({
    req,
    actor: user,
    action: "admin.login",
    targetType: "auth",
    targetId: String(user._id),
    metadata: { adminRoles: roleCheck.roles, twoFactor: false },
  }).catch(() => {});
  return {
    twoFactorRequired: false,
    accessToken,
    refreshToken,
    user,
  };
};

export const enrollAdminMfa = async ({ enrollmentToken, code, userAgent, ip, req = null }) =>
  twoFactorService.completeAdminMfaEnrollment({
    enrollmentToken,
    code,
    userAgent,
    ip,
    req,
  });

export const verifyAdmin2FA = async ({
  challengeToken,
  code,
  useRecoveryCode,
  userAgent,
  ip,
  req,
}) => {
  const decoded = verifyChallengeToken(challengeToken);
  const candidate = await User.findById(decoded.id).select(
    "email role adminRole adminRoles adminPermissions adminPermissionDenials adminAuthorizationVersion status twoFactorEnabled",
  );
  const roleCheck = validateUserRoleInvariants(candidate);
  if (!candidate || !isAdminAccount(candidate) || !roleCheck.valid) {
    throw new ApiError(StatusCodes.FORBIDDEN, "Administrative privileges required.");
  }

  let result;
  try {
    result = await twoFactorService.verifyLogin2FA({
      challengeToken,
      code,
      useRecoveryCode,
      userAgent,
      ip,
      req,
    });
  } catch (err) {
    if (err?.statusCode !== StatusCodes.TOO_MANY_REQUESTS) {
      await recordSecurityEvent({
        req,
        actor: candidate,
        type: "admin_2fa_failed",
        severity: "medium",
        userId: candidate._id,
        email: candidate.email,
        ip,
        userAgent,
        details: {
          reason: err?.message || "2FA verification failed",
          adminRoles: roleCheck.roles,
        },
      });
      await recordAuditLog({
        req,
        actor: candidate,
        action: "admin.2fa_failed",
        targetType: "auth",
        targetId: String(candidate._id),
        status: "failure",
        failureCode: "INVALID_2FA_CODE",
      }).catch(() => {});
    }
    throw err;
  }

  await candidate
    .updateOne({
      $set: { lastLoginAt: new Date(), lastAdminLoginAt: new Date(), failedLoginCount: 0 },
    })
    .catch(() => {});

  return {
    ...result,
    user: candidate,
  };
};

export const reverifyAdminMfa = async ({ req, userId, sessionId, code, useRecoveryCode = false }) => {
  const user = await User.findById(userId).select(
    "+twoFactorSecret +recoveryCodes twoFactorEnabled status role",
  );
  if (!user || !user.twoFactorEnabled) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "2FA is not enabled for this administrator.");
  }

  if (useRecoveryCode) {
    const idx = await consumeRecoveryCode(String(code).trim(), user.recoveryCodes || []);
    if (idx === -1) {
      throw new ApiError(StatusCodes.UNAUTHORIZED, "Invalid recovery code.");
    }
    user.recoveryCodes.splice(idx, 1);
    user.markModified("recoveryCodes");
    await user.save({ validateBeforeSave: false });
  } else if (!verifyTotpToken(String(code).trim(), user.twoFactorSecret)) {
    throw new ApiError(StatusCodes.UNAUTHORIZED, "Invalid or expired 2FA code.");
  }

  const now = new Date();
  if (sessionId) {
    await Session.findByIdAndUpdate(sessionId, { $set: { mfaVerifiedAt: now } });
  }

  await recordAuditLog({
    req,
    actor: req.user,
    action: "admin.mfa_reverified",
    targetType: "auth",
    targetId: String(userId),
    metadata: { sessionId },
  });

  return { mfaVerifiedAt: now.toISOString() };
};

export const refreshAdminSession = async (rawRefreshToken) => {
  const tokens = await tokenService.rotateTokens(rawRefreshToken);
  const decoded = jwt.verify(tokens.accessToken, accessTokenSecret);
  const authCtx = await authorizeAdminRequest({
    userId: decoded.id,
    sessionId: decoded.sessionId || null,
  });
  return { tokens, user: authCtx.user };
};

export const logoutAdmin = async ({ req, accessToken, refreshToken }) => {
  const actor = req.user;
  const sessionId = req.sessionId || null;
  const result = await authService.logout({ accessToken, refreshToken });
  if (actor) {
    await disconnectAdminSockets(actor._id || actor.id, sessionId);
    await recordAuditLog({
      req,
      actor,
      action: "admin.logout",
      targetType: "auth",
      targetId: String(actor._id || actor.id),
      metadata: { sessionId },
    }).catch(() => {});
  }
  return result;
};

export const getAdminMe = async (user, sessionId) => {
  let session = null;
  if (sessionId) {
    session = await Session.findById(sessionId)
      .select("device ip lastActivity expiresAt createdAt mfaVerifiedAt adminAuthorizationVersion")
      .lean();
  }
  return formatAdminProfile(user, { session });
};
