import { z } from "zod";
import { StatusCodes } from "http-status-codes";
import asyncHandler from "../../../middlewares/asyncHandler.middleware.js";
import ApiResponse from "../../../shared/responses/api-response.js";
import Session from "../../auth/models/session.model.js";
import AdminAuditLog from "../audit/models/admin-audit-log.model.js";
import { isValidObjectId } from "../../../shared/utils/object-id.util.js";
import ApiError from "../../../shared/errors/api-error.js";
import * as adminUsersService from "./admin-users.service.js";

export const updateUserSchema = z.object({
  fullName: z.string().trim().min(2).max(100).optional(),
  username: z.string().trim().min(3).max(40).optional(),
  bio: z.string().trim().max(300).optional(),
  verified: z.boolean().optional(),
  reason: z.string().trim().max(500).optional(),
});

export const statusActionSchema = z.object({
  reason: z.string().trim().min(3, "A moderation reason of at least 3 characters is required.").max(500),
  terminateSessions: z.boolean().optional().default(true),
});

export const deleteUserSchema = z.object({
  reason: z.string().trim().min(5, "A deletion reason of at least 5 characters is required.").max(500),
  confirmEmail: z.string().trim().email().optional(),
});

export const listUsers = asyncHandler(async (req, res) => {
  const data = await adminUsersService.listUsers(req.query);
  return new ApiResponse(StatusCodes.OK, data, "Users fetched.").send(res);
});

export const getUserDetails = asyncHandler(async (req, res) => {
  const data = await adminUsersService.getUserDetails(req.params.userId);
  return new ApiResponse(StatusCodes.OK, data, "User details fetched.").send(res);
});

export const updateUser = asyncHandler(async (req, res) => {
  const user = await adminUsersService.updateUserByAdmin({
    req,
    userId: req.params.userId,
    payload: req.body,
  });
  return new ApiResponse(StatusCodes.OK, { user }, "User updated.").send(res);
});

export const suspendUser = asyncHandler(async (req, res) => {
  const result = await adminUsersService.changeUserStatus({
    req,
    userId: req.params.userId,
    nextStatus: "suspended",
    reason: req.body.reason,
    terminateSessions: req.body.terminateSessions,
  });
  return new ApiResponse(StatusCodes.OK, result, "User suspended.").send(res);
});

export const reactivateUser = asyncHandler(async (req, res) => {
  const result = await adminUsersService.changeUserStatus({
    req,
    userId: req.params.userId,
    nextStatus: "active",
    reason: req.body.reason || "Account reactivated by admin",
    terminateSessions: false,
  });
  return new ApiResponse(StatusCodes.OK, result, "User reactivated.").send(res);
});

export const banUser = asyncHandler(async (req, res) => {
  const result = await adminUsersService.changeUserStatus({
    req,
    userId: req.params.userId,
    nextStatus: "banned",
    reason: req.body.reason,
    terminateSessions: true,
  });
  return new ApiResponse(StatusCodes.OK, result, "User banned.").send(res);
});

export const deactivateUser = asyncHandler(async (req, res) => {
  const result = await adminUsersService.changeUserStatus({
    req,
    userId: req.params.userId,
    nextStatus: "deactivated",
    reason: req.body.reason,
    terminateSessions: true,
  });
  return new ApiResponse(StatusCodes.OK, result, "User deactivated.").send(res);
});

export const deleteUser = asyncHandler(async (req, res) => {
  const result = await adminUsersService.deleteUserByAdmin({
    req,
    userId: req.params.userId,
    reason: req.body.reason,
  });
  return new ApiResponse(StatusCodes.OK, result, "User account permanently deleted.").send(res);
});

export const getUserSessions = asyncHandler(async (req, res) => {
  const { userId } = req.params;
  if (!isValidObjectId(userId)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid user ID.");
  }
  const sessions = await Session.find({ userId })
    .sort({ lastActivity: -1 })
    .limit(50)
    .lean();
  return new ApiResponse(StatusCodes.OK, { items: sessions }, "User sessions fetched.").send(res);
});

export const getUserAuditLogs = asyncHandler(async (req, res) => {
  const { userId } = req.params;
  if (!isValidObjectId(userId)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid user ID.");
  }
  const logs = await AdminAuditLog.find({
    $or: [{ targetId: String(userId) }, { actorId: userId }],
  })
    .sort({ createdAt: -1 })
    .limit(50)
    .lean();
  return new ApiResponse(StatusCodes.OK, { items: logs }, "User audit logs fetched.").send(res);
});
