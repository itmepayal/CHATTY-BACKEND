import { z } from "zod";
import asyncHandler from "../../../middlewares/asyncHandler.middleware.js";
import { StatusCodes } from "http-status-codes";
import ApiResponse from "../../../shared/responses/api-response.js";
import { getIp } from "../../../shared/utils/device-info.js";
import {
  setAuthCookies,
  clearAuthCookies,
} from "../../auth/helpers/auth-cookies.helper.js";
import tokenService from "../../auth/services/token.service.js";
import * as adminAuthService from "./admin-auth.service.js";

export const reverifyMfaSchema = z.object({
  code: z.string().trim().min(4),
  useRecoveryCode: z.boolean().optional().default(false),
});

const ctx = (req) => ({
  userAgent: req.headers["user-agent"],
  ip: getIp(req),
  req,
});

export const enrollAdminMfaSchema = z.object({
  enrollmentToken: z.string().trim().min(10),
  code: z.string().trim().min(6).max(8),
});

export const adminLogin = asyncHandler(async (req, res) => {
  const result = await adminAuthService.loginAdmin({
    email: req.body.email,
    password: req.body.password,
    ...ctx(req),
  });

  if (result.mfaEnrollmentRequired) {
    return new ApiResponse(
      StatusCodes.OK,
      {
        mfaEnrollmentRequired: true,
        enrollmentToken: result.enrollmentToken,
        qrCodeDataUrl: result.qrCodeDataUrl,
        secret: result.secret,
        nextStep: "ENROLL_MFA",
      },
      "Mandatory two-factor authentication enrollment is required.",
    ).send(res);
  }

  if (result.twoFactorRequired) {
    return new ApiResponse(
      StatusCodes.OK,
      {
        twoFactorRequired: true,
        challengeToken: result.challengeToken,
      },
      "Two-factor verification required.",
    ).send(res);
  }

  setAuthCookies(res, result.accessToken, result.refreshToken);

  return new ApiResponse(
    StatusCodes.OK,
    {
      admin: adminAuthService.formatAdminProfile(result.user),
      token: {
        accessToken: result.accessToken,
        refreshToken: result.refreshToken,
      },
    },
    "Admin login successful.",
  ).send(res);
});

export const enrollAdminMfa = asyncHandler(async (req, res) => {
  const result = await adminAuthService.enrollAdminMfa({
    enrollmentToken: req.body.enrollmentToken,
    code: req.body.code,
    userAgent: req.headers["user-agent"],
    ip: getIp(req),
  });

  setAuthCookies(res, result.accessToken, result.refreshToken);

  return new ApiResponse(
    StatusCodes.OK,
    {
      admin: adminAuthService.formatAdminProfile(result.user),
      token: {
        accessToken: result.accessToken,
        refreshToken: result.refreshToken,
      },
      recoveryCodes: result.recoveryCodes,
    },
    "Admin MFA enrolled and authenticated.",
  ).send(res);
});

export const adminVerify2FA = asyncHandler(async (req, res) => {
  const result = await adminAuthService.verifyAdmin2FA({
    challengeToken: req.body.challengeToken,
    code: req.body.code,
    useRecoveryCode: req.body.useRecoveryCode,
    ...ctx(req),
  });

  setAuthCookies(res, result.accessToken, result.refreshToken);

  return new ApiResponse(
    StatusCodes.OK,
    {
      admin: adminAuthService.formatAdminProfile(result.user),
      token: {
        accessToken: result.accessToken,
        refreshToken: result.refreshToken,
      },
    },
    "Admin two-factor authentication verified.",
  ).send(res);
});

export const reverifyAdminMfa = asyncHandler(async (req, res) => {
  const data = await adminAuthService.reverifyAdminMfa({
    req,
    userId: req.user._id || req.user.id,
    sessionId: req.sessionId,
    code: req.body.code,
    useRecoveryCode: req.body.useRecoveryCode,
  });
  return new ApiResponse(StatusCodes.OK, data, "MFA freshness verified.").send(res);
});

export const adminRefresh = asyncHandler(async (req, res) => {
  const rawToken = tokenService.extractRefreshToken(req);
  const { tokens, user } = await adminAuthService.refreshAdminSession(rawToken);
  setAuthCookies(res, tokens.accessToken, tokens.refreshToken);

  return new ApiResponse(
    StatusCodes.OK,
    {
      admin: adminAuthService.formatAdminProfile(user),
      token: tokens,
    },
    "Admin tokens refreshed.",
  ).send(res);
});

export const adminLogout = asyncHandler(async (req, res) => {
  const accessToken =
    req.cookies?.accessToken ||
    req.headers.authorization?.replace(/^Bearer\s+/i, "") ||
    req.token;
  const refreshToken = req.cookies?.refreshToken || req.body?.refreshToken;

  const result = await adminAuthService.logoutAdmin({
    req,
    accessToken,
    refreshToken,
  });

  clearAuthCookies(res);
  return new ApiResponse(StatusCodes.OK, result, "Admin logged out successfully.").send(res);
});

export const getAdminMe = asyncHandler(async (req, res) => {
  const admin = await adminAuthService.getAdminMe(req.user, req.sessionId);
  return new ApiResponse(StatusCodes.OK, { admin }, "Admin session fetched.").send(res);
});
