import User from "../../users/models/users.model.js";
import { ADMIN_ROLES, EXCLUSIVE_ADMIN_ROLES } from "./roles.registry.js";
import {
  ALL_REGISTERED_PERMISSIONS,
  isRegisteredPermission,
} from "./permissions.registry.js";
import { ROLE_PERMISSIONS_MATRIX } from "./role-permissions.js";

/**
 * Returns true if the account is an administrative account either under the
 * canonical schema (`role === "admin"`) or under a legacy pre-RBAC schema
 * where the admin role slug (e.g. `"super_admin"`) was stored in `user.role`.
 * Normal users (`role === "user"`) ALWAYS return false.
 */
export const isAdminAccount = (user) => {
  if (!user) return false;
  if (user.role === "admin") return true;
  return typeof user.role === "string" && ADMIN_ROLES.includes(user.role);
};

/**
 * Extracts validated administrative roles from a user document.
 * Reconciles canonical `adminRoles`, legacy `adminRole`, and legacy `role: "<admin_slug>"`.
 */
export const getNormalizedUserAdminRoles = (user) => {
  if (!isAdminAccount(user)) return [];

  if (Array.isArray(user.adminRoles) && user.adminRoles.length > 0) {
    return Array.from(new Set(user.adminRoles));
  }

  if (user.adminRole) {
    return [user.adminRole];
  }

  if (
    user.role !== "admin" &&
    typeof user.role === "string" &&
    ADMIN_ROLES.includes(user.role)
  ) {
    return [user.role];
  }

  return [];
};

/**
 * Validates that every assigned role is known and satisfies super_admin exclusivity.
 */
export const validateUserRoleInvariants = (user) => {
  if (!user) return { valid: false, reason: "Missing user document" };
  if (!isAdminAccount(user)) {
    const stray = Array.isArray(user.adminRoles) ? user.adminRoles : [];
    if (stray.length > 0) {
      return { valid: false, reason: "Non-admin account holds adminRoles" };
    }
    return { valid: true, roles: [] };
  }

  const roles = getNormalizedUserAdminRoles(user);
  if (roles.length === 0) {
    return {
      valid: false,
      reason: "Administrator must hold at least one assigned admin role",
    };
  }

  for (const r of roles) {
    if (!ADMIN_ROLES.includes(r)) {
      return { valid: false, reason: `Unknown admin role: ${r}` };
    }
    if (EXCLUSIVE_ADMIN_ROLES.has(r) && roles.length > 1) {
      return {
        valid: false,
        reason: `Exclusive role ${r} cannot be combined with other roles`,
      };
    }
  }

  return { valid: true, roles };
};

export const resolveEffectivePermissions = (user) => {
  if (!isAdminAccount(user)) return [];
  if (user.status && user.status !== "active") return [];

  const invariant = validateUserRoleInvariants(user);
  if (!invariant.valid) return [];

  const { roles } = invariant;
  const denialSet = new Set(
    (Array.isArray(user.adminPermissionDenials)
      ? user.adminPermissionDenials
      : []
    ).filter(isRegisteredPermission),
  );

  if (roles.includes("super_admin")) {
    return [...ALL_REGISTERED_PERMISSIONS];
  }

  const resolvedSet = new Set();
  for (const role of roles) {
    const rolePerms = ROLE_PERMISSIONS_MATRIX[role] || [];
    for (const perm of rolePerms) {
      if (isRegisteredPermission(perm)) {
        resolvedSet.add(perm);
      }
    }
  }

  const grants = Array.isArray(user.adminPermissions)
    ? user.adminPermissions
    : [];
  for (const grant of grants) {
    if (isRegisteredPermission(grant)) {
      resolvedSet.add(grant);
    }
  }

  for (const denied of denialSet) {
    resolvedSet.delete(denied);
  }

  return Array.from(resolvedSet);
};

export const userHasAllPermissions = (user, requiredPermissions) => {
  const effective = new Set(resolveEffectivePermissions(user));
  const list = Array.isArray(requiredPermissions)
    ? requiredPermissions
    : [requiredPermissions];
  return list.every((perm) => effective.has(perm));
};

export const userHasAnyPermission = (user, requiredPermissions) => {
  const effective = new Set(resolveEffectivePermissions(user));
  const list = Array.isArray(requiredPermissions)
    ? requiredPermissions
    : [requiredPermissions];
  return list.some((perm) => effective.has(perm));
};

async function loadAdminRecord(adminOrId) {
  if (!adminOrId) return null;
  if (typeof adminOrId === "object" && adminOrId._id) return adminOrId;
  return User.findById(adminOrId)
    .select(
      "fullName email role adminRole adminRoles adminPermissions adminPermissionDenials status twoFactorEnabled",
    )
    .lean();
}

/**
 * Authoritative permission resolution with per-permission source explanation.
 * Steps:
 * 1. Load active account state.
 * 2. Validate admin identity & role invariants.
 * 3. Resolve role-template grants from the official registry.
 * 4. Combine user-level grants (for non-super-admin).
 * 5. Apply explicit user-level DENY overrides (super_admin is protected from denial).
 */
export const resolveEffectivePermissionsWithDetails = async (adminOrId) => {
  const user = await loadAdminRecord(adminOrId);
  if (!user || !isAdminAccount(user)) {
    return {
      valid: false,
      reason: "Account is not an administrator.",
      roles: [],
      isSuperAdmin: false,
      effectivePermissions: [],
      explanations: {},
    };
  }
  if (user.status && user.status !== "active") {
    return {
      valid: false,
      reason: `Administrator account is ${user.status}.`,
      roles: getNormalizedUserAdminRoles(user),
      isSuperAdmin: false,
      effectivePermissions: [],
      explanations: {},
    };
  }

  const invariant = validateUserRoleInvariants(user);
  if (!invariant.valid) {
    return {
      valid: false,
      reason: invariant.reason,
      roles: getNormalizedUserAdminRoles(user),
      isSuperAdmin: false,
      effectivePermissions: [],
      explanations: {},
    };
  }

  const { roles } = invariant;
  const isSuperAdmin = roles.includes("super_admin");
  const explanations = {};

  if (isSuperAdmin) {
    for (const perm of ALL_REGISTERED_PERMISSIONS) {
      explanations[perm] = {
        permission: perm,
        allowed: true,
        sourceType: "super_admin",
        source: "Super Admin system authority",
        grantingRoles: ["super_admin"],
        deniedByOverride: false,
      };
    }
    return {
      valid: true,
      reason: "Super Admin holds all registered permissions.",
      roles,
      isSuperAdmin: true,
      effectivePermissions: [...ALL_REGISTERED_PERMISSIONS],
      explanations,
    };
  }

  const roleGrantMap = new Map();
  for (const role of roles) {
    const rolePerms = ROLE_PERMISSIONS_MATRIX[role] || [];
    for (const perm of rolePerms) {
      if (!isRegisteredPermission(perm)) continue;
      if (!roleGrantMap.has(perm)) roleGrantMap.set(perm, []);
      roleGrantMap.get(perm).push(role);
    }
  }

  const userGrantSet = new Set(
    (Array.isArray(user.adminPermissions) ? user.adminPermissions : []).filter(
      isRegisteredPermission,
    ),
  );
  const denialSet = new Set(
    (Array.isArray(user.adminPermissionDenials)
      ? user.adminPermissionDenials
      : []
    ).filter(isRegisteredPermission),
  );

  const effectivePermissions = [];
  for (const perm of ALL_REGISTERED_PERMISSIONS) {
    const grantingRoles = roleGrantMap.get(perm) || [];
    const hasUserGrant = userGrantSet.has(perm);
    const isDenied = denialSet.has(perm);

    if (isDenied) {
      explanations[perm] = {
        permission: perm,
        allowed: false,
        sourceType: "explicit_deny",
        source: "Explicit user-level DENY",
        grantingRoles,
        deniedByOverride: true,
      };
    } else if (grantingRoles.length > 0) {
      effectivePermissions.push(perm);
      explanations[perm] = {
        permission: perm,
        allowed: true,
        sourceType: "role_grant",
        source: `Role grant -> ${grantingRoles.join(", ")}`,
        grantingRoles,
        deniedByOverride: false,
      };
    } else if (hasUserGrant) {
      effectivePermissions.push(perm);
      explanations[perm] = {
        permission: perm,
        allowed: true,
        sourceType: "user_grant",
        source: "User-level grant",
        grantingRoles: [],
        deniedByOverride: false,
      };
    } else {
      explanations[perm] = {
        permission: perm,
        allowed: false,
        sourceType: "no_grant",
        source: "No role grants this permission",
        grantingRoles: [],
        deniedByOverride: false,
      };
    }
  }

  return {
    valid: true,
    reason: "Authoritative permission resolution succeeded.",
    roles,
    isSuperAdmin: false,
    effectivePermissions,
    explanations,
  };
};

/**
 * Centralized single-permission authorization check with explanation.
 */
export const authorizePermission = async (adminOrId, permission) => {
  if (!isRegisteredPermission(permission)) {
    return {
      allowed: false,
      permission,
      sourceType: "invalid_permission",
      reason: `Unregistered permission: ${permission}`,
      roles: [],
    };
  }
  const resolved = await resolveEffectivePermissionsWithDetails(adminOrId);
  if (!resolved.valid) {
    return {
      allowed: false,
      permission,
      sourceType: "account_invalid",
      reason: resolved.reason,
      roles: resolved.roles,
    };
  }
  const exp = resolved.explanations[permission];
  return {
    allowed: Boolean(exp?.allowed),
    permission,
    sourceType: exp?.sourceType || "no_grant",
    reason: exp?.source || "No matching grant",
    grantingRoles: exp?.grantingRoles || [],
    roles: resolved.roles,
  };
};

/**
 * Read-only Multi-Role Policy Simulator using the exact same authoritative engine.
 */
export const simulateRbacPolicy = ({
  roles = [],
  permission = null,
  explicitDenies = [],
  explicitGrants = [],
} = {}) => {
  const cleanRoles = Array.from(
    new Set((Array.isArray(roles) ? roles : []).filter(Boolean)),
  );
  const unknownRoles = cleanRoles.filter((r) => !ADMIN_ROLES.includes(r));
  if (unknownRoles.length > 0) {
    return {
      valid: false,
      status: "INVALID",
      reason: `Unknown role(s): ${unknownRoles.join(", ")}`,
      roles: cleanRoles,
      effectivePermissions: [],
      explanations: {},
      selectedPermissionResult: null,
    };
  }

  const hasExclusiveConflict = cleanRoles.some(
    (r) => EXCLUSIVE_ADMIN_ROLES.has(r) && cleanRoles.length > 1,
  );
  if (hasExclusiveConflict) {
    return {
      valid: false,
      status: "INVALID",
      reason: "Super Admin is exclusive and cannot be combined with another role.",
      roles: cleanRoles,
      effectivePermissions: [],
      explanations: {},
      selectedPermissionResult: permission
        ? {
            permission,
            allowed: false,
            status: "INVALID",
            sourceType: "exclusivity_violation",
            reason:
              "Super Admin is exclusive and cannot be combined with another role.",
            grantingRoles: [],
            deniedByOverride: false,
          }
        : null,
    };
  }

  const isSuperAdmin = cleanRoles.includes("super_admin");
  const roleGrantMap = new Map();
  for (const role of cleanRoles) {
    for (const perm of ROLE_PERMISSIONS_MATRIX[role] || []) {
      if (!isRegisteredPermission(perm)) continue;
      if (!roleGrantMap.has(perm)) roleGrantMap.set(perm, []);
      roleGrantMap.get(perm).push(role);
    }
  }

  const denySet = new Set(
    (Array.isArray(explicitDenies) ? explicitDenies : []).filter(
      isRegisteredPermission,
    ),
  );
  const grantSet = new Set(
    (Array.isArray(explicitGrants) ? explicitGrants : []).filter(
      isRegisteredPermission,
    ),
  );

  const effectivePermissions = [];
  const explanations = {};

  for (const perm of ALL_REGISTERED_PERMISSIONS) {
    const grantingRoles = roleGrantMap.get(perm) || [];
    if (isSuperAdmin) {
      effectivePermissions.push(perm);
      explanations[perm] = {
        permission: perm,
        allowed: true,
        status: "ALLOWED",
        sourceType: "super_admin",
        reason: "Granted by Super Admin system authority.",
        grantingRoles: ["super_admin"],
        deniedByOverride: false,
      };
      continue;
    }

    if (denySet.has(perm)) {
      explanations[perm] = {
        permission: perm,
        allowed: false,
        status: "DENIED",
        sourceType: "explicit_deny",
        reason:
          grantingRoles.length > 0
            ? `Explicit user-level DENY overrides role grant (${grantingRoles.join(", ")}).`
            : "Explicit user-level DENY.",
        grantingRoles,
        deniedByOverride: true,
      };
    } else if (grantingRoles.length > 0) {
      effectivePermissions.push(perm);
      explanations[perm] = {
        permission: perm,
        allowed: true,
        status: "ALLOWED",
        sourceType: "role_grant",
        reason: `Granted by ${grantingRoles.join(", ")}.`,
        grantingRoles,
        deniedByOverride: false,
      };
    } else if (grantSet.has(perm)) {
      effectivePermissions.push(perm);
      explanations[perm] = {
        permission: perm,
        allowed: true,
        status: "ALLOWED",
        sourceType: "user_grant",
        reason: "Granted by explicit user-level override.",
        grantingRoles: [],
        deniedByOverride: false,
      };
    } else {
      explanations[perm] = {
        permission: perm,
        allowed: false,
        status: "DENIED",
        sourceType: "no_grant",
        reason: "No authorized grant exists for this permission.",
        grantingRoles: [],
        deniedByOverride: false,
      };
    }
  }

  let selectedPermissionResult = null;
  if (permission) {
    if (!isRegisteredPermission(permission)) {
      selectedPermissionResult = {
        permission,
        allowed: false,
        status: "INVALID",
        sourceType: "invalid_permission",
        reason: `Unknown permission: ${permission}`,
        grantingRoles: [],
        deniedByOverride: false,
      };
    } else {
      selectedPermissionResult = explanations[permission];
    }
  }

  return {
    valid: true,
    status: selectedPermissionResult ? selectedPermissionResult.status : "ALLOWED",
    reason: selectedPermissionResult
      ? selectedPermissionResult.reason
      : cleanRoles.length === 0
        ? "No roles selected."
        : `Simulated ${cleanRoles.join(" + ")} (${effectivePermissions.length} effective permissions).`,
    roles: cleanRoles,
    effectivePermissions,
    explanations,
    selectedPermissionResult,
  };
};
