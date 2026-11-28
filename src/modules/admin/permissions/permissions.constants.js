import { ADMIN_ROLES, ROLE_METADATA } from "../rbac/roles.registry.js";
import {
  PERMISSIONS,
  ALL_REGISTERED_PERMISSIONS,
  isRegisteredPermission,
} from "../rbac/permissions.registry.js";
import { ROLE_PERMISSIONS_MATRIX } from "../rbac/role-permissions.js";
import {
  getNormalizedUserAdminRoles,
  resolveEffectivePermissions,
  userHasAnyPermission,
} from "../rbac/permission.service.js";

export {
  ADMIN_ROLES,
  PERMISSIONS,
  ALL_REGISTERED_PERMISSIONS as ALL_PERMISSIONS,
  ROLE_PERMISSIONS_MATRIX as ROLE_PERMISSIONS,
  resolveEffectivePermissions,
  isRegisteredPermission,
};

export const ROLE_DESCRIPTIONS = Object.freeze(
  Object.fromEntries(
    Object.entries(ROLE_METADATA).map(([k, v]) => [k, v.description]),
  ),
);

export const resolveAdminRole = (user) => {
  const roles = getNormalizedUserAdminRoles(user);
  return roles[0] || null;
};

export const userHasPermission = (user, requiredPermission) =>
  userHasAnyPermission(user, requiredPermission);
