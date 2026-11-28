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
    return ALL_REGISTERED_PERMISSIONS.filter((p) => !denialSet.has(p));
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
