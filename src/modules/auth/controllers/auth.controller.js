import asyncHandler from "../../../middlewares/asyncHandler.middleware.js";
import { StatusCodes } from "http-status-codes";
import ApiResponse from "../../../shared/responses/api-response.js";
import ApiError from "../../../shared/errors/api-error.js";
import { getIp } from "../../../shared/utils/device-info.js";
import { buildAuthUserPayload } from "../helpers/auth-payload.helper.js";
import {
  setAuthCookies,
  clearAuthCookies,
} from "../helpers/auth-cookies.helper.js";
import * as authService from "../services/auth.service.js";
import * as passwordService from "../services/password.service.js";
import * as tokenService from "../services/token.service.js";

const FORBIDDEN_REGISTER_FIELDS = [
  "role",
  "adminRole",
  "adminRoles",
  "adminPermissions",
  "adminPermissionDenials",
  "adminAuthorizationVersion",
  "adminActivatedAt",
  "adminActivatedBy",
  "adminDeactivatedAt",
  "adminDeactivatedBy",
  "twoFactorEnabled",
  "status",
];

const sessionContext = (req) => ({
  userAgent: req.headers["user-agent"],
  ip: getIp(req),
  clientDevice: req.body?.device ?? null,
  deviceId:
    req.headers?.["x-device-id"] ||
    req.body?.device?.deviceId ||
    req.body?.deviceId ||
    null,
});

export const registerUser = asyncHandler(async (req, res) => {
  const rawBody = req.body && typeof req.body === "object" ? req.body : {};
  const tamperedField = FORBIDDEN_REGISTER_FIELDS.find((f) =>
    Object.prototype.hasOwnProperty.call(rawBody, f),
  );
  if (tamperedField) {
    throw new ApiError(
      StatusCodes.FORBIDDEN,
      `Privileged field "${tamperedField}" is prohibited during public registration.`,
    );
  }

  const { user, accessToken, refreshToken, deviceTrustStatus, deviceId } =
    await authService.register({
      fullName: req.body.fullName,
      email: req.body.email,
      password: req.body.password,
      file: req.file,
      username: req.body.username,
      referralCode: req.body.referralCode || req.body.ref || null,
      ...sessionContext(req),
    });

  setAuthCookies(res, accessToken, refreshToken);

  return new ApiResponse(
    StatusCodes.CREATED,
    buildAuthUserPayload(
      user,
      { accessToken, refreshToken },
      {
        deviceTrust: {
          deviceId: deviceId || null,
          status: deviceTrustStatus || "verified",
          requiresVerification: deviceTrustStatus === "pending_verification",
        },
      },
    ),
    "User registered successfully",
  ).send(res);
});

export const loginUser = asyncHandler(async (req, res) => {
  const result = await authService.login({
    email: req.body.email,
    password: req.body.password,
    ...sessionContext(req),
  });

  if (result.mfaEnrollmentRequired) {
    return new ApiResponse(
      StatusCodes.OK,
      {
        mfaEnrollmentRequired: true,
        enrollmentToken: result.enrollmentToken,
        qrCodeDataUrl: result.qrCodeDataUrl,
        secret: result.secret,
        accountType: "admin",
        nextStep: "ENROLL_MFA",
      },
      "Mandatory administrator MFA enrollment is required before access is granted.",
    ).send(res);
  }

  if (result.twoFactorRequired) {
    return new ApiResponse(
      StatusCodes.OK,
      {
        twoFactorRequired: true,
        challengeToken: result.challengeToken,
        accountType: result.accountType || "user",
        nextStep: "VERIFY_MFA",
      },
      "Two-factor verification required.",
    ).send(res);
  }

  setAuthCookies(res, result.accessToken, result.refreshToken);

  return new ApiResponse(
    StatusCodes.OK,
    buildAuthUserPayload(
      result.user,
      { accessToken: result.accessToken, refreshToken: result.refreshToken },
      {
        twoFactorEnabled: Boolean(result.user.twoFactorEnabled),
        loginAlerts: result.user.loginAlerts,
        deviceTrust: {
          deviceId: result.deviceId || null,
          status: result.deviceTrustStatus || "verified",
          requiresVerification: result.deviceTrustStatus === "pending_verification",
        },
      },
    ),
    "User login successfully",
  ).send(res);
});

export const refreshToken = asyncHandler(async (req, res) => {
  const tokens = await tokenService.rotateTokens(
    tokenService.extractRefreshToken(req),
    {
      callerDeviceId: req.headers?.["x-device-id"] || req.body?.deviceId || null,
    },
  );

  setAuthCookies(res, tokens.accessToken, tokens.refreshToken);

  return new ApiResponse(
    StatusCodes.OK,
    { token: tokens },
    "Tokens refreshed successfully.",
  ).send(res);
});

export const logoutUser = asyncHandler(async (req, res) => {
  const result = await authService.logout({
    accessToken:
      req.cookies?.accessToken ||
      req.header("Authorization")?.replace("Bearer ", ""),
    refreshToken: tokenService.extractRefreshToken(req),
    deviceId: req.body?.deviceId || req.headers["x-device-id"] || null,
  });

  clearAuthCookies(res);

  return new ApiResponse(StatusCodes.OK, null, result.message).send(res);
});

export const checkAuth = asyncHandler(async (req, res) => {
  const { user, extras } = await authService.getAuthSession(req.user);
  return new ApiResponse(
    StatusCodes.OK,
    buildAuthUserPayload(
      user,
      req.token ? { accessToken: req.token } : null,
      {
        ...extras,
        deviceTrust: {
          deviceId: req.deviceId || null,
          status: req.deviceTrustStatus || "legacy_untracked",
          requiresVerification: req.deviceTrustStatus === "pending_verification",
        },
      },
    ),
    "Authenticated user fetched successfully",
  ).send(res);
});

export const forgotPassword = asyncHandler(async (req, res) => {
  const result = await passwordService.requestPasswordReset({
    email: req.body.email,
    platform: req.body.platform,
  });

  return new ApiResponse(StatusCodes.OK, null, result.message).send(res);
});

export const openAppResetPassword = asyncHandler(async (req, res) => {
  const html = passwordService.getOpenAppResetHtml(req.params.token);

  res.set({
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
  });

  return res.status(StatusCodes.OK).type("html").send(html);
});

export const resetPassword = asyncHandler(async (req, res) => {
  const result = await passwordService.resetPassword({
    token: req.params.token,
    password: req.body.password,
    confirmPassword: req.body.confirmPassword,
  });

  return new ApiResponse(StatusCodes.OK, null, result.message).send(res);
});

export const changePassword = asyncHandler(async (req, res) => {
  const result = await passwordService.changePassword({
    userId: req.user._id,
    currentSessionId: req.sessionId,
    currentPassword: req.body.currentPassword,
    newPassword: req.body.newPassword,
    confirmPassword: req.body.confirmPassword,
  });

  if (result.token?.accessToken && result.token?.refreshToken) {
    setAuthCookies(res, result.token.accessToken, result.token.refreshToken);
  }

  return new ApiResponse(
    StatusCodes.OK,
    result.token ? { token: result.token } : null,
    result.message,
  ).send(res);
});

export const verifyPassword = asyncHandler(async (req, res) => {
  const result = await passwordService.verifyPassword({
    userId: req.user._id,
    password: req.body.password,
  });

  return new ApiResponse(
    StatusCodes.OK,
    result,
    "Password verified successfully.",
  ).send(res);
});

export const updateLoginAlerts = asyncHandler(async (req, res) => {
  const result = await authService.updateLoginAlerts({
    userId: req.user._id,
    enabled: req.body.enabled,
  });

  return new ApiResponse(
    StatusCodes.OK,
    result,
    `Login alerts ${result.loginAlerts ? "enabled" : "disabled"}.`,
  ).send(res);
});

const authController = {
  registerUser,
  loginUser,
  refreshToken,
  logoutUser,
  checkAuth,
  forgotPassword,
  openAppResetPassword,
  resetPassword,
  changePassword,
  verifyPassword,
  updateLoginAlerts,
};

export default authController;
