import { z } from "zod";
import { StatusCodes } from "http-status-codes";
import asyncHandler from "../../../middlewares/asyncHandler.middleware.js";
import ApiResponse from "../../../shared/responses/api-response.js";
import ApiError from "../../../shared/errors/api-error.js";
import Session from "../../auth/models/session.model.js";
import User from "../../users/models/users.model.js";
import { recordAuditLog } from "../audit/services/admin-audit.service.js";
import { recordSecurityEvent } from "../security/services/security-event.service.js";
import {
  io,
  disconnectUser,
  disconnectUserSession,
} from "../../../infrastructure/socket/socket.js";
import {
  disconnectAdminSockets,
  emitAdminEvent,
} from "../socket/admin.socket.js";
import { isValidObjectId } from "../../../shared/utils/object-id.util.js";
import { resolveAdminRole } from "../permissions/permissions.constants.js";

export const revokeReasonSchema = z.object({
  reason: z.string().trim().max(500).optional(),
});

export const listSessions = asyncHandler(async (req, res) => {
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));
  const { status = "active", userId = "", search = "" } = req.query;

  const filter = {};
  const now = new Date();
  if (status === "active") {
    filter.revoked = false;
    filter.expiresAt = { $gt: now };
  } else if (status === "revoked") {
    filter.revoked = true;
  } else if (status === "expired") {
    filter.revoked = false;
    filter.expiresAt = { $lte: now };
  }

  if (userId && isValidObjectId(userId)) {
    filter.userId = userId;
  } else if (search && String(search).trim()) {
    const escaped = String(search).trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const rx = new RegExp(escaped, "i");
    const matchingUsers = await User.find({
      $or: [{ email: rx }, { fullName: rx }, { username: rx }],
    })
      .select("_id")
      .limit(100)
      .lean();
    filter.$or = [
      { ip: rx },
      { "device.label": rx },
      { userId: { $in: matchingUsers.map((u) => u._id) } },
    ];
  }

  const [sessions, total, activeCount, revokedCount] = await Promise.all([
    Session.find(filter)
      .sort({ lastActivity: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .populate("userId", "fullName email username avatar role adminRole status")
      .lean(),
    Session.countDocuments(filter),
    Session.countDocuments({ revoked: false, expiresAt: { $gt: now } }),
    Session.countDocuments({ revoked: true }),
  ]);

  return new ApiResponse(
    StatusCodes.OK,
    {
      items: sessions.map((s) => ({
        ...s,
        id: String(s._id),
        isExpired: Boolean(s.expiresAt && new Date(s.expiresAt) <= now),
      })),
      summary: {
        activeCount,
        revokedCount,
      },
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
    },
    "Sessions fetched.",
  ).send(res);
});

export const revokeSession = asyncHandler(async (req, res) => {
  const { sessionId } = req.params;
  if (!isValidObjectId(sessionId)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid session ID.");
  }
  const session = await Session.findById(sessionId);
  if (!session) {
    throw new ApiError(StatusCodes.NOT_FOUND, "Session not found.");
  }

  const targetUser = await User.findById(session.userId).select("role adminRole").lean();
  if (
    targetUser &&
    resolveAdminRole(targetUser) === "super_admin" &&
    resolveAdminRole(req.user) !== "super_admin" &&
    String(session.userId) !== String(req.user._id || req.user.id)
  ) {
    throw new ApiError(StatusCodes.FORBIDDEN, "Only Super Admin can revoke a Super Admin session.");
  }

  const reason = req.body?.reason || "Revoked by administrator";
  session.revoked = true;
  session.revokedAt = new Date();
  await session.save();

  io.to(String(session.userId)).emit("session:revoked", {
    sessionId: String(session._id),
    reason,
  });
  await disconnectUserSession(session.userId, session._id);
  await disconnectAdminSockets(session.userId, session._id);

  await recordAuditLog({
    req,
    action: "session.revoke",
    targetType: "session",
    targetId: String(session._id),
    reason,
    metadata: { userId: String(session.userId), ip: session.ip },
  });

  await recordSecurityEvent({
    req,
    actor: req.user,
    type: "session_revoked",
    severity: "info",
    targetId: String(session._id),
    targetType: "session",
    details: { sessionId: String(session._id), reason },
  }).catch(() => {});

  emitAdminEvent("admin:security", "admin:session:revoked", {
    sessionId: String(session._id),
    userId: String(session.userId),
  });

  return new ApiResponse(
    StatusCodes.OK,
    { sessionId: String(session._id), revoked: true },
    "Session revoked.",
  ).send(res);
});

export const revokeAllUserSessions = asyncHandler(async (req, res) => {
  const { userId } = req.params;
  if (!isValidObjectId(userId)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid user ID.");
  }
  const user = await User.findById(userId).select("role adminRole tokenVersion");
  if (!user) {
    throw new ApiError(StatusCodes.NOT_FOUND, "User not found.");
  }
  if (
    resolveAdminRole(user) === "super_admin" &&
    resolveAdminRole(req.user) !== "super_admin"
  ) {
    throw new ApiError(StatusCodes.FORBIDDEN, "Only Super Admin can revoke Super Admin sessions.");
  }

  const reason = req.body?.reason || "All sessions revoked by administrator";
  const result = await Session.updateMany(
    { userId, revoked: false },
    { $set: { revoked: true, revokedAt: new Date() } },
  );
  user.tokenVersion = (user.tokenVersion || 0) + 1;
  await user.save({ validateBeforeSave: false });

  io.to(String(userId)).emit("session:revoked", { all: true, reason });
  await disconnectUser(userId);
  await disconnectAdminSockets(userId);

  await recordAuditLog({
    req,
    action: "session.revoke_all",
    targetType: "user",
    targetId: String(userId),
    reason,
    metadata: { modifiedCount: result.modifiedCount },
  });

  await recordSecurityEvent({
    req,
    actor: req.user,
    type: "session_revoked",
    severity: "info",
    targetId: String(userId),
    targetType: "user",
    details: { reason, recordCount: result.modifiedCount },
  }).catch(() => {});

  emitAdminEvent("admin:security", "admin:session:revoked_all", {
    userId: String(userId),
    count: result.modifiedCount,
  });

  return new ApiResponse(
    StatusCodes.OK,
    { userId: String(userId), revokedCount: result.modifiedCount },
    "All user sessions revoked.",
  ).send(res);
});
