import jwt from "jsonwebtoken";
import { StatusCodes } from "http-status-codes";
import ApiError from "../../../shared/errors/api-error.js";
import * as userRepository from "../../users/repositories/user.repository.js";
import * as sessionRepository from "../repositories/session.repository.js";
import {
  uploadFileToCloudinary,
  deleteFileToCloudinary,
} from "../../../config/cloudinary.config.js";
import {
  signChallengeToken,
  signAdminMfaEnrollmentToken,
} from "../helpers/totp.js";
import { createLoginSession } from "./session.service.js";
import { setup2FA } from "./twoFactor.service.js";
import { isAdminAccount, validateUserRoleInvariants } from "../../admin/rbac/permission.service.js";
import { emitAdminEvent } from "../../admin/socket/admin.socket.js";
import { getPlatformSettings } from "../../admin/settings/settings.service.js";
import {
  accessToken as accessTokenSecret,
  refreshTokenSecret,
  AUTH_MESSAGES,
} from "../constants/auth.constants.js";
import {
  normalizeEmail,
  normalizeUsername,
  validateRegisterInput,
  validateLoginInput,
  validateLoginAlertsInput,
} from "../validations/auth.validation.js";
import {
  disconnectUserSession,
  emitToUserSession,
} from "../../../infrastructure/socket/socket.js";
import { revokePushEndpointsByDevice } from "../../notifications/services/push-outbox.service.js";
import * as coinEconomyService from "../../gifts/services/coin-economy.service.js";

export const register = async ({
  fullName,
  username,
  email,
  password,
  file,
  userAgent,
  ip,
  clientDevice = null,
  deviceId = null,
  referralCode = null,
}) => {
  const platformSettings = await getPlatformSettings({
    fresh: true,
    failClosedSecurity: true,
  });
  if (!platformSettings || platformSettings.registrationEnabled !== true) {
    const err = new ApiError(
      StatusCodes.FORBIDDEN,
      "New user registration is currently disabled.",
    );
    err.errorCode = "REGISTRATION_DISABLED";
    throw err;
  }

  const normalisedEmail = normalizeEmail(email);
  const normalisedUsername = normalizeUsername(username);

  validateRegisterInput({
    fullName,
    username: normalisedUsername,
    email: normalisedEmail,
    password,
    file,
  });

  const userExists = await userRepository.findByEmail(normalisedEmail);
  if (userExists) {
    throw new ApiError(StatusCodes.CONFLICT, "Email already registered.");
  }

  const usernameTaken = await userRepository.findByUsername(normalisedUsername);
  if (usernameTaken) {
    throw new ApiError(StatusCodes.CONFLICT, "Username already taken.");
  }

  const avatar = await uploadFileToCloudinary(file.path);
  if (!avatar?.public_id || !avatar.secure_url) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Failed to upload avatar.");
  }

  let user;
  let sessionResult;

  try {
    user = await userRepository.createUser({
      fullName: fullName.trim(),
      username: normalisedUsername,
      email: normalisedEmail,
      password,
      role: "user",
      adminRoles: [],
      adminRole: null,
      adminPermissions: [],
      adminPermissionDenials: [],
      avatar: {
        public_id: avatar.public_id,
        url: avatar.secure_url,
      },
    });

    if (referralCode) {
      await coinEconomyService.attachReferral({ inviterCode: referralCode, inviteeId: user._id }).catch((error) => {
        console.warn("[CoinEconomy] Referral attribution could not be saved:", error?.message || error);
      });
    }

    sessionResult = await createLoginSession(user, {
      userAgent,
      ip,
      clientDevice,
      deviceId,
    });
    emitAdminEvent("admin:users", "admin:user:registered", {
      userId: String(user._id),
      username: user.username,
      fullName: user.fullName,
    });
  } catch (err) {
    if (avatar?.public_id) {
      await deleteFileToCloudinary(avatar.public_id, "image").catch(() => {});
    }

    if (err?.code === 11000) {
      const field = Object.keys(err.keyPattern || err.keyValue || {})[0];
      throw new ApiError(
        StatusCodes.CONFLICT,
        field === "username"
          ? "Username already taken."
          : "Email already registered.",
      );
    }
    throw err;
  }

  return {
    user,
    accessToken: sessionResult.accessToken,
    refreshToken: sessionResult.refreshToken,
    deviceTrustStatus: sessionResult.deviceTrustStatus,
    deviceId: sessionResult.deviceId,
  };
};

export const login = async ({
  email,
  password,
  userAgent,
  ip,
  clientDevice = null,
  deviceId = null,
}) => {
  const normalisedEmail = normalizeEmail(email);
  validateLoginInput({ email: normalisedEmail, password });

  const user =
    await userRepository.findByEmailWithLoginSecrets(normalisedEmail);

  const INVALID_CREDENTIALS = AUTH_MESSAGES.INVALID_CREDENTIALS;

  if (!user) {
    throw new ApiError(StatusCodes.UNAUTHORIZED, INVALID_CREDENTIALS);
  }

  const isMatch = await user.isPassword(password);
  if (!isMatch) {
    throw new ApiError(StatusCodes.UNAUTHORIZED, INVALID_CREDENTIALS);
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

    const settings = await getPlatformSettings({
      fresh: true,
      failClosedSecurity: true,
    });
    const mfaRequired =
      settings?.requireAdmin2FA !== false ||
      process.env.ADMIN_REQUIRE_2FA === "true";

    if (!user.twoFactorEnabled && mfaRequired) {
      const mfaSetup = await setup2FA(user._id);
      const enrollmentToken = signAdminMfaEnrollmentToken(user);
      return {
        mfaEnrollmentRequired: true,
        enrollmentToken,
        qrCodeDataUrl: mfaSetup.qrCodeUrl,
        secret: String(mfaSetup.manualKey || "").replace(/\s+/g, ""),
        accountType: "admin",
      };
    }

    if (user.twoFactorEnabled) {
      const challengeToken = signChallengeToken(user);
      return {
        twoFactorRequired: true,
        challengeToken,
        accountType: "admin",
      };
    }

    const sessionRes = await createLoginSession(user, {
      userAgent,
      ip,
      clientDevice,
      deviceId,
      adminAuthorizationVersion: user.adminAuthorizationVersion ?? 0,
    });
    await user
      .updateOne({ $set: { lastLoginAt: new Date(), lastAdminLoginAt: new Date() } })
      .catch(() => {});
    return {
      twoFactorRequired: false,
      user,
      accessToken: sessionRes.accessToken,
      refreshToken: sessionRes.refreshToken,
      deviceTrustStatus: sessionRes.deviceTrustStatus,
      deviceId: sessionRes.deviceId,
      accountType: "admin",
    };
  }

  if (user.twoFactorEnabled) {
    const challengeToken = signChallengeToken(user);
    return {
      twoFactorRequired: true,
      challengeToken,
      accountType: "user",
    };
  }

  const sessionRes = await createLoginSession(user, {
    userAgent,
    ip,
    clientDevice,
    deviceId,
  });

  await user.updateOne({ $set: { lastLoginAt: new Date() } }).catch(() => {});
  await coinEconomyService.awardDailyLogin(user._id).catch((error) => {
    console.warn("[CoinEconomy] Daily login reward could not be issued:", error?.message || error);
  });

  return {
    twoFactorRequired: false,
    user,
    accessToken: sessionRes.accessToken,
    refreshToken: sessionRes.refreshToken,
    deviceTrustStatus: sessionRes.deviceTrustStatus,
    deviceId: sessionRes.deviceId,
  };
};

export const logout = async ({
  accessToken: rawAccessToken,
  refreshToken: rawRefreshToken,
  deviceId = null,
}) => {
  let targetSessionId = null;
  let userId = null;

  if (rawAccessToken) {
    try {
      const decoded = jwt.verify(rawAccessToken, accessTokenSecret);
      targetSessionId = decoded.sessionId || null;
      userId = decoded.id;
    } catch {}
  }

  if (!targetSessionId && rawRefreshToken) {
    try {
      const decodedRefresh = jwt.verify(rawRefreshToken, refreshTokenSecret);
      targetSessionId = decodedRefresh.sessionId || null;
      userId = userId || decodedRefresh.id;
    } catch {}
  }

  if (!targetSessionId && rawAccessToken) {
    try {
      const decodedAny = jwt.decode(rawAccessToken);
      if (decodedAny?.sessionId) {
        targetSessionId = decodedAny.sessionId;
        userId = userId || decodedAny.id;
      }
    } catch {}
  }

  if (targetSessionId) {
    await sessionRepository.revokeById(targetSessionId).catch(() => {});
    if (userId) {
      await emitToUserSession(userId, targetSessionId, "session:revoked", {
        sessionId: targetSessionId,
      });
      await disconnectUserSession(userId, targetSessionId);
    }
  }
  if (userId && deviceId) {
    await revokePushEndpointsByDevice(userId, deviceId, "user_logout").catch(() => {});
  }

  return { message: AUTH_MESSAGES.LOGOUT_SUCCESS };
};

export const getAuthenticatedUser = (user) => {
  if (!user) {
    throw new ApiError(
      StatusCodes.UNAUTHORIZED,
      AUTH_MESSAGES.NOT_AUTHENTICATED,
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

  return user;
};

export const getAuthSession = async (user) => {
  const safeUser = getAuthenticatedUser(user);

  const tf = await userRepository.findByEmailWithLoginSecrets(safeUser._id);

  const extras = {
    status: safeUser.status || "active",
    twoFactorEnabled: tf?.twoFactorEnabled ?? false,
    loginAlerts: tf?.loginAlerts ?? true,
    twoFactor: {
      enabled: tf?.twoFactorEnabled ?? false,
      setupPending: tf?.twoFactorSetupPending ?? false,
      recoveryCodesRemaining: tf?.recoveryCodesRemaining ?? 0,
    },
  };

  return { user: safeUser, extras };
};

export const updateLoginAlerts = async ({ userId, enabled }) => {
  validateLoginAlertsInput(enabled);

  await userRepository.findByIdAndUpdate(userId, { loginAlerts: enabled });

  return { loginAlerts: enabled };
};

const authService = {
  register,
  login,
  logout,
  getAuthenticatedUser,
  updateLoginAlerts,
  getAuthSession,
};

export default authService;
