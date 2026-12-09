/**
 * Centralized Block & Relationship Enforcement Service
 *
 * Single source of truth for:
 *  - Bidirectional block checks: isBlocked(userA, userB)
 *  - Batch block context resolution for viewer queries
 *  - Transactional/idempotent block + bidirectional contact removal + request invalidation
 *  - Unblock without automatic contact or request restoration
 */

import mongoose from "mongoose";
import { StatusCodes } from "http-status-codes";
import ApiError from "../../../shared/errors/api-error.js";
import User from "../../users/models/users.model.js";
import Contact from "../../contacts/models/contact.model.js";
import ContactRequest, {
  CONTACT_REQUEST_STATUS,
} from "../../contacts/models/contact-request.model.js";
import {
  isValidObjectId,
  toObjectId,
} from "../../../shared/utils/object-id.util.js";
import { io, refreshPrivacy, invalidateBlockCacheForUser } from "../../../infrastructure/socket/socket.js";
import { settingsRoom } from "../../../infrastructure/socket/socket-state.js";
import * as contactEvents from "../../contacts/events/contact.events.js";

let terminateCallsHook = null;

/**
 * Registers an optional hook to terminate live 1:1 calls when a block occurs.
 */
export const registerCallTerminationHook = (fn) => {
  terminateCallsHook = typeof fn === "function" ? fn : null;
};

/**
 * Canonical bidirectional block check: returns true if either userA blocked userB
 * or userB blocked userA.
 */
export const isBlocked = async (userA, userB, options = {}) => {
  if (!isValidObjectId(userA) || !isValidObjectId(userB)) return false;
  if (String(userA) === String(userB)) return false;

  const oA = toObjectId(userA);
  const oB = toObjectId(userB);
  const query = User.exists({
    $or: [
      { _id: oA, blockedUsers: oB },
      { _id: oB, blockedUsers: oA },
    ],
  });
  if (options.session) query.session(options.session);
  const found = await query;
  return Boolean(found);
};

/**
 * Batch-fetches both directions of blocking between viewerId and a list of targetIds.
 */
export const getBlockedContextForViewer = async (
  viewerId,
  targetIds = [],
  options = {},
) => {
  if (!isValidObjectId(viewerId)) {
    return {
      blockedByMe: new Set(),
      blockedMe: new Set(),
      isBlockedWith: () => false,
    };
  }

  const vIdStr = String(viewerId);
  const vOid = toObjectId(viewerId);
  const cleanTargetOids = [];
  for (const id of targetIds) {
    if (isValidObjectId(id) && String(id) !== vIdStr) {
      cleanTargetOids.push(toObjectId(id));
    }
  }

  const meQuery = User.findById(vOid).select("blockedUsers").lean();
  if (options.session) meQuery.session(options.session);

  const blockersQuery = cleanTargetOids.length
    ? User.find({ _id: { $in: cleanTargetOids }, blockedUsers: vOid })
        .select("_id")
        .lean()
    : User.find({ blockedUsers: vOid }).select("_id").lean();
  if (options.session) blockersQuery.session(options.session);

  const [meDoc, blockers] = await Promise.all([meQuery, blockersQuery]);
  const blockedByMe = new Set((meDoc?.blockedUsers || []).map(String));
  const blockedMe = new Set((blockers || []).map((b) => String(b._id)));

  return {
    blockedByMe,
    blockedMe,
    isBlockedWith: (otherId) => {
      if (!otherId) return false;
      const key = String(otherId);
      return blockedByMe.has(key) || blockedMe.has(key);
    },
  };
};

const isTransactionUnsupportedError = (err) => {
  const msg = String(err?.message || "").toLowerCase();
  return (
    err?.code === 20 ||
    err?.codeName === "IllegalOperation" ||
    msg.includes("transaction numbers are only allowed on a replica set") ||
    msg.includes("transactions are not supported")
  );
};

async function runWithOptionalTransaction(work) {
  let session = null;
  try {
    session = await mongoose.startSession();
    let result;
    await session.withTransaction(async () => {
      result = await work(session);
    });
    return result;
  } catch (err) {
    if (isTransactionUnsupportedError(err)) {
      return work(null);
    }
    throw err;
  } finally {
    if (session) {
      await session.endSession().catch(() => {});
    }
  }
}

/**
 * Blocks targetId on behalf of blockerId and atomically cleans up:
 *  - adds targetId to blockerId.blockedUsers & removes from favorites
 *  - removes Contact documents in BOTH directions
 *  - cancels all PENDING ContactRequest documents in BOTH directions
 *  - increments privacyVersion for sync
 * Never reports success if required contact/request cleanup fails.
 */
export const blockUserAndCleanup = async (blockerId, targetId) => {
  if (!isValidObjectId(blockerId) || !isValidObjectId(targetId)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid user ID.");
  }
  if (String(blockerId) === String(targetId)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "You can't block yourself.");
  }

  const blockerOid = toObjectId(blockerId);
  const targetOid = toObjectId(targetId);

  const targetExists = await User.exists({ _id: targetOid });
  if (!targetExists) {
    throw new ApiError(StatusCodes.NOT_FOUND, "User not found.");
  }

  const { updatedUser, cancelledRequests } = await runWithOptionalTransaction(
    async (session) => {
      const sOpts = session ? { session } : {};

      const pendingDocs = await ContactRequest.find(
        {
          status: CONTACT_REQUEST_STATUS.PENDING,
          $or: [
            { senderId: blockerOid, recipientId: targetOid },
            { senderId: targetOid, recipientId: blockerOid },
          ],
        },
        "_id senderId recipientId",
        sOpts,
      ).lean();

      const updated = await User.findByIdAndUpdate(
        blockerOid,
        {
          $addToSet: { blockedUsers: targetOid },
          $pull: { favorites: targetOid },
          $set: { privacyUpdatedAt: new Date() },
          $inc: { privacyVersion: 1 },
        },
        { new: true, ...sOpts },
      ).lean();

      if (!updated) {
        throw new ApiError(StatusCodes.NOT_FOUND, "User not found.");
      }

      const [delA, delB, reqCancelRes] = await Promise.all([
        Contact.deleteMany({ ownerId: blockerOid, contactId: targetOid }, sOpts),
        Contact.deleteMany({ ownerId: targetOid, contactId: blockerOid }, sOpts),
        ContactRequest.updateMany(
          {
            status: CONTACT_REQUEST_STATUS.PENDING,
            $or: [
              { senderId: blockerOid, recipientId: targetOid },
              { senderId: targetOid, recipientId: blockerOid },
            ],
          },
          {
            $set: {
              status: CONTACT_REQUEST_STATUS.CANCELLED,
              respondedAt: new Date(),
            },
          },
          sOpts,
        ),
      ]);

      // Sanity guard: verify neither directional contact nor pending request remains
      const [remContacts, remPending] = await Promise.all([
        Contact.countDocuments(
          {
            $or: [
              { ownerId: blockerOid, contactId: targetOid },
              { ownerId: targetOid, contactId: blockerOid },
            ],
          },
          sOpts,
        ),
        ContactRequest.countDocuments(
          {
            status: CONTACT_REQUEST_STATUS.PENDING,
            $or: [
              { senderId: blockerOid, recipientId: targetOid },
              { senderId: targetOid, recipientId: blockerOid },
            ],
          },
          sOpts,
        ),
      ]);

      if (remContacts > 0 || remPending > 0 || !delA?.acknowledged || !delB?.acknowledged || !reqCancelRes?.acknowledged) {
        throw new ApiError(
          StatusCodes.INTERNAL_SERVER_ERROR,
          "Block cleanup failed to remove all contact relationships.",
        );
      }

      return { updatedUser: updated, cancelledRequests: pendingDocs };
    },
  );

  // Immediately invalidate in-memory socket block cache on both users
  invalidateBlockCacheForUser(String(blockerId));
  invalidateBlockCacheForUser(String(targetId));

  // Terminate any live 1:1 call between these users immediately
  if (terminateCallsHook) {
    try {
      await terminateCallsHook(String(blockerId), String(targetId));
    } catch (e) {
      console.error("[block.service] terminateCallsHook error:", e?.message || e);
    }
  }

  invalidateBlockCacheForUser(String(blockerId));
  invalidateBlockCacheForUser(String(targetId));

  const blockerStr = String(blockerId);
  const targetStr = String(targetId);

  const relationsPayload = {
    blockedUsers: (updatedUser.blockedUsers || []).map(String),
    favorites: (updatedUser.favorites || []).map(String),
    version: Number(updatedUser.privacyVersion || 1),
    updatedAt: updatedUser.privacyUpdatedAt
      ? new Date(updatedUser.privacyUpdatedAt).toISOString()
      : new Date().toISOString(),
  };

  try {
    io.to(blockerStr).to(settingsRoom(blockerStr)).emit("relationsUpdated", relationsPayload);
    io.to(blockerStr).to(settingsRoom(blockerStr)).emit("blocked-contacts:updated", relationsPayload);

    contactEvents.emitContactRemoved(blockerStr, { contactId: targetStr });
    contactEvents.emitContactRemoved(targetStr, { contactId: blockerStr });
    contactEvents.emitContactBlocked(blockerStr, { userId: targetStr });
    // Neutral signal so target user's client purges cached profile/requests/contacts for blocker without revealing sensitive details
    contactEvents.emitRelationshipInvalidated(targetStr, { userId: blockerStr });

    for (const reqDoc of cancelledRequests) {
      const reqIdStr = String(reqDoc._id);
      if (String(reqDoc.senderId) === blockerStr) {
        contactEvents.emitContactRequestCancelled(targetStr, {
          requestId: reqIdStr,
          cancelledBy: blockerStr,
        });
      } else {
        contactEvents.emitContactRequestRejected(targetStr, {
          requestId: reqIdStr,
          rejectedBy: blockerStr,
        });
      }
    }

    io.to(blockerStr).emit("user:profile-updated", { userId: targetStr });
    io.to(targetStr).emit("user:profile-updated", { userId: blockerStr });
  } catch (e) {
    console.error("[block.service] socket emit error:", e?.message || e);
  }

  try {
    await refreshPrivacy(blockerStr);
    await refreshPrivacy(targetStr);
  } catch (e) {
    console.error("[block.service] refreshPrivacy error:", e?.message || e);
  }

  return updatedUser;
};

/**
 * Removes targetId from blockerId.blockedUsers.
 * Does NOT recreate contacts or restore cancelled contact requests.
 */
export const unblockUserRelation = async (blockerId, targetId) => {
  if (!isValidObjectId(blockerId) || !isValidObjectId(targetId)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid user ID.");
  }
  if (String(blockerId) === String(targetId)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "You can't unblock yourself.");
  }

  const blockerOid = toObjectId(blockerId);
  const targetOid = toObjectId(targetId);

  const targetExists = await User.exists({ _id: targetOid });
  if (!targetExists) {
    throw new ApiError(StatusCodes.NOT_FOUND, "User not found.");
  }

  const updatedUser = await User.findByIdAndUpdate(
    blockerOid,
    {
      $pull: { blockedUsers: targetOid },
      $set: { privacyUpdatedAt: new Date() },
      $inc: { privacyVersion: 1 },
    },
    { new: true },
  ).lean();

  if (!updatedUser) {
    throw new ApiError(StatusCodes.NOT_FOUND, "User not found.");
  }

  invalidateBlockCacheForUser(String(blockerId));
  invalidateBlockCacheForUser(String(targetId));

  const blockerStr = String(blockerId);
  const targetStr = String(targetId);
  const relationsPayload = {
    blockedUsers: (updatedUser.blockedUsers || []).map(String),
    favorites: (updatedUser.favorites || []).map(String),
    version: Number(updatedUser.privacyVersion || 1),
    updatedAt: updatedUser.privacyUpdatedAt
      ? new Date(updatedUser.privacyUpdatedAt).toISOString()
      : new Date().toISOString(),
  };

  try {
    io.to(blockerStr).to(settingsRoom(blockerStr)).emit("relationsUpdated", relationsPayload);
    io.to(blockerStr).to(settingsRoom(blockerStr)).emit("blocked-contacts:updated", relationsPayload);
    contactEvents.emitContactUnblocked(blockerStr, { userId: targetStr });
    io.to(blockerStr).emit("user:profile-updated", { userId: targetStr });
    // Notify reverse side only if they haven't blocked us (otherwise still masked server-side)
    io.to(targetStr).emit("user:profile-updated", { userId: blockerStr });
  } catch (e) {
    console.error("[block.service] unblock socket emit error:", e?.message || e);
  }

  try {
    await refreshPrivacy(blockerStr);
    await refreshPrivacy(targetStr);
  } catch (e) {
    console.error("[block.service] unblock refreshPrivacy error:", e?.message || e);
  }

  return updatedUser;
};

export default {
  isBlocked,
  getBlockedContextForViewer,
  registerCallTerminationHook,
  blockUserAndCleanup,
  unblockUserRelation,
};
