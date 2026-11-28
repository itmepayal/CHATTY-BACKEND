import crypto from "crypto";
import { z } from "zod";
import { StatusCodes } from "http-status-codes";
import asyncHandler from "../../../middlewares/asyncHandler.middleware.js";
import ApiResponse from "../../../shared/responses/api-response.js";
import ApiError from "../../../shared/errors/api-error.js";
import User from "../../users/models/users.model.js";
import BootstrapState from "./bootstrap-state.model.js";
import { generateSecret, encryptSecret, verifyTotpToken } from "../../auth/helpers/totp.js";
import { recordAuditLog } from "../audit/services/admin-audit.service.js";
import { recordSecurityEvent } from "../security/services/security-event.service.js";

export const bootstrapSchema = z.object({
  bootstrapSecret: z.string().min(16, "Invalid bootstrap secret."),
  email: z.string().trim().email(),
  password: z.string().min(6),
  totpCode: z.string().trim().optional(),
});

const timingSafeMatch = (provided, expected) => {
  const a = Buffer.from(String(provided || ""), "utf8");
  const b = Buffer.from(String(expected || ""), "utf8");
  if (a.length !== b.length || b.length === 0) return false;
  return crypto.timingSafeEqual(a, b);
};

export const getBootstrapStatus = asyncHandler(async (_req, res) => {
  const state = await BootstrapState.findOne({ key: "super_admin_bootstrap" })
    .select("completed completedAt")
    .lean();
  const existingSuperAdmin = await User.exists({
    role: "admin",
    status: "active",
    $or: [{ adminRoles: "super_admin" }, { adminRole: "super_admin" }],
  });

  return new ApiResponse(
    StatusCodes.OK,
    {
      completed: Boolean(state?.completed || existingSuperAdmin),
      completedAt: state?.completedAt || null,
    },
    "Bootstrap status checked.",
  ).send(res);
});

export const bootstrapSuperAdmin = asyncHandler(async (req, res) => {
  const configuredSecret = process.env.ADMIN_BOOTSTRAP_SECRET;
  if (!configuredSecret || configuredSecret.length < 16) {
    throw new ApiError(
      StatusCodes.SERVICE_UNAVAILABLE,
      "Super Admin bootstrap is not configured on this server.",
    );
  }

  const { bootstrapSecret, email, password, totpCode } = req.body;

  if (!timingSafeMatch(bootstrapSecret, configuredSecret)) {
    await recordSecurityEvent({
      req,
      type: "unauthorized_admin_attempt",
      severity: "critical",
      email,
      details: { source: "bootstrap", reason: "invalid_secret" },
    });
    await recordAuditLog({
      req,
      action: "bootstrap.failed",
      targetType: "auth",
      failureCode: "INVALID_BOOTSTRAP_SECRET",
      status: "failure",
      metadata: { email },
    }).catch(() => {});
    throw new ApiError(StatusCodes.FORBIDDEN, "Bootstrap authorization denied.");
  }

  // Ensure singleton doc exists, then atomically claim lock
  await BootstrapState.updateOne(
    { key: "super_admin_bootstrap" },
    { $setOnInsert: { key: "super_admin_bootstrap", completed: false, inProgress: false } },
    { upsert: true },
  );

  const lock = await BootstrapState.findOneAndUpdate(
    { key: "super_admin_bootstrap", completed: false, inProgress: false },
    {
      $set: { inProgress: true, lastAttemptAt: new Date() },
      $inc: { attemptCount: 1 },
    },
    { new: true },
  );

  if (!lock) {
    throw new ApiError(
      StatusCodes.CONFLICT,
      "Super Admin bootstrap has already been completed or is currently in progress.",
    );
  }

  try {
    const existingSuperAdmin = await User.exists({
      role: "admin",
      status: "active",
      $or: [{ adminRoles: "super_admin" }, { adminRole: "super_admin" }],
    });
    if (existingSuperAdmin) {
      throw new ApiError(
        StatusCodes.CONFLICT,
        "An active Super Admin already exists. Bootstrap cannot run again.",
      );
    }

    const user = await User.findOne({ email: email.toLowerCase() }).select(
      "+password +twoFactorSecret +twoFactorPendingSecret",
    );
    if (!user || !(await user.isPassword(password))) {
      throw new ApiError(StatusCodes.UNAUTHORIZED, "Invalid target account credentials.");
    }
    if (user.status !== "active") {
      throw new ApiError(StatusCodes.FORBIDDEN, "Target account must be active.");
    }

    // Super Admin must enroll & verify mandatory 2FA during bootstrap
    let totpVerified = false;
    if (user.twoFactorEnabled && user.twoFactorSecret) {
      totpVerified = Boolean(totpCode && verifyTotpToken(totpCode, user.twoFactorSecret));
      if (!totpVerified) {
        throw new ApiError(
          StatusCodes.FORBIDDEN,
          "Valid 2FA authenticator code is required for this 2FA-enabled account.",
        );
      }
    } else if (user.twoFactorPendingSecret && totpCode) {
      totpVerified = verifyTotpToken(totpCode, user.twoFactorPendingSecret);
      if (!totpVerified) {
        throw new ApiError(StatusCodes.UNAUTHORIZED, "Invalid verification code for pending 2FA setup.");
      }
      user.twoFactorSecret = user.twoFactorPendingSecret;
      user.twoFactorPendingSecret = undefined;
      user.twoFactorEnabled = true;
      user.twoFactorEnrolledAt = new Date();
    } else {
      // Generate pending 2FA secret so operator can verify in second step; release inProgress lock
      const rawSecret = generateSecret();
      user.twoFactorPendingSecret = encryptSecret(rawSecret);
      await user.save({ validateBeforeSave: false });
      await BootstrapState.updateOne(
        { key: "super_admin_bootstrap" },
        { $set: { inProgress: false } },
      );

      return new ApiResponse(
        StatusCodes.ACCEPTED,
        {
          twoFactorEnrollmentRequired: true,
          secret: rawSecret,
          message: "Enroll authenticator app with this secret and resubmit bootstrap with totpCode.",
        },
        "2FA enrollment step required before activating Super Admin.",
      ).send(res);
    }

    const now = new Date();
    user.role = "admin";
    user.adminRoles = ["super_admin"];
    user.adminRole = "super_admin";
    user.adminPermissions = [];
    user.adminPermissionDenials = [];
    user.adminAuthorizationVersion = (user.adminAuthorizationVersion || 0) + 1;
    user.adminActivatedAt = now;
    user.tokenVersion = (user.tokenVersion || 0) + 1;
    await user.save();

    await BootstrapState.updateOne(
      { key: "super_admin_bootstrap" },
      {
        $set: {
          completed: true,
          inProgress: false,
          completedAt: now,
          bootstrapAdminId: user._id,
        },
      },
    );

    await recordAuditLog({
      req,
      actor: user,
      action: "bootstrap.succeeded",
      targetType: "user",
      targetId: String(user._id),
      newState: { role: "admin", adminRoles: ["super_admin"], twoFactorEnabled: true },
    });

    return new ApiResponse(
      StatusCodes.CREATED,
      {
        bootstrapped: true,
        admin: {
          id: String(user._id),
          email: user.email,
          role: user.role,
          adminRoles: user.adminRoles,
          twoFactorEnabled: user.twoFactorEnabled,
        },
      },
      "Super Admin bootstrap completed successfully.",
    ).send(res);
  } catch (err) {
    await BootstrapState.updateOne(
      { key: "super_admin_bootstrap", completed: false },
      { $set: { inProgress: false } },
    ).catch(() => {});
    await recordAuditLog({
      req,
      action: "bootstrap.failed",
      targetType: "auth",
      failureCode: "BOOTSTRAP_ERROR",
      status: "failure",
      metadata: { email, reason: err?.message },
    }).catch(() => {});
    throw err;
  }
});
