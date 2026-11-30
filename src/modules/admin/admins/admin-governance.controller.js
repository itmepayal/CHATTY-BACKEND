import { z } from "zod";
import { StatusCodes } from "http-status-codes";
import asyncHandler from "../../../middlewares/asyncHandler.middleware.js";
import ApiResponse from "../../../shared/responses/api-response.js";
import AdminAuditLog from "../audit/models/admin-audit-log.model.js";
import * as govService from "./admin-governance.service.js";
import { isValidObjectId } from "../../../shared/utils/object-id.util.js";
import ApiError from "../../../shared/errors/api-error.js";

export const createInvitationSchema = z.object({
  email: z.string().trim().email(),
  roles: z.array(z.string().trim()).min(1).max(8),
  permissions: z.array(z.string().trim()).optional().default([]),
});

export const acceptInvitationSchema = z.object({
  token: z.string().trim().min(16),
});

export const resendInvitationSchema = z.object({
  invitationId: z.string().trim().min(1),
});

export const updateAdminRolesSchema = z.object({
  adminRoles: z.array(z.string().trim()).max(8),
  reason: z.string().trim().max(500).optional(),
});

export const updateAdminPermissionsSchema = z.object({
  adminPermissions: z.array(z.string().trim()).optional().default([]),
  adminPermissionDenials: z.array(z.string().trim()).optional().default([]),
  reason: z.string().trim().max(500).optional(),
});

export const updateAdminStatusSchema = z.object({
  status: z.enum(["active", "suspended", "deactivated"]),
  reason: z.string().trim().min(3).max(500).optional(),
});

export const createInvitation = asyncHandler(async (req, res) => {
  const data = await govService.createInvitation({
    req,
    actor: req.user,
    email: req.body.email,
    roles: req.body.roles,
    permissions: req.body.permissions,
  });
  return new ApiResponse(
    StatusCodes.CREATED,
    data,
    data.emailSent
      ? "Administrative invitation created and delivered."
      : "Invitation recorded; email delivery failed (see operationalBlocker).",
  ).send(res);
});

export const listInvitations = asyncHandler(async (req, res) => {
  const data = await govService.listAdminInvitations(req.query);
  return new ApiResponse(StatusCodes.OK, data, "Admin invitations fetched.").send(res);
});

export const resendInvitation = asyncHandler(async (req, res) => {
  const data = await govService.resendInvitation({
    req,
    actor: req.user,
    invitationId: req.body.invitationId,
  });
  return new ApiResponse(StatusCodes.OK, data, "Invitation resend processed.").send(res);
});

export const copyInviteLink = asyncHandler(async (req, res) => {
  const data = await govService.generateFallbackInviteLink({
    req,
    actor: req.user,
    invitationId: req.params.invitationId,
  });
  return new ApiResponse(
    StatusCodes.OK,
    data,
    "Single-use invitation link generated (audit logged).",
  ).send(res);
});

export const cancelInvitation = asyncHandler(async (req, res) => {
  const data = await govService.cancelInvitation({
    req,
    actor: req.user,
    invitationId: req.params.invitationId,
  });
  return new ApiResponse(StatusCodes.OK, { invitation: data }, "Invitation cancelled.").send(res);
});

export const acceptInvitation = asyncHandler(async (req, res) => {
  const admin = await govService.acceptInvitation({
    req,
    userId: req.user._id || req.user.id,
    rawToken: req.body.token,
  });
  return new ApiResponse(
    StatusCodes.OK,
    { admin },
    "Administrative invitation accepted.",
  ).send(res);
});

export const listAdmins = asyncHandler(async (req, res) => {
  const data = await govService.listAdmins(req.query);
  return new ApiResponse(StatusCodes.OK, data, "Administrators fetched.").send(res);
});

export const getAdminDetails = asyncHandler(async (req, res) => {
  const data = await govService.getAdminDetails(req.params.adminId);
  return new ApiResponse(StatusCodes.OK, data, "Administrator details fetched.").send(res);
});

export const updateAdminRoles = asyncHandler(async (req, res) => {
  const admin = await govService.updateAdminRoles({
    req,
    actor: req.user,
    adminId: req.params.adminId,
    adminRoles: req.body.adminRoles,
    reason: req.body.reason,
  });
  return new ApiResponse(StatusCodes.OK, { admin }, "Administrative roles updated.").send(res);
});

export const updateAdminPermissions = asyncHandler(async (req, res) => {
  const admin = await govService.updateAdminPermissions({
    req,
    actor: req.user,
    adminId: req.params.adminId,
    adminPermissions: req.body.adminPermissions,
    adminPermissionDenials: req.body.adminPermissionDenials,
    reason: req.body.reason,
  });
  return new ApiResponse(
    StatusCodes.OK,
    { admin },
    "Administrative permission overrides updated.",
  ).send(res);
});

export const updateAdminStatus = asyncHandler(async (req, res) => {
  const admin = await govService.updateAdminAccountStatus({
    req,
    actor: req.user,
    adminId: req.params.adminId,
    status: req.body.status,
    reason: req.body.reason,
  });
  return new ApiResponse(StatusCodes.OK, { admin }, "Administrator status updated.").send(res);
});

export const revokeAdminSessions = asyncHandler(async (req, res) => {
  const result = await govService.revokeTargetAdminSessions({
    req,
    actor: req.user,
    adminId: req.params.adminId,
    reason: req.body?.reason,
  });
  return new ApiResponse(StatusCodes.OK, result, "Administrator sessions revoked.").send(res);
});

export const getAdminAuditLogs = asyncHandler(async (req, res) => {
  const { adminId } = req.params;
  if (!isValidObjectId(adminId)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid administrator ID.");
  }
  const items = await AdminAuditLog.find({
    $or: [{ targetId: String(adminId) }, { actorId: adminId }],
  })
    .sort({ createdAt: -1 })
    .limit(50)
    .lean();
  return new ApiResponse(StatusCodes.OK, { items }, "Administrator audit logs fetched.").send(res);
});
