import { StatusCodes } from "http-status-codes";
import ApiError from "../../../shared/errors/api-error.js";
import GroupInvite from "../models/group-invite.model.js";
import Group from "../models/group.model.js";
import User from "../../users/models/users.model.js";
import { toObjectId } from "../../../shared/utils/object-id.util.js";
import { getPlatformSettings } from "../../admin/settings/settings.service.js";
import { MAX_GROUP_MEMBERS } from "../constants/index.js";
import { joinGroupRoom, emitToUser } from "../helpers/group.socket.helpers.js";
import { GROUP_SOCKET_EVENTS } from "../constants/group-events.constants.js";
import { assertGroupGovernanceAllows } from "./group.service.js";
import { trackActivity } from "../../badges/services/achievement-engine.service.js";

export const createGroupInvite = async (groupId, inviterId, inviteeId) => {
  const gId = String(groupId);
  const invId = String(inviterId);
  const tgtId = String(inviteeId);

  const group = await Group.findById(gId);
  if (!group) {
    throw new ApiError(StatusCodes.NOT_FOUND, "Group not found.");
  }
  assertGroupGovernanceAllows(group, "invite", invId);

  const isMember = group.members.some((m) => String(m.userId) === invId);
  if (!isMember) {
    throw new ApiError(StatusCodes.FORBIDDEN, "Only group members can send invitations.");
  }

  const isAlreadyMember = group.members.some((m) => String(m.userId) === tgtId);
  if (isAlreadyMember) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "User is already in this group.");
  }

  const platformSettings = await getPlatformSettings({ fresh: true });
  const effectiveMaxMembers = Number(platformSettings?.maxGroupSize) || MAX_GROUP_MEMBERS;
  if (group.members.length >= effectiveMaxMembers) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      `Group has reached the maximum member capacity (${effectiveMaxMembers}).`,
    );
  }

  const invitee = await User.findById(tgtId).select("_id fullName");
  if (!invitee) {
    throw new ApiError(StatusCodes.NOT_FOUND, "Target user not found.");
  }

  // Set 3 days expiration
  const expiresAt = new Date(Date.now() + 72 * 60 * 60 * 1000);

  const invite = await GroupInvite.findOneAndUpdate(
    { groupId: gId, inviteeId: tgtId, status: "pending" },
    { inviterId: invId, expiresAt, status: "pending" },
    { upsert: true, new: true, setDefaultsOnInsert: true },
  ).populate("groupId", "name avatar");

  emitToUser(tgtId, "group:invite-received", {
    inviteId: String(invite._id),
    groupId: gId,
    groupName: group.name,
    groupAvatar: group.avatar?.url || group.avatar || "",
    inviterId: invId,
    expiresAt,
  });

  return invite;
};

export const getMyGroupInvites = async (userId) => {
  const now = new Date();
  const invites = await GroupInvite.find({
    inviteeId: userId,
    status: "pending",
    expiresAt: { $gt: now },
  })
    .populate("groupId", "name avatar description members")
    .populate("inviterId", "fullName username avatar")
    .sort({ createdAt: -1 })
    .lean();

  return invites.map((inv) => ({
    id: String(inv._id),
    _id: inv._id,
    groupId: inv.groupId?._id,
    groupName: inv.groupId?.name || "Group",
    groupAvatar: inv.groupId?.avatar?.url || inv.groupId?.avatar || "",
    memberCount: inv.groupId?.members?.length || 0,
    inviter: {
      id: inv.inviterId?._id,
      fullName: inv.inviterId?.fullName || "User",
      username: inv.inviterId?.username || "",
      avatar: inv.inviterId?.avatar?.url || inv.inviterId?.avatar || "",
    },
    expiresAt: inv.expiresAt,
    createdAt: inv.createdAt,
  }));
};

export const acceptGroupInvite = async (inviteId, userId) => {
  const inv = await GroupInvite.findById(inviteId);
  if (!inv) {
    throw new ApiError(StatusCodes.NOT_FOUND, "Invitation not found.");
  }

  if (String(inv.inviteeId) !== String(userId)) {
    throw new ApiError(StatusCodes.FORBIDDEN, "This invitation is not for you.");
  }

  if (inv.status !== "pending" || inv.expiresAt < new Date()) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "This invitation has expired or was already used.");
  }

  const group = await Group.findById(inv.groupId);
  if (!group) {
    throw new ApiError(StatusCodes.NOT_FOUND, "The group no longer exists.");
  }

  const isAlreadyMember = group.members.some((m) => String(m.userId) === String(userId));
  if (!isAlreadyMember) {
    const platformSettings = await getPlatformSettings({ fresh: true });
    const effectiveMaxMembers = Number(platformSettings?.maxGroupSize) || MAX_GROUP_MEMBERS;

    const userObjectId = toObjectId(userId);
    const updatedGroup = await Group.findOneAndUpdate(
      {
        _id: group._id,
        "members.userId": { $ne: userObjectId },
        $expr: {
          $lte: [{ $add: [{ $size: "$members" }, 1] }, effectiveMaxMembers],
        },
      },
      {
        $push: {
          members: {
            userId: userObjectId,
            role: "member",
            joinedAt: new Date(),
          },
        },
      },
      { new: true },
    );

    if (!updatedGroup) {
      throw new ApiError(
        StatusCodes.BAD_REQUEST,
        `Cannot join group: member limit (${effectiveMaxMembers}) reached.`,
      );
    }
    trackActivity(userId, "groups_joined", 1, { distinctKey: String(group._id) });
    if (group.groupType === "public" || group.visibility === "public") {
      trackActivity(userId, "communities_joined", 1, { distinctKey: String(group._id) });
    }
  }

  const claimed = await GroupInvite.findOneAndUpdate(
    { _id: inv._id, status: "pending" },
    { $set: { status: "accepted" } },
    { new: true },
  );
  if (!claimed) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      "This invitation has already been processed.",
    );
  }

  joinGroupRoom(userId, group._id);

  emitToUser(String(userId), "group:joined", {
    groupId: String(group._id),
    name: group.name,
  });

  return { success: true, groupId: group._id, groupName: group.name };
};

export const declineGroupInvite = async (inviteId, userId) => {
  const inv = await GroupInvite.findById(inviteId);
  if (!inv) {
    throw new ApiError(StatusCodes.NOT_FOUND, "Invitation not found.");
  }

  if (String(inv.inviteeId) !== String(userId)) {
    throw new ApiError(StatusCodes.FORBIDDEN, "This invitation is not for you.");
  }

  inv.status = "declined";
  await inv.save();

  return { success: true, message: "Invitation declined." };
};
