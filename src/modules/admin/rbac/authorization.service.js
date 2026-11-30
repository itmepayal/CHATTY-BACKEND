import { StatusCodes } from "http-status-codes";
import ApiError from "../../../shared/errors/api-error.js";
import User from "../../users/models/users.model.js";
import Session from "../../auth/models/session.model.js";
import {
  getNormalizedUserAdminRoles,
  isAdminAccount,
  resolveEffectivePermissions,
  userHasAllPermissions,
  validateUserRoleInvariants,
} from "./permission.service.js";
import { getPlatformSettings } from "../settings/settings.service.js";

/**
 * Authorizes an incoming admin request using fail-closed database verification.
 * Never trusts JWT role claims alone.
 */
export const authorizeAdminRequest = async ({ userId, sessionId = null }) => {
  let user;
  let session = null;

  try {
    user = await User.findById(userId)
      .select(
        "fullName email username avatar role adminRole adminRoles adminPermissions adminPermissionDenials adminAuthorizationVersion status twoFactorEnabled twoFactorEnrolledAt lastLoginAt lastAdminLoginAt",
      )
      .lean();

    if (sessionId) {
      session = await Session.findById(sessionId)
        .select("userId revoked expiresAt adminAuthorizationVersion mfaVerifiedAt")
        .lean();
    }
  } catch {
    // Fail-closed when authorization store is unavailable
    throw new ApiError(
      StatusCodes.SERVICE_UNAVAILABLE,
      "Authorization service unavailable. Access denied.",
    );
  }

  if (!user) {
    throw new ApiError(StatusCodes.UNAUTHORIZED, "User not found.");
  }

  if (user.status !== "active") {
    throw new ApiError(
      StatusCodes.FORBIDDEN,
      `Your account status is ${user.status}.`,
    );
  }

  if (!isAdminAccount(user)) {
    throw new ApiError(
      StatusCodes.FORBIDDEN,
      "Administrative privileges required.",
    );
  }

  const roleCheck = validateUserRoleInvariants(user);
  if (!roleCheck.valid) {
    throw new ApiError(
      StatusCodes.FORBIDDEN,
      roleCheck.reason || "Invalid administrative role configuration.",
    );
  }

  if (sessionId) {
    if (!session || session.revoked || session.expiresAt < new Date()) {
      throw new ApiError(
        StatusCodes.UNAUTHORIZED,
        "Administrative session has been revoked or expired.",
      );
    }
    if (String(session.userId) !== String(user._id)) {
      throw new ApiError(StatusCodes.UNAUTHORIZED, "Invalid session owner.");
    }
    const currentAuthVer = user.adminAuthorizationVersion ?? 0;
    if (
      session.adminAuthorizationVersion !== null &&
      session.adminAuthorizationVersion !== undefined &&
      session.adminAuthorizationVersion < currentAuthVer
    ) {
      throw new ApiError(
        StatusCodes.UNAUTHORIZED,
        "Administrative authorization privileges have changed. Please sign in again.",
      );
    }
  }

  const settings = await getPlatformSettings({
    fresh: true,
    failClosedSecurity: true,
  });
  const mfaRequired =
    settings?.requireAdmin2FA !== false ||
    process.env.ADMIN_REQUIRE_2FA === "true";

  if (mfaRequired) {
    if (!user.twoFactorEnabled) {
      const err = new ApiError(
        StatusCodes.FORBIDDEN,
        "Mandatory two-factor authentication must be enrolled for administrative access.",
      );
      err.errorCode = "ADMIN_2FA_ENROLLMENT_REQUIRED";
      throw err;
    }

    if (!sessionId || !session?.mfaVerifiedAt) {
      const err = new ApiError(
        StatusCodes.FORBIDDEN,
        "Administrative session requires completed two-factor authentication. Please sign in again.",
      );
      err.errorCode = "ADMIN_2FA_SESSION_REQUIRED";
      throw err;
    }
  }

  const adminRoles = getNormalizedUserAdminRoles(user);
  const permissions = resolveEffectivePermissions(user);

  return {
    user,
    session,
    adminRoles,
    primaryRole: adminRoles[0] || null,
    permissions,
  };
};
