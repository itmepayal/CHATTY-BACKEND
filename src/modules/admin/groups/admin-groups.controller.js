import { z } from "zod";
import { StatusCodes } from "http-status-codes";
import mongoose from "mongoose";
import asyncHandler from "../../../middlewares/asyncHandler.middleware.js";
import ApiResponse from "../../../shared/responses/api-response.js";
import ApiError from "../../../shared/errors/api-error.js";
import Group from "../../groups/models/group.model.js";
import GroupMessage from "../../groups/models/group-message.model.js";
import GroupKey from "../../groups/models/group-key.model.js";
import GroupInvite from "../../groups/models/group-invite.model.js";
import GroupArchive from "../../groups/models/group-archive.model.js";
import { terminateGroupCallByGroup } from "../../calling/signaling/groupCallSignaling.js";
import { io } from "../../../infrastructure/socket/socket.js";
import { recordAuditLog } from "../audit/services/admin-audit.service.js";
import { emitAdminEvent } from "../socket/admin.socket.js";
import { isValidObjectId } from "../../../shared/utils/object-id.util.js";
import { deleteFileToCloudinary } from "../../../config/cloudinary.config.js";

export const suspendGroupSchema = z.object({
  reason: z.string().trim().min(3, "Reason is required.").max(500),
});

export const listGroups = asyncHandler(async (req, res) => {
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));
  const { search = "", status = "" } = req.query;

  const filter = {};
  if (search && String(search).trim()) {
    const escaped = String(search).trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    filter.name = new RegExp(escaped, "i");
  }
  if (status === "suspended") {
    filter.status = "suspended";
  } else if (status === "active") {
    filter.status = { $ne: "suspended" };
  }

  const [groups, total] = await Promise.all([
    Group.find(filter)
      .select("name avatar owner members lastMessageAt status suspendedReason suspendedAt keyVersion keyRotationPending createdAt updatedAt")
      .populate("owner", "fullName email username status")
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    Group.countDocuments(filter),
  ]);

  const groupIds = groups.map((g) => g._id);
  const messageCounts = groupIds.length
    ? await GroupMessage.aggregate([
        { $match: { groupId: { $in: groupIds } } },
        { $group: { _id: "$groupId", count: { $sum: 1 } } },
      ])
    : [];
  const countMap = new Map(messageCounts.map((m) => [String(m._id), m.count]));

  const items = groups.map((g) => ({
    id: String(g._id),
    _id: g._id,
    name: g.name,
    avatar: g.avatar || null,
    owner: g.owner,
    memberCount: Array.isArray(g.members) ? g.members.length : 0,
    messageCount: countMap.get(String(g._id)) || 0,
    status: g.status || "active",
    suspendedReason: g.suspendedReason || null,
    suspendedAt: g.suspendedAt || null,
    keyVersion: g.keyVersion ?? 0,
    lastMessageAt: g.lastMessageAt || null,
    createdAt: g.createdAt,
  }));

  return new ApiResponse(
    StatusCodes.OK,
    {
      items,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
    },
    "Groups fetched.",
  ).send(res);
});

export const getGroupDetails = asyncHandler(async (req, res) => {
  const { groupId } = req.params;
  if (!isValidObjectId(groupId)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid group ID.");
  }

  const group = await Group.findById(groupId)
    .populate("owner", "fullName email username avatar status")
    .populate("members.userId", "fullName email username avatar status")
    .populate("suspendedBy", "fullName email")
    .lean();

  if (!group) {
    throw new ApiError(StatusCodes.NOT_FOUND, "Group not found.");
  }

  const oid = new mongoose.Types.ObjectId(groupId);
  const [messageCount, encryptedMessageCount, activeInvitesCount] = await Promise.all([
    GroupMessage.countDocuments({ groupId: oid }),
    GroupMessage.countDocuments({ groupId: oid, isEncrypted: true }),
    GroupInvite.countDocuments({ groupId: oid, isActive: { $ne: false } }),
  ]);

  // Note: Strictly E2EE zero-knowledge — never returns GroupMessage.text or GroupKey.wrappedKey
  return new ApiResponse(
    StatusCodes.OK,
    {
      group: {
        ...group,
        id: String(group._id),
        status: group.status || "active",
        memberCount: Array.isArray(group.members) ? group.members.length : 0,
      },
      metrics: {
        messageCount,
        encryptedMessageCount,
        activeInvitesCount,
      },
      e2eeNotice: "Message contents and wrapped group encryption keys are zero-knowledge and never exposed.",
    },
    "Group details fetched.",
  ).send(res);
});

export const suspendGroup = asyncHandler(async (req, res) => {
  const { groupId } = req.params;
  if (!isValidObjectId(groupId)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid group ID.");
  }
  const group = await Group.findById(groupId);
  if (!group) {
    throw new ApiError(StatusCodes.NOT_FOUND, "Group not found.");
  }

  group.status = "suspended";
  group.suspendedReason = req.body.reason;
  group.suspendedAt = new Date();
  group.suspendedBy = req.user._id || req.user.id;
  await group.save();

  terminateGroupCallByGroup(io, groupId, "group-suspended");

  await recordAuditLog({
    req,
    action: "group.suspend",
    targetType: "group",
    targetId: String(groupId),
    reason: req.body.reason,
    metadata: { groupName: group.name },
  });

  emitAdminEvent("admin:moderation", "admin:group:status", {
    groupId: String(groupId),
    status: "suspended",
  });

  return new ApiResponse(
    StatusCodes.OK,
    { id: String(groupId), status: "suspended", suspendedReason: group.suspendedReason },
    "Group suspended.",
  ).send(res);
});

export const reactivateGroup = asyncHandler(async (req, res) => {
  const { groupId } = req.params;
  if (!isValidObjectId(groupId)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid group ID.");
  }
  const group = await Group.findById(groupId);
  if (!group) {
    throw new ApiError(StatusCodes.NOT_FOUND, "Group not found.");
  }

  group.status = "active";
  group.suspendedReason = null;
  group.suspendedAt = null;
  group.suspendedBy = null;
  await group.save();

  await recordAuditLog({
    req,
    action: "group.reactivate",
    targetType: "group",
    targetId: String(groupId),
    reason: req.body?.reason || "Group reactivated by administrator",
    metadata: { groupName: group.name },
  });

  emitAdminEvent("admin:moderation", "admin:group:status", {
    groupId: String(groupId),
    status: "active",
  });

  return new ApiResponse(
    StatusCodes.OK,
    { id: String(groupId), status: "active" },
    "Group reactivated.",
  ).send(res);
});

export const deleteGroupByAdmin = asyncHandler(async (req, res) => {
  const { groupId } = req.params;
  if (!isValidObjectId(groupId)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid group ID.");
  }
  const group = await Group.findById(groupId);
  if (!group) {
    throw new ApiError(StatusCodes.NOT_FOUND, "Group not found.");
  }

  const groupName = group.name;
  const avatarPublicId = group.avatar?.public_id;
  terminateGroupCallByGroup(io, groupId, "group-deleted-by-admin");

  await Promise.all([
    GroupMessage.deleteMany({ groupId }),
    GroupKey.deleteMany({ groupId }),
    GroupInvite.deleteMany({ groupId }),
    GroupArchive.deleteMany({ groupId }),
    Group.findByIdAndDelete(groupId),
  ]);

  if (avatarPublicId) {
    await deleteFileToCloudinary(avatarPublicId, "image").catch(() => {});
  }

  await recordAuditLog({
    req,
    action: "group.delete",
    targetType: "group",
    targetId: String(groupId),
    reason: req.body?.reason || "Group removed by administrator",
    metadata: { groupName },
  });

  emitAdminEvent("admin:moderation", "admin:group:deleted", {
    groupId: String(groupId),
  });

  return new ApiResponse(
    StatusCodes.OK,
    { deletedGroupId: String(groupId) },
    "Group permanently deleted.",
  ).send(res);
});
