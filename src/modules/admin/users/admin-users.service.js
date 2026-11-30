import { StatusCodes } from "http-status-codes";
import mongoose from "mongoose";
import ApiError from "../../../shared/errors/api-error.js";
import User from "../../users/models/users.model.js";
import Session from "../../auth/models/session.model.js";
import Group from "../../groups/models/group.model.js";
import Report from "../../messaging/models/report.model.js";
import UserBadge from "../../badges/models/user-badge.model.js";
import Wallet from "../../gifts/models/wallet.model.js";
import AIUsage from "../../ai/models/ai-usage.model.js";
import AdminAuditLog from "../audit/models/admin-audit-log.model.js";
import { forceDeleteUserByAdmin } from "../../auth/services/account.service.js";
import { recordAuditLog } from "../audit/services/admin-audit.service.js";
import {
  onlineUsers,
  disconnectUser,
  io,
} from "../../../infrastructure/socket/socket.js";
import {
  emitAdminEvent,
  disconnectAdminSockets,
} from "../socket/admin.socket.js";
import { resolveAdminRole } from "../permissions/permissions.constants.js";
import { isValidObjectId } from "../../../shared/utils/object-id.util.js";
import * as notificationService from "../../notifications/services/notification.service.js";

const SAFE_USER_LIST_SELECT =
  "fullName email username avatar bio role adminRole status statusReason statusUpdatedAt twoFactorEnabled lastSeen lastLoginAt createdAt";

const escapeRegex = (val) => String(val).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export const listUsers = async ({
  page = 1,
  limit = 20,
  search = "",
  status = "",
  role = "",
  twoFactorEnabled = "",
  sortBy = "createdAt",
  sortOrder = "desc",
}) => {
  const safePage = Math.max(1, Number(page) || 1);
  const safeLimit = Math.min(100, Math.max(1, Number(limit) || 20));

  const filter = {};
  if (search && String(search).trim()) {
    const rx = new RegExp(escapeRegex(String(search).trim()), "i");
    filter.$or = [{ fullName: rx }, { email: rx }, { username: rx }];
  }
  if (
    status &&
    ["active", "suspended", "banned", "deactivated"].includes(status)
  ) {
    filter.status = status;
  }
  if (role === "admin") {
    filter.$and = filter.$and || [];
    filter.$and.push({
      $or: [{ role: "admin" }, { adminRole: { $ne: null } }],
    });
  } else if (role === "user") {
    filter.role = "user";
    filter.adminRole = null;
  } else if (role) {
    filter.adminRole = role;
  }
  if (twoFactorEnabled === "true") filter.twoFactorEnabled = true;
  if (twoFactorEnabled === "false") filter.twoFactorEnabled = false;

  const allowedSort = new Set([
    "createdAt",
    "lastSeen",
    "fullName",
    "email",
    "status",
  ]);
  const sortField = allowedSort.has(sortBy) ? sortBy : "createdAt";
  const sortDir = sortOrder === "asc" ? 1 : -1;

  const [users, total] = await Promise.all([
    User.find(filter)
      .select(`${SAFE_USER_LIST_SELECT} publicKey`)
      .sort({ [sortField]: sortDir })
      .skip((safePage - 1) * safeLimit)
      .limit(safeLimit)
      .lean(),
    User.countDocuments(filter),
  ]);

  const items = users.map((u) => {
    const { publicKey, ...safe } = u;
    return {
      ...safe,
      id: String(u._id),
      isOnline: onlineUsers.has(String(u._id)),
      e2eeKeyConfigured: Boolean(publicKey),
      effectiveAdminRole: resolveAdminRole(u),
    };
  });

  return {
    items,
    pagination: {
      page: safePage,
      limit: safeLimit,
      total,
      totalPages: Math.max(1, Math.ceil(total / safeLimit)),
    },
  };
};

export const getUserDetails = async (userId) => {
  if (!isValidObjectId(userId)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid user ID.");
  }

  const user = await User.findById(userId)
    .select(
      `${SAFE_USER_LIST_SELECT} adminPermissions verified phoneNumber failedLoginCount publicKey e2eeBackupVersion e2eeBackupUpdatedAt`,
    )
    .populate("statusUpdatedBy", "fullName email")
    .lean();

  if (!user) {
    throw new ApiError(StatusCodes.NOT_FOUND, "User not found.");
  }

  const now = new Date();
  const oid = new mongoose.Types.ObjectId(userId);
  const currentMonth = now.toISOString().slice(0, 7);

  const [
    activeSessionsCount,
    totalSessionsCount,
    groupsCount,
    badgesCount,
    wallet,
    reportsAgainstCount,
    reportsFiledCount,
    aiUsage,
    recentAuditLogs,
  ] = await Promise.all([
    Session.countDocuments({
      userId: oid,
      revoked: false,
      expiresAt: { $gt: now },
    }),
    Session.countDocuments({ userId: oid }),
    Group.countDocuments({ "members.userId": oid }),
    UserBadge.countDocuments({ userId: oid }),
    Wallet.findOne({ userId: oid })
      .select("balance totalEarned totalSpent")
      .lean(),
    Report.countDocuments({ reportedUserId: oid }),
    Report.countDocuments({ reporterId: oid }),
    AIUsage.findOne({ userId: oid, month: currentMonth }).lean(),
    AdminAuditLog.find({ targetType: "user", targetId: String(userId) })
      .sort({ createdAt: -1 })
      .limit(20)
      .lean(),
  ]);

  const { publicKey, ...safeUser } = user;
  return {
    user: {
      ...safeUser,
      id: String(user._id),
      isOnline: onlineUsers.has(String(user._id)),
      e2eeKeyConfigured: Boolean(publicKey),
      effectiveAdminRole: resolveAdminRole(user),
    },
    metrics: {
      activeSessionsCount,
      totalSessionsCount,
      groupsCount,
      badgesCount,
      wallet: wallet || { balance: 0, totalEarned: 0, totalSpent: 0 },
      reportsAgainstCount,
      reportsFiledCount,
      aiUsage: aiUsage || null,
    },
    recentAuditLogs,
  };
};

export const updateUserByAdmin = async ({ req, userId, payload }) => {
  if (!isValidObjectId(userId)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid user ID.");
  }
  const target = await User.findById(userId).select(SAFE_USER_LIST_SELECT);
  if (!target) {
    throw new ApiError(StatusCodes.NOT_FOUND, "User not found.");
  }

  const allowedUpdates = {};
  if (payload.fullName !== undefined)
    allowedUpdates.fullName = payload.fullName;
  if (payload.username !== undefined)
    allowedUpdates.username = payload.username;
  if (payload.bio !== undefined) allowedUpdates.bio = payload.bio;
  if (payload.verified !== undefined)
    allowedUpdates.verified = Boolean(payload.verified);

  const updated = await User.findByIdAndUpdate(
    userId,
    { $set: allowedUpdates },
    { new: true, runValidators: true },
  )
    .select(SAFE_USER_LIST_SELECT)
    .lean();

  await recordAuditLog({
    req,
    action: "user.update",
    targetType: "user",
    targetId: String(userId),
    reason: payload.reason || "Profile metadata update",
    metadata: {
      updatedFields: Object.keys(allowedUpdates),
      values: allowedUpdates,
    },
  });

  emitAdminEvent("admin:users", "admin:user:updated", {
    userId: String(userId),
    fields: Object.keys(allowedUpdates),
  });

  return { ...updated, id: String(updated._id) };
};

export const changeUserStatus = async ({
  req,
  userId,
  nextStatus,
  reason,
  terminateSessions = true,
}) => {
  if (!isValidObjectId(userId)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid user ID.");
  }
  const actorId = String(req.user._id || req.user.id);
  if (actorId === String(userId) && nextStatus !== "active") {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      "You cannot suspend or ban your own account.",
    );
  }

  const target = await User.findById(userId).select(
    "fullName email role adminRole status tokenVersion",
  );
  if (!target) {
    throw new ApiError(StatusCodes.NOT_FOUND, "User not found.");
  }

  const targetEffectiveRole = resolveAdminRole(target);
  const actorRole = resolveAdminRole(req.user);
  if (targetEffectiveRole === "super_admin" && actorRole !== "super_admin") {
    throw new ApiError(
      StatusCodes.FORBIDDEN,
      "Only a Super Admin can modify the status of another Super Admin.",
    );
  }

  const previousStatus = target.status;
  target.status = nextStatus;
  target.statusReason = reason || null;
  target.statusUpdatedAt = new Date();
  target.statusUpdatedBy = req.user._id || req.user.id;

  if (nextStatus !== "active" && terminateSessions) {
    target.tokenVersion = (target.tokenVersion || 0) + 1;
  }

  await target.save({ validateBeforeSave: false });

  if (nextStatus !== "active" && terminateSessions) {
    await Session.updateMany(
      { userId: target._id, revoked: false },
      { $set: { revoked: true } },
    );
    io.to(String(target._id)).emit("session:revoked", { all: true, reason });
    await disconnectUser(target._id);
    await disconnectAdminSockets(target._id);
  }

  const action =
    nextStatus === "suspended"
      ? "user.suspend"
      : nextStatus === "banned"
        ? "user.ban"
        : "user.reactivate";

  await recordAuditLog({
    req,
    action,
    targetType: "user",
    targetId: String(target._id),
    reason,
    metadata: { previousStatus, nextStatus, terminateSessions },
  });

  emitAdminEvent("admin:users", "admin:user:status", {
    userId: String(target._id),
    previousStatus,
    status: nextStatus,
    reason,
  });

  if (nextStatus === "active") {
    notificationService
      .dispatchNotification({
        recipientId: target._id,
        category: "system",
        type: "system_announcement",
        title: "Account Reactivated",
        body: "Your account access has been restored by an administrator.",
        priority: "high",
      })
      .catch(() => {});
  }

  return {
    id: String(target._id),
    status: target.status,
    statusReason: target.statusReason,
    statusUpdatedAt: target.statusUpdatedAt,
  };
};

/**
 * Permanently deletes a user account and associated resources using existing cleanup pipeline.
 */
export const deleteUserByAdmin = async ({ req, userId, reason }) => {
  if (!isValidObjectId(userId)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid user ID.");
  }
  const actorId = String(req.user._id || req.user.id);
  if (actorId === String(userId)) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      "You cannot delete your own account.",
    );
  }

  const target = await User.findById(userId)
    .select("fullName email role adminRole status")
    .lean();
  if (!target) {
    throw new ApiError(StatusCodes.NOT_FOUND, "User not found.");
  }
  if (
    resolveAdminRole(target) === "super_admin" &&
    resolveAdminRole(req.user) !== "super_admin"
  ) {
    throw new ApiError(
      StatusCodes.FORBIDDEN,
      "Only a Super Admin can delete a Super Admin.",
    );
  }

  await disconnectAdminSockets(userId);
  await forceDeleteUserByAdmin(userId);

  await recordAuditLog({
    req,
    action: "user.delete",
    targetType: "user",
    targetId: String(userId),
    reason,
    metadata: {
      deletedEmail: target.email,
      deletedFullName: target.fullName,
      previousRole: target.role,
    },
  });

  emitAdminEvent("admin:users", "admin:user:deleted", {
    userId: String(userId),
  });

  return { deletedUserId: String(userId) };
};
