import { z } from "zod";
import { StatusCodes } from "http-status-codes";
import asyncHandler from "../../../middlewares/asyncHandler.middleware.js";
import ApiResponse from "../../../shared/responses/api-response.js";
import User from "../../users/models/users.model.js";
import Session from "../../auth/models/session.model.js";
import { ADMIN_ROLES } from "../rbac/roles.registry.js";
import {
  ALL_REGISTERED_PERMISSIONS,
  PERMISSION_CATEGORIES,
} from "../rbac/permissions.registry.js";
import { getMachineReadableRbacMatrix } from "../rbac/role-permissions.js";
import {
  getNormalizedUserAdminRoles,
  isAdminAccount,
  resolveEffectivePermissionsWithDetails,
  simulateRbacPolicy,
} from "../rbac/permission.service.js";
import * as govService from "../admins/admin-governance.service.js";

export const assignRoleSchema = z.object({
  adminRole: z.enum(ADMIN_ROLES).nullable().optional(),
  adminRoles: z.array(z.enum(ADMIN_ROLES)).max(8).optional(),
  reason: z.string().trim().min(3).max(500).optional(),
});

export const simulatePolicySchema = z.object({
  roles: z.array(z.string().trim().min(1)).max(16).default([]),
  permission: z.string().trim().min(1).nullable().optional().default(null),
  explicitDenies: z.array(z.string().trim().min(1)).max(64).optional().default([]),
  explicitGrants: z.array(z.string().trim().min(1)).max(64).optional().default([]),
});

export const getRolesMatrix = asyncHandler(async (_req, res) => {
  const matrix = getMachineReadableRbacMatrix();

  const adminUsers = await User.find({
    $or: [
      { role: "admin" },
      { role: { $in: ADMIN_ROLES } },
      { "adminRoles.0": { $exists: true } },
      { adminRole: { $ne: null } },
    ],
  })
    .select(
      "fullName email username avatar role adminRole adminRoles adminPermissions adminPermissionDenials status twoFactorEnabled twoFactorEnrolledAt lastLoginAt lastAdminLoginAt updatedAt createdAt",
    )
    .sort({ createdAt: -1 })
    .lean();

  const validAdminUsers = adminUsers.filter((u) => isAdminAccount(u));
  const adminIds = validAdminUsers.map((u) => u._id);

  const activeSessions = adminIds.length
    ? await Session.find({
        userId: { $in: adminIds },
        revoked: false,
        expiresAt: { $gt: new Date() },
      })
        .select("userId mfaVerifiedAt")
        .lean()
    : [];

  const sessionsByUser = new Map();
  for (const s of activeSessions) {
    const uid = String(s.userId);
    if (!sessionsByUser.has(uid)) sessionsByUser.set(uid, []);
    sessionsByUser.get(uid).push(s);
  }

  const staff = await Promise.all(
    validAdminUsers.map(async (u) => {
      const roles = getNormalizedUserAdminRoles(u);
      const resolved = await resolveEffectivePermissionsWithDetails(u);
      const userSessions = sessionsByUser.get(String(u._id)) || [];
      return {
        ...u,
        id: String(u._id),
        adminRoles: roles,
        isSuperAdmin: roles.includes("super_admin"),
        effectiveRole: roles[0] || null,
        effectivePermissions: resolved.effectivePermissions,
        permissionExplanations: resolved.explanations,
        mfaEnrolled: Boolean(u.twoFactorEnabled),
        mfaVerified: userSessions.some((s) => Boolean(s.mfaVerifiedAt)),
        activeSessionsCount: userSessions.length,
        lastActive: u.lastAdminLoginAt || u.lastLoginAt || null,
        lastAuthorizationUpdate: u.updatedAt || u.createdAt || null,
      };
    }),
  );

  const activeStaff = staff.filter((m) => m.status === "active");
  const superAdminCount = activeStaff.filter((m) => m.isSuperAdmin).length;
  const assignedRoleLinks = activeStaff.reduce(
    (sum, m) =>
      sum + (m.adminRoles || []).filter((r) => r !== "super_admin").length,
    0,
  );
  const privilegedStaff = activeStaff.filter(
    (m) => (m.effectivePermissions || []).length > 0,
  ).length;

  const roleAssignedCounts = Object.fromEntries(
    ADMIN_ROLES.map((role) => [
      role,
      activeStaff.filter((m) => (m.adminRoles || []).includes(role)).length,
    ]),
  );

  const statistics = {
    registeredRoles: ADMIN_ROLES.length,
    registeredPermissions: ALL_REGISTERED_PERMISSIONS.length,
    activeAdministrators: activeStaff.length,
    totalAdministrators: staff.length,
    superAdminCount,
    assignedRoleLinks,
    privilegedStaff,
    roleAssignedCounts,
  };

  return new ApiResponse(
    StatusCodes.OK,
    {
      ...matrix,
      permissionCategories: PERMISSION_CATEGORIES,
      allPermissions: ALL_REGISTERED_PERMISSIONS,
      statistics,
      staff,
    },
    "RBAC matrix retrieved.",
  ).send(res);
});

export const simulatePolicy = asyncHandler(async (req, res) => {
  const result = simulateRbacPolicy({
    roles: req.body.roles,
    permission: req.body.permission ?? null,
    explicitDenies: req.body.explicitDenies,
    explicitGrants: req.body.explicitGrants,
  });

  return new ApiResponse(
    StatusCodes.OK,
    {
      simulationOnly: true,
      ...result,
    },
    "RBAC policy simulation completed.",
  ).send(res);
});

export const assignUserAdminRole = asyncHandler(async (req, res) => {
  const { userId } = req.params;
  const rolesInput = Array.isArray(req.body.adminRoles)
    ? req.body.adminRoles
    : req.body.adminRole
      ? [req.body.adminRole]
      : [];

  const updatedAdmin = await govService.updateAdminRoles({
    req,
    actor: req.user,
    adminId: userId,
    adminRoles: rolesInput,
    reason: req.body.reason || "RBAC assignment",
  });

  return new ApiResponse(
    StatusCodes.OK,
    { user: updatedAdmin },
    rolesInput.length > 0
      ? "Administrative roles updated."
      : "Administrative privileges revoked.",
  ).send(res);
});
