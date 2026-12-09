import { prefsPayload } from "../../users/utils/user-prefs.js";
import {
  getNormalizedUserAdminRoles,
  isAdminAccount,
  resolveEffectivePermissions,
} from "../../admin/rbac/permission.service.js";

const toIdList = (arr) =>
  Array.isArray(arr) ? arr.map((x) => String(x?._id ?? x)) : [];

export const buildAuthUserPayload = (user, tokens = null, extra = {}) => {
  const isAdmin = isAdminAccount(user);
  const adminRoles = isAdmin ? getNormalizedUserAdminRoles(user) : [];
  const permissions = isAdmin ? resolveEffectivePermissions(user) : [];
  const accountType = isAdmin ? "admin" : "user";
  const nextStep = isAdmin ? "ADMIN_DASHBOARD" : "USER_DASHBOARD";

  return {
    id: String(user._id ?? user.id),
    _id: user._id,
    fullName: user.fullName,
    username: user.username || "",
    email: user.email,
    bio: user.bio || "",
    customStatus: user.customStatus || "",
    role: accountType,
    accountType,
    adminRole: adminRoles[0] || null,
    adminRoles,
    permissions,
    status: user.status || "active",
    avatar:
      user.avatar?.url || (typeof user.avatar === "string" ? user.avatar : ""),
    blockedUsers: toIdList(user.blockedUsers),
    favorites: toIdList(user.favorites),
    lockedChats: toIdList(user.lockedChats),
    appLockEnabled: false,
    appLockTimeout: "immediately",
    chatLockEnabled: Boolean(user.chatLockPinHash),
    ...prefsPayload(user),
    ...(tokens ? { token: tokens } : {}),
    account: {
      id: String(user._id ?? user.id),
      fullName: user.fullName,
      email: user.email,
      accountType,
      role: accountType,
      adminRoles,
      permissions,
      status: user.status || "active",
      twoFactorEnabled: Boolean(user.twoFactorEnabled ?? extra?.twoFactorEnabled),
    },
    nextStep,
    ...extra,
  };
};
