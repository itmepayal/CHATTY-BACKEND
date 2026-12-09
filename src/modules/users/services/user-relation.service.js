/**
 * User Relation Service
 * Manages relationships between users such as favorites and blocked users.
 */

import { StatusCodes } from "http-status-codes";
import * as userRepository from "../repositories/user.repository.js";
import { getVisibleUserProfile } from "../../privacy/services/privacy-visibility.service.js";
import {
  isBlocked,
  blockUserAndCleanup,
  unblockUserRelation,
} from "../../privacy/services/block.service.js";
import ApiError from "../../../shared/errors/api-error.js";
import formatUser from "../utils/format-user.js";
import {
  isValidObjectId,
  toObjectId,
} from "../../../shared/utils/object-id.util.js";
import { io } from "../../../infrastructure/socket/socket.js";
import { settingsRoom } from "../../../infrastructure/socket/socket-state.js";

export const getBlockedUsers = async (userId) => {
  const me = await userRepository.findByIdLeanSelect(userId, "blockedUsers");
  const blockedIds = (me?.blockedUsers || []).map(toObjectId);
  if (!blockedIds.length) return [];

  const list = await userRepository
    .find({ _id: { $in: blockedIds } }, "_id fullName username avatar email")
    .lean();

  return list.map((u) => ({
    id: String(u._id),
    _id: u._id,
    fullName: u.fullName,
    username: u.username || "",
    avatar: u.avatar?.url || (typeof u.avatar === "string" ? u.avatar : ""),
    email: u.email,
  }));
};

/** Returns only the signed-in user's favorites, with profile fields filtered by visibility rules. */
export const getFavorites = async (userId) => {
  const me = await userRepository.findByIdLeanSelect(userId, "favorites");
  if (!me) throw new ApiError(StatusCodes.NOT_FOUND, "User not found.");

  const ids = [...new Set((me.favorites || []).map(String))].filter(
    (id) => isValidObjectId(id) && id !== String(userId),
  );
  if (ids.length === 0) return [];

  const available = await userRepository
    .find({ _id: { $in: ids.map(toObjectId) } }, "_id")
    .lean();
  const availableIds = new Set(available.map((user) => String(user._id)));
  const safeProfiles = await Promise.all(
    ids
      .filter((id) => availableIds.has(id))
      .map((id) => getVisibleUserProfile(userId, id)),
  );
  return safeProfiles.filter(Boolean);
};

export const applyRelation = async (myId, targetId, field, action, message) => {
  if (!isValidObjectId(targetId)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid user ID.");
  }
  if (String(targetId) === String(myId)) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      "You can't do this to yourself.",
    );
  }
  if (!(await userRepository.existsById(targetId))) {
    throw new ApiError(StatusCodes.NOT_FOUND, "User not found.");
  }

  const targetObjectId = toObjectId(targetId);

  if (field === "blockedUsers") {
    const updatedUser =
      action === "add"
        ? await blockUserAndCleanup(myId, targetId)
        : await unblockUserRelation(myId, targetId);
    return { user: formatUser(updatedUser) };
  }

  if (field === "favorites" && action === "add") {
    const blocked = await isBlocked(myId, targetId);
    if (blocked) {
      throw new ApiError(
        StatusCodes.BAD_REQUEST,
        "Unblock this user before adding to favorites.",
      );
    }
  }

  const update =
    action === "add"
      ? { $addToSet: { [field]: targetObjectId } }
      : { $pull: { [field]: targetObjectId } };

  const updatedUser = await userRepository.findByIdAndUpdate(
    myId,
    {
      ...update,
      $set: { ...(update.$set || {}), privacyUpdatedAt: new Date() },
      $inc: { privacyVersion: 1 },
    },
    { new: true },
  );

  if (!updatedUser) {
    throw new ApiError(StatusCodes.NOT_FOUND, "User not found.");
  }

  const relationsPayload = {
    blockedUsers: (updatedUser.blockedUsers || []).map(String),
    favorites: (updatedUser.favorites || []).map(String),
    version: Number(updatedUser.privacyVersion || 1),
    updatedAt: updatedUser.privacyUpdatedAt
      ? new Date(updatedUser.privacyUpdatedAt).toISOString()
      : new Date().toISOString(),
  };

  io.to(String(myId))
    .to(settingsRoom(myId))
    .emit("relationsUpdated", relationsPayload);

  return { user: formatUser(updatedUser) };
};

const userRelationService = {
  applyRelation,
  getBlockedUsers,
  getFavorites,
};

export default userRelationService;
