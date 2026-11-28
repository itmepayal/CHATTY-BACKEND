import { z } from "zod";
import { StatusCodes } from "http-status-codes";
import asyncHandler from "../../../middlewares/asyncHandler.middleware.js";
import ApiResponse from "../../../shared/responses/api-response.js";
import User from "../../users/models/users.model.js";
import { ADMIN_ROLES } from "../rbac/roles.registry.js";
import {
  ALL_REGISTERED_PERMISSIONS,
  PERMISSION_CATEGORIES,
} from "../rbac/permissions.registry.js";
import { getMachineReadableRbacMatrix } from "../rbac/role-permissions.js";
import {
  getNormalizedUserAdminRoles,
  resolveEffectivePermissions,
} from "../rbac/permission.service.js";
import * as govService from "../admins/admin-governance.service.js";

export const assignRoleSchema = z.object({
  adminRole: z.enum(ADMIN_ROLES).nullable().optional(),
  adminRoles: z.array(z.enum(ADMIN_ROLES)).max(8).optional(),
  reason: z.string().trim().min(3).max(500).optional(),
});

export const getRolesMatrix = asyncHandler(async (_req, res) => {
  const matrix = getMachineReadableRbacMatrix();

  const adminUsers = await User.find({
    $or: [
      { role: "admin" },
      { "adminRoles.0": { $exists: true } },
      { adminRole: { $ne: null } },
    ],
  })
    .select(
      "fullName email username avatar role adminRole adminRoles adminPermissions adminPermissionDenials status twoFactorEnabled lastLoginAt lastAdminLoginAt createdAt",
    )
    .sort({ createdAt: -1 })
    .lean();

  const staff = adminUsers.map((u) => {
    const roles = getNormalizedUserAdminRoles(u);
    return {
      ...u,
      id: String(u._id),
      adminRoles: roles,
      effectiveRole: roles[0] || null,
      effectivePermissions: resolveEffectivePermissions(u),
    };
  });

  return new ApiResponse(
    StatusCodes.OK,
    {
      ...matrix,
      permissionCategories: PERMISSION_CATEGORIES,
      allPermissions: ALL_REGISTERED_PERMISSIONS,
      staff,
    },
    "RBAC matrix retrieved.",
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
