import { StatusCodes } from "http-status-codes";
import ApiError from "../../../shared/errors/api-error.js";
import { trackActivity } from "../../badges/services/achievement-engine.service.js";
import { isValidObjectId, toObjectId } from "../../../shared/utils/object-id.util.js";
import * as groupRepository from "../repositories/group.repository.js";
import { getPlatformSettings } from "../../admin/settings/settings.service.js";
import * as groupKeyRepository from "../repositories/group-key.repository.js";
import * as groupArchiveRepository from "../repositories/group-archive.repository.js";
import * as userRepository from "../../users/repositories/user.repository.js";
import * as locationShareRepository from "../../messaging/repositories/location-share.repository.js";
import {
  assertUsersAddable,
  getGroupAndMember,
  assertAdmin,
} from "../helpers/group.member.helpers.js";
import { parseIds } from "../../../shared/utils/validators.js";
import { parseBool, parseKeyEntries } from "../../messaging/utils/e2ee.js";
import {
  MAX_GROUP_MEMBERS,
  GROUP_ERROR_MESSAGES,
} from "../constants/index.js";
import { GROUP_SOCKET_EVENTS } from "../constants/group-events.constants.js";
import { assertCanAddToGroup } from "../../privacy/services/privacy-visibility.service.js";
import {
  canRemoveMember,
  canChangeMemberRole,
} from "../policies/group.policy.js";
import { deleteFileToCloudinary } from "../../../config/cloudinary.config.js";
import { uploadImage } from "./group-media.service.js";
import { validateInitialKeyEntries } from "./group-key.service.js";
import {
  joinGroupRoom,
  leaveGroupRoom,
  broadcastGroupRemoved,
} from "../events/group.events.js";
import { io } from "../../../infrastructure/socket/socket.js";
import { evictMemberFromGroupCall } from "../../calling/signaling/groupCallSignaling.js";
import {
  sid,
  getLatestKeyVersion,
  storeGroupKeys,
  requestKeyRotation,
  notifyKeysNeeded,
  loadGroup,
  presentGroup,
  emitGroupToMembers,
  stopUserShares,
  destroyGroup,
  safeUnlink,
} from "./group.service.js";
import * as notificationService from "../../notifications/services/notification.service.js";

export const createGroupWithMembers = async ({
  me,
  name,
  rawMemberIds,
  memberIds,
  file,
  avatar: initialAvatar,
  e2ee,
  wantsE2EE: initialWantsE2EE,
  keys,
  keyEntries: initialKeyEntries,
}) => {
  let avatar = initialAvatar;
  let uploadedAvatar = null;
  try {
    const meId = String(me);
    const parsedIds = memberIds || parseIds(rawMemberIds);
    const dedupedMemberIds = [...new Set(parsedIds.map(String))].filter(
      (id) => id !== meId,
    );

    const platformSettings = await getPlatformSettings({ fresh: true });
    const effectiveMaxMembers = Number(platformSettings?.maxGroupSize) || MAX_GROUP_MEMBERS;

    if (1 + dedupedMemberIds.length > effectiveMaxMembers) {
      throw new ApiError(
        StatusCodes.BAD_REQUEST,
        `Group member limit (${effectiveMaxMembers}) exceeded.`,
      );
    }

    const wantsE2EE =
      initialWantsE2EE !== undefined
        ? Boolean(initialWantsE2EE)
        : parseBool(e2ee);
    let keyEntries = initialKeyEntries || [];
    if (wantsE2EE && (!keyEntries || keyEntries.length === 0)) {
      keyEntries = parseKeyEntries(keys, 1);
      validateInitialKeyEntries({
        keyEntries,
        me: meId,
        memberIds: dedupedMemberIds,
      });
    }

    await assertUsersAddable(meId, dedupedMemberIds);
    await assertCanAddToGroup(meId, dedupedMemberIds);

    if (file?.path) {
      uploadedAvatar = await uploadImage(file);
      avatar = uploadedAvatar;
    }

    const created = await groupRepository.create({
      name,
      avatar,
      owner: meId,
      members: [
        { userId: meId, role: "admin" },
        ...dedupedMemberIds.map((userId) => ({ userId, role: "member" })),
      ],
      lastMessageAt: new Date(),
      keyVersion: wantsE2EE ? 1 : 0,
    });

    if (wantsE2EE) {
      try {
        await storeGroupKeys(created._id, keyEntries, meId);
      } catch (error) {
        await groupRepository.deleteOne({ _id: created._id });
        throw error;
      }
    }

    [meId, ...dedupedMemberIds].forEach((id) => joinGroupRoom(id, created._id));

    const group = await loadGroup(created._id);
    await emitGroupToMembers(group, GROUP_SOCKET_EVENTS.GROUP_CREATED);

    trackActivity(meId, "groups_created", 1);
    trackActivity(meId, "groups_joined", 1, { distinctKey: String(created._id) });
    for (const memberId of dedupedMemberIds) {
      trackActivity(memberId, "groups_joined", 1, { distinctKey: String(created._id) });
    }
    if (created.groupType === "public" || created.visibility === "public") {
      trackActivity(meId, "communities_created", 1);
      trackActivity(meId, "communities_joined", 1, { distinctKey: String(created._id) });
    }

    return presentGroup(group, {}, meId);
  } catch (error) {
    if (uploadedAvatar?.public_id) {
      await deleteFileToCloudinary(uploadedAvatar.public_id, "image").catch(
        () => {},
      );
    }
    throw error;
  } finally {
    if (file?.path) {
      await safeUnlink(file.path);
    }
  }
};

export const addMembersToGroup = async ({ group, me, rawMemberIds }) => {
  const { assertGroupGovernanceAllows } = await import("./group.service.js");
  assertGroupGovernanceAllows(group, "add_member", me);
  const meId = String(me);
  const existing = new Set(group.members.map((m) => sid(m.userId)));
  const newIds = parseIds(rawMemberIds).filter(
    (id) => !existing.has(id) && id !== meId,
  );

  if (!newIds.length) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      GROUP_ERROR_MESSAGES.NO_NEW_MEMBERS,
    );
  }

  const platformSettings = await getPlatformSettings({ fresh: true });
  const effectiveMaxMembers = Number(platformSettings?.maxGroupSize) || MAX_GROUP_MEMBERS;

  if (group.members.length + newIds.length > effectiveMaxMembers) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      `Group member limit (${effectiveMaxMembers}) exceeded.`,
    );
  }

  await assertUsersAddable(meId, newIds);
  await assertCanAddToGroup(meId, newIds);

  const joinedAt = new Date();
  const memberEntries = newIds.map((userId) => ({
    userId: toObjectId(userId),
    role: "member",
    joinedAt,
  }));
  const newObjectIds = newIds.map((id) => toObjectId(id));

  // Atomic conditional capacity enforcement prevents concurrent additions from exceeding cap
  const updatedGroup = await groupRepository.findOneAndUpdate(
    {
      _id: group._id,
      "members.userId": { $nin: newObjectIds },
      $expr: {
        $lte: [
          { $add: [{ $size: "$members" }, memberEntries.length] },
          effectiveMaxMembers,
        ],
      },
    },
    {
      $push: {
        members: { $each: memberEntries },
      },
    },
    { new: true },
  );

  if (!updatedGroup) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      `Group member limit (${effectiveMaxMembers}) exceeded or members already added.`,
    );
  }

  newIds.forEach((id) => joinGroupRoom(id, group._id));

  const full = await loadGroup(group._id);
  await emitGroupToMembers(full, GROUP_SOCKET_EVENTS.GROUP_CREATED, [
    ...existing,
  ]);
  await emitGroupToMembers(full, GROUP_SOCKET_EVENTS.GROUP_UPDATED, newIds);

  await notifyKeysNeeded(full, newIds);

  for (const id of newIds) {
    trackActivity(id, "groups_joined", 1, { distinctKey: String(group._id) });
    if (group.groupType === "public" || group.visibility === "public") {
      trackActivity(id, "communities_joined", 1, { distinctKey: String(group._id) });
    }
    if (String(id) !== meId) {
      notificationService
        .dispatchNotification({
          recipientId: id,
          senderId: meId,
          category: "group",
          type: "group_member_added",
          title: "Added to group",
          body: `You were added to ${group.name}`,
          data: { groupId: String(group._id) },
        })
        .catch(() => {});
    }
  }

  return presentGroup(full, {}, meId);
};

export const removeMemberFromGroup = async ({ group, me, targetId }) => {
  const meId = String(me);
  const tId = String(targetId);

  if (!isValidObjectId(tId)) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      GROUP_ERROR_MESSAGES.INVALID_USER_ID,
    );
  }

  const member = group.members.find((m) => sid(m.userId) === meId);
  canRemoveMember({ group, actorId: meId, targetId: tId, member });

  await stopUserShares(group, tId);

  group.members = group.members.filter((m) => sid(m.userId) !== tId);
  if (await getLatestKeyVersion(group._id)) group.keyRotationPending = true;
  await group.save();

  await Promise.all([
    locationShareRepository.updateMany(
      { groupId: group._id, sharerId: tId, status: "active" },
      { $set: { status: "stopped", endedAt: new Date() } },
    ),
    groupArchiveRepository.deleteMany({ ownerId: tId, groupId: group._id }),
    groupKeyRepository.deleteMany({ groupId: group._id, userId: tId }),
    userRepository.updateOne({ _id: tId }, { $pull: { lockedChats: String(group._id) } }),
  ]);

  leaveGroupRoom(tId, group._id);
  evictMemberFromGroupCall(io, group._id, tId, "removed");
  broadcastGroupRemoved(tId, {
    groupId: String(group._id),
    reason: "removed",
  });

  const full = await loadGroup(group._id);
  await emitGroupToMembers(full, GROUP_SOCKET_EVENTS.GROUP_UPDATED);

  await requestKeyRotation(group, "member_removed");

  if (tId !== meId) {
    notificationService
      .dispatchNotification({
        recipientId: tId,
        senderId: meId,
        category: "group",
        type: "group_member_removed",
        title: "Removed from group",
        body: `You were removed from ${group.name}`,
        data: { groupId: String(group._id) },
      })
      .catch(() => {});
  }

  return presentGroup(full, {}, meId);
};

export const changeMemberRole = async ({ group, me, targetId, role }) => {
  const { assertGroupGovernanceAllows } = await import("./group.service.js");
  assertGroupGovernanceAllows(group, "change_role", me);
  const meId = String(me);
  const tId = String(targetId);

  if (!isValidObjectId(tId)) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      GROUP_ERROR_MESSAGES.INVALID_USER_ID,
    );
  }

  const member = group.members.find((m) => sid(m.userId) === meId);
  canChangeMemberRole({
    group,
    actorId: meId,
    targetId: tId,
    newRole: role,
    member,
  });

  const target = group.members.find((m) => sid(m.userId) === tId);
  target.role = role;
  await group.save();

  const full = await loadGroup(group._id);
  await emitGroupToMembers(full, GROUP_SOCKET_EVENTS.GROUP_UPDATED);

  if (tId !== meId) {
    notificationService
      .dispatchNotification({
        recipientId: tId,
        senderId: meId,
        category: "group",
        type: "group_role_changed",
        title: "Role updated",
        body: `Your role in ${group.name} was changed to ${role}`,
        data: { groupId: String(group._id), role },
      })
      .catch(() => {});
  }

  return presentGroup(full, {}, meId);
};

export const leaveGroupFlow = async ({ group, me }) => {
  const meId = String(me);
  await stopUserShares(group, meId);

  group.members = group.members.filter((m) => sid(m.userId) !== meId);

  if (group.members.length === 0) {
    await destroyGroup(group);
    leaveGroupRoom(meId, group._id);
    broadcastGroupRemoved(meId, {
      groupId: String(group._id),
      reason: "left",
    });
    return { destroyed: true };
  }

  const byJoin = [...group.members].sort((a, b) => a.joinedAt - b.joinedAt);
  if (!group.members.some((m) => m.role === "admin")) {
    byJoin[0].role = "admin";
  }
  if (sid(group.owner) === meId) {
    const nextAdmin = byJoin.find((m) => m.role === "admin");
    group.owner = nextAdmin.userId?._id || nextAdmin.userId;
  }
  if (await getLatestKeyVersion(group._id)) group.keyRotationPending = true;
  await group.save();

  await Promise.all([
    locationShareRepository.updateMany(
      { groupId: group._id, sharerId: meId, status: "active" },
      { $set: { status: "stopped", endedAt: new Date() } },
    ),
    groupArchiveRepository.deleteMany({ ownerId: meId, groupId: group._id }),
    groupKeyRepository.deleteMany({ groupId: group._id, userId: meId }),
    userRepository.updateOne({ _id: meId }, { $pull: { lockedChats: String(group._id) } }),
  ]);

  leaveGroupRoom(meId, group._id);
  evictMemberFromGroupCall(io, group._id, meId, "left");
  broadcastGroupRemoved(meId, {
    groupId: String(group._id),
    reason: "left",
  });

  const full = await loadGroup(group._id);
  await emitGroupToMembers(full, GROUP_SOCKET_EVENTS.GROUP_UPDATED);

  await requestKeyRotation(group, "member_left");

  return { destroyed: false };
};

export const addMembersForRequest = async ({ groupId, me, rawMemberIds }) => {
  const { group, member } = await getGroupAndMember(groupId, me);
  assertAdmin(member);
  return addMembersToGroup({ group, me, rawMemberIds });
};

export const removeMemberForRequest = async ({ groupId, me, targetId }) => {
  const { group } = await getGroupAndMember(groupId, me);
  return removeMemberFromGroup({ group, me, targetId });
};

export const changeRoleForRequest = async ({ groupId, me, targetId, role }) => {
  const { group } = await getGroupAndMember(groupId, me);
  return changeMemberRole({ group, me, targetId, role });
};

export const leaveGroupForRequest = async ({ groupId, me }) => {
  const { group } = await getGroupAndMember(groupId, me);
  return leaveGroupFlow({ group, me });
};

const groupMemberService = {
  createGroupWithMembers,
  addMembersToGroup,
  removeMemberFromGroup,
  changeMemberRole,
  leaveGroupFlow,
  addMembersForRequest,
  removeMemberForRequest,
  changeRoleForRequest,
  leaveGroupForRequest,
};

export default groupMemberService;
