import { StatusCodes } from "http-status-codes";
import * as userRepository from "../modules/users/repositories/user.repository.js";
import { verifyUnlockToken } from "../modules/users/utils/lock-token.util.js";
import { getOrFetchPrivacy } from "../infrastructure/socket/socket-state.js";

/**
 * Reusable middleware that checks whether the target conversation or group
 * is in the caller's lockedChats. If locked, requires a valid X-Chat-Unlock-Token.
 * Returns 423 Locked with { code: "CHAT_LOCKED" } on missing or invalid tokens.
 */
export const verifyChatLockAccess = async (req, targetChatId) => {
  const cid = String(targetChatId || "");
  if (!cid) return { unlocked: true };

  const userId = req.user?._id || req.user?.id;
  if (!userId) return { unlocked: true };

  const privacy = await getOrFetchPrivacy(userId);
  const lockedChats = (privacy?.lockedChats || []).map(String);
  if (!lockedChats.includes(cid)) {
    return { unlocked: true };
  }

  const rawToken =
    req.header?.("X-Chat-Unlock-Token") ||
    req.header?.("x-chat-unlock-token") ||
    req.header?.("X-Unlock-Token") ||
    req.header?.("x-unlock-token") ||
    req.query?.unlockToken;

  if (!rawToken) {
    return { unlocked: false, message: "Conversation is locked." };
  }

  const decoded = verifyUnlockToken(rawToken);
  if (!decoded) {
    return { unlocked: false, message: "Invalid or expired unlock token." };
  }

  if (String(decoded.userId) !== String(userId)) {
    return { unlocked: false, message: "Unlock token does not belong to the current user." };
  }

  if (String(decoded.scope) !== cid) {
    return { unlocked: false, message: "Unlock token scope does not cover this conversation." };
  }

  const userDoc = await userRepository
    .findById(userId)
    .select("+lockEpoch +chatLockEpoch +deviceAppLocks");
  if (userDoc && decoded.lockEpoch !== undefined) {
    const deviceEntry =
      decoded.deviceId && Array.isArray(userDoc.deviceAppLocks)
        ? userDoc.deviceAppLocks.find((d) => d?.deviceId === decoded.deviceId)
        : null;
    const currentEpoch = deviceEntry
      ? deviceEntry.lockEpoch || 0
      : userDoc.chatLockEpoch || 0;
    if (decoded.lockEpoch < currentEpoch) {
      return { unlocked: false, message: "Unlock token has been invalidated." };
    }
  }

  if (decoded.sessionId && req.sessionId) {
    if (String(decoded.sessionId) !== String(req.sessionId)) {
      return { unlocked: false, message: "Unlock token is not valid for this session." };
    }
  }

  req.chatUnlocked = true;
  return { unlocked: true };
};

export const requireChatUnlocked = (chatIdParam = "id") => {
  return async (req, res, next) => {
    try {
      const targetChatId = String(
        req.params?.[chatIdParam] ||
        req.body?.[chatIdParam] ||
        req.query?.[chatIdParam] ||
        "",
      );

      if (!targetChatId) {
        return next();
      }

      const result = await verifyChatLockAccess(req, targetChatId);
      if (!result.unlocked) {
        return res.status(StatusCodes.LOCKED).json({
          success: false,
          code: "CHAT_LOCKED",
          message: result.message || "Conversation is locked.",
        });
      }
      return next();
    } catch (err) {
      console.error("[requireChatUnlocked] error:", err?.message || err);
      return res.status(StatusCodes.LOCKED).json({
        success: false,
        code: "CHAT_LOCKED",
        message: "Failed to verify conversation lock status.",
      });
    }
  };
};

export default requireChatUnlocked;
