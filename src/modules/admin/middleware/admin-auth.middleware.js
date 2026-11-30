import { StatusCodes } from "http-status-codes";
import ApiError from "../../../shared/errors/api-error.js";
import { createRateLimiter, defaultUserKeyGenerator } from "../../../middlewares/rateLimit/rate-limit.factory.js";
import { authorizeAdminRequest } from "../rbac/authorization.service.js";
import {
  getNormalizedUserAdminRoles,
  isAdminAccount,
  resolveEffectivePermissions,
  userHasAllPermissions,
  userHasAnyPermission,
} from "../rbac/permission.service.js";
import { recordSecurityEvent } from "../security/services/security-event.service.js";
import { recordAuditLog } from "../audit/services/admin-audit.service.js";
import { getPlatformSettings } from "../settings/settings.service.js";

const DEFAULT_MFA_FRESH_WINDOW_MINUTES = Number(
  process.env.ADMIN_MFA_FRESH_WINDOW_MINUTES || 15,
);

export const adminRateLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  max: 180,
  keyGenerator: defaultUserKeyGenerator,
  message: "Too many administrative requests. Please slow down.",
});

export const adminLoginRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 25,
  message: "Too many admin login attempts. Please wait before retrying.",
});

export const adminSensitiveActionRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 40,
  keyGenerator: defaultUserKeyGenerator,
  message: "Rate limit exceeded for sensitive administrative operation.",
});

/**
 * Zero-Trust admin authentication + active account + session + authorizationVersion verification.
 */
export const requireAdminAuth = async (req, _res, next) => {
  try {
    if (!req.user) {
      return next(new ApiError(StatusCodes.UNAUTHORIZED, "Authentication required."));
    }

    const userId = req.user._id || req.user.id;
    const authCtx = await authorizeAdminRequest({
      userId,
      sessionId: req.sessionId || null,
    });

    req.user = { ...authCtx.user, id: String(authCtx.user._id) };
    req.adminRoles = authCtx.adminRoles;
    req.adminRole = authCtx.primaryRole;
    req.adminPermissions = authCtx.permissions;
    req.adminSession = authCtx.session;
    return next();
  } catch (err) {
    if (err?.statusCode === StatusCodes.FORBIDDEN) {
      await recordSecurityEvent({
        req,
        actor: req.user,
        type: "unauthorized_admin_attempt",
        severity: "low",
        details: { reason: err.message },
      });
    }
    return next(err);
  }
};

export const requireAdminAccess = requireAdminAuth;
export const requireAdmin = requireAdminAuth;

export const requireAdminStatus = (req, _res, next) => {
  if (!req.user || req.user.status !== "active" || !isAdminAccount(req.user)) {
    return next(new ApiError(StatusCodes.FORBIDDEN, "Active administrator account required."));
  }
  return next();
};

export const requireAdminSession = (req, _res, next) => {
  if (req.sessionId && (!req.adminSession || req.adminSession.revoked)) {
    return next(new ApiError(StatusCodes.UNAUTHORIZED, "Valid administrative session required."));
  }
  return next();
};

/**
 * Checks that the authenticated admin holds at least one of the listed roles.
 */
export const requireAnyAdminRole = (allowedRoles = []) => async (req, _res, next) => {
  const roles = req.adminRoles || getNormalizedUserAdminRoles(req.user);
  const ok = allowedRoles.some((r) => roles.includes(r));
  if (ok) return next();

  await recordSecurityEvent({
    req,
    actor: req.user,
    type: "privilege_escalation_attempt",
    severity: "critical",
    details: { allowedRoles, actorRoles: roles },
  });
  return next(new ApiError(StatusCodes.FORBIDDEN, "Insufficient administrative role."));
};

export const requireSuperAdmin = async (req, _res, next) => {
  const roles = req.adminRoles || getNormalizedUserAdminRoles(req.user);
  if (roles.includes("super_admin") && req.user?.status === "active") {
    return next();
  }

  await recordSecurityEvent({
    req,
    actor: req.user,
    type: "privilege_escalation_attempt",
    severity: "critical",
    details: { requiredRole: "super_admin", actorRoles: roles },
  });
  return next(
    new ApiError(
      StatusCodes.FORBIDDEN,
      "Only an active Super Admin may perform this operation.",
    ),
  );
};

/**
 * Enforces any of the supplied permissions (backwards compatible with requirePermission(string|string[])).
 */
export const requireAdminPermission = (requiredPermission) => async (req, _res, next) => {
  if (!req.user) {
    return next(new ApiError(StatusCodes.UNAUTHORIZED, "Authentication required."));
  }

  if (userHasAnyPermission(req.user, requiredPermission)) {
    return next();
  }

  await recordSecurityEvent({
    req,
    actor: req.user,
    type: "privilege_escalation_attempt",
    severity: "critical",
    details: {
      requiredPermission,
      actorRoles: req.adminRoles || getNormalizedUserAdminRoles(req.user),
    },
  });
  await recordAuditLog({
    req,
    action: "authorization.denied",
    targetType: "auth",
    targetId: String(req.user._id || req.user.id),
    failureCode: "FORBIDDEN_PERMISSION",
    status: "denied",
    metadata: { requiredPermission },
  }).catch(() => {});

  return next(
    new ApiError(
      StatusCodes.FORBIDDEN,
      "You do not have permission to perform this action.",
    ),
  );
};

export const requirePermission = requireAdminPermission;
export const requireAnyPermission = requireAdminPermission;

export const requireAllAdminPermissions = (permissions = []) => async (req, _res, next) => {
  if (!req.user) {
    return next(new ApiError(StatusCodes.UNAUTHORIZED, "Authentication required."));
  }

  if (userHasAllPermissions(req.user, permissions)) {
    return next();
  }

  await recordSecurityEvent({
    req,
    type: "privilege_escalation_attempt",
    severity: "high",
    details: { requiredAllPermissions: permissions, actorRoles: req.adminRoles || [] },
  });
  return next(
    new ApiError(StatusCodes.FORBIDDEN, "Missing required administrative permissions."),
  );
};

export const preventSelfPrivilegeEscalation = (paramName = "adminId") => (req, _res, next) => {
  const targetId = req.params?.[paramName] || req.params?.userId;
  const actorId = String(req.user?._id || req.user?.id || "");
  if (targetId && actorId && String(targetId) === actorId) {
    return next(
      new ApiError(
        StatusCodes.FORBIDDEN,
        "Self-privilege escalation or self-demotion is prohibited.",
      ),
    );
  }
  return next();
};

/**
 * Enforces recent MFA verification bound to current session for high-risk actions
 * when 2FA is enabled on the admin account or mandatory 2FA is configured.
 */
export const requireRecentMfa = async (req, _res, next) => {
  const user = req.user;
  if (!user) {
    return next(new ApiError(StatusCodes.UNAUTHORIZED, "Authentication required."));
  }

  let policyRequire2FA = process.env.ADMIN_REQUIRE_2FA === "true";
  try {
    const settings = await getPlatformSettings({
      fresh: true,
      failClosedSecurity: true,
    });
    if (settings?.requireAdmin2FA !== false) {
      policyRequire2FA = true;
    }
  } catch (err) {
    return next(err);
  }

  const mustCheck = Boolean(user.twoFactorEnabled) || policyRequire2FA;
  if (!mustCheck) {
    return next();
  }

  if (!user.twoFactorEnabled) {
    return next(
      new ApiError(
        StatusCodes.FORBIDDEN,
        "Two-factor authentication must be enrolled before performing high-risk operations.",
      ),
    );
  }

  const verifiedAt = req.adminSession?.mfaVerifiedAt
    ? new Date(req.adminSession.mfaVerifiedAt).getTime()
    : 0;
  const windowMs = DEFAULT_MFA_FRESH_WINDOW_MINUTES * 60 * 1000;

  if (!verifiedAt || Date.now() - verifiedAt > windowMs) {
    return next(
      new ApiError(
        StatusCodes.FORBIDDEN,
        "Recent 2FA verification required. Please re-verify your authenticator code.",
      ),
    );
  }

  return next();
};

export const requireAllPermissions = requireAllAdminPermissions;
export { resolveEffectivePermissions };
