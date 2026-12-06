import mongoose from "mongoose";
import Badge, { BADGE_STATUSES } from "../models/badge.model.js";
import UserBadge from "../models/user-badge.model.js";
import AchievementProgress from "../models/achievement-progress.model.js";
import BadgeAuditLog from "../models/badge-audit-log.model.js";
import BadgeAutomationConfig from "../models/badge-automation-config.model.js";
import User from "../../users/models/users.model.js";
import Contact from "../../contacts/models/contact.model.js";
import { DEFAULT_BADGES } from "../data/default-badges.data.js";
import { normalizeCriteriaType } from "../data/achievement-rules.data.js";
import { io } from "../../../infrastructure/socket/socket.js";
import { dispatchNotification } from "../../notifications/services/notification.service.js";
import { NOTIFICATION_TYPES } from "../../notifications/models/notification.model.js";
import Wallet from "../../gifts/models/wallet.model.js";

const AUTOMATION_CACHE_TTL_MS = 2000;
let automationCache = null;
let automationCacheExpiresAt = 0;

export const invalidateBadgeAutomationCache = () => {
  automationCache = null;
  automationCacheExpiresAt = 0;
};

export const getBadgeAutomationConfig = async ({ fresh = false } = {}) => {
  const now = Date.now();
  if (!fresh && automationCache && now < automationCacheExpiresAt) {
    return automationCache;
  }
  let doc = await BadgeAutomationConfig.findOne({ key: "badge_automation_global" }).lean();
  if (!doc) {
    doc = await BadgeAutomationConfig.findOneAndUpdate(
      { key: "badge_automation_global" },
      {
        $setOnInsert: {
          key: "badge_automation_global",
          globalEnabled: true,
          disabledCriteriaTypes: [],
        },
      },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    ).lean();
  }
  automationCache = doc;
  automationCacheExpiresAt = now + AUTOMATION_CACHE_TTL_MS;
  return doc;
};

/**
 * Ensures all default badges exist in the database.
 * Run once on server startup or module initialization.
 */
export const ensureDefaultBadgesSeeded = async () => {
  try {
    for (const badgeDef of DEFAULT_BADGES) {
      const normalizedType = normalizeCriteriaType(badgeDef.criteria?.type);
      await Badge.findOneAndUpdate(
        { slug: badgeDef.slug },
        {
          $setOnInsert: {
            ...badgeDef,
            status: BADGE_STATUSES.ACTIVE,
            isActive: true,
            isDeleted: false,
            visibility: badgeDef.isSecret ? "secret" : "public",
            autoAwardEnabled: normalizedType !== "manual",
            allowManualAward: true,
          },
        },
        { upsert: true, new: true, setDefaultsOnInsert: true },
      );
    }
  } catch (error) {
    console.error("[AchievementEngine] Seed error:", error?.message || error);
  }
};

/**
 * Runs an async operation inside a MongoDB transaction when supported,
 * seamlessly falling back to non-transactional execution on standalone mongod.
 */
export const runWithOptionalTransaction = async (fn) => {
  let session = null;
  let useTx = false;
  try {
    session = await mongoose.startSession();
    session.startTransaction();
    useTx = true;
  } catch {
    session = null;
    useTx = false;
  }

  try {
    const res = await fn(useTx ? session : null);
    if (useTx) await session.commitTransaction();
    return res;
  } catch (err) {
    if (useTx && session) {
      await session.abortTransaction().catch(() => {});
    }
    if (
      useTx &&
      (err?.code === 20 ||
        err?.message?.includes("replica set member") ||
        err?.errorResponse?.code === 20)
    ) {
      return await fn(null);
    }
    throw err;
  } finally {
    if (session) session.endSession().catch(() => {});
  }
};

export const sanitizePublicBadgePayload = (badge) => ({
  _id: badge._id,
  slug: badge.slug,
  name: badge.name,
  description: badge.description,
  icon: badge.icon,
  imageUrl: badge.imageUrl || "",
  category: badge.category,
  rarity: badge.rarity,
  rewards: badge.rewards,
  color: badge.color,
});

/**
 * Evaluates and awards a badge to a user idempotently.
 * Never silently overwrites revoked awards during automatic evaluation.
 */
export const awardBadge = async (
  userId,
  badge,
  reason = "Achievement Criteria Met",
  adminId = null,
  options = {},
) => {
  if (!userId || !badge) return null;
  const effectiveStatus = badge.status || (badge.isActive === false ? "disabled" : "active");
  if (badge.isDeleted || effectiveStatus !== BADGE_STATUSES.ACTIVE) {
    return null;
  }

  try {
    const now = new Date();
    const awardSource = adminId ? "manual" : "automatic";

    const existing = await UserBadge.findOne({
      userId,
      badgeSlug: badge.slug,
    }).lean();

    if (existing) {
      // Never silently re-award a revoked badge through automatic or blind award calls
      if (existing.isRevoked) {
        return null;
      }
      return existing;
    }

    const createdUserBadge = await runWithOptionalTransaction(async (txSession) => {
      const opts = txSession ? { session: txSession } : {};

      const [created] = await UserBadge.create(
        [
          {
            userId,
            badgeId: badge._id,
            badgeSlug: badge.slug,
            unlockedAt: now,
            awardSource,
            awardedBy: adminId || null,
            awardReason: reason || "",
            adminNote: options.note || "",
            isFeatured: false,
            expiresAt:
              badge.isTemporary && badge.durationDays
                ? new Date(now.getTime() + badge.durationDays * 86400000)
                : null,
            history: [
              {
                action: "awarded",
                source: awardSource,
                actorId: adminId || null,
                reason: reason || "",
                note: options.note || "",
                at: now,
              },
            ],
          },
        ],
        opts,
      );

      if (badge.rewards?.coins > 0) {
        await Wallet.findOneAndUpdate(
          { userId },
          {
            $inc: {
              balance: badge.rewards.coins,
              totalReceived: badge.rewards.coins,
            },
          },
          { upsert: true, ...opts },
        );
      }

      const userDoc = await User.findById(userId)
        .select("featuredBadge")
        .session(txSession || null)
        .lean();
      if (userDoc && !userDoc.featuredBadge) {
        await User.findByIdAndUpdate(
          userId,
          { $set: { featuredBadge: badge._id } },
          opts,
        );
      }

      return created;
    });

    // Real-time socket event delivery to user's personal room (strictly sanitized public payload)
    if (io) {
      const payload = {
        badge: sanitizePublicBadgePayload(badge),
        userBadge: {
          _id: createdUserBadge._id,
          awardSource,
          unlockedAt: createdUserBadge.unlockedAt,
        },
        rewardCoins: badge.rewards?.coins || 0,
        unlockedAt: createdUserBadge.unlockedAt,
      };
      io.to(userId.toString()).emit("badge:unlocked", payload);
      io.to(userId.toString()).emit("achievement:completed", payload);
    }

    // Persistent notification dispatch
    try {
      await dispatchNotification({
        recipientId: userId,
        senderId: adminId || null,
        category: "achievement",
        type: NOTIFICATION_TYPES.ACHIEVEMENT_UNLOCKED,
        title: "Achievement Unlocked! 🏆",
        body: `You unlocked the ${String(badge.rarity || "common").toUpperCase()} badge: "${badge.name}"!`,
        data: {
          badgeId: String(badge._id),
          badgeSlug: badge.slug,
          rarity: badge.rarity,
          rewardCoins: badge.rewards?.coins || 0,
        },
      });
    } catch {
      // Non-fatal
    }

    // Legacy caller audit log compatibility when awardBadge is invoked directly with adminId
    if (adminId && !options.skipAuditLog) {
      await BadgeAuditLog.create({
        badgeId: badge._id,
        badgeSlug: badge.slug,
        badgeName: badge.name,
        userId,
        adminId,
        action: "manual_award",
        reason: reason || "",
        newState: {
          awardSource: "manual",
          unlockedAt: createdUserBadge.unlockedAt,
        },
      });
    }

    return createdUserBadge;
  } catch (error) {
    if (error?.code === 11000) {
      // Duplicate key race condition safely handled
      return null;
    }
    console.error("[AchievementEngine] awardBadge error:", error?.message || error);
    return null;
  }
};

/**
 * Central event-driven progress tracker.
 * Efficient, non-blocking, automation-config aware, and concurrency-safe.
 */
export const trackActivity = async (userId, activityType, count = 1, metadata = {}) => {
  if (!userId || !activityType) return;

  try {
    const normalizedType = normalizeCriteriaType(activityType);
    if (normalizedType === "manual") return;

    const config = await getBadgeAutomationConfig();
    if (!config?.globalEnabled) return;
    if (
      Array.isArray(config.disabledCriteriaTypes) &&
      config.disabledCriteriaTypes.includes(normalizedType)
    ) {
      return;
    }

    // Find all active, non-deleted, automation-enabled badges requiring this activity
    const eligibleBadges = await Badge.find({
      "criteria.type": normalizedType,
      isActive: true,
      isDeleted: { $ne: true },
      autoAwardEnabled: { $ne: false },
      $or: [{ status: BADGE_STATUSES.ACTIVE }, { status: { $exists: false } }],
    }).lean();

    if (!eligibleBadges || eligibleBadges.length === 0) return;

    const hasSnapshotValue =
      typeof metadata?.absoluteValue === "number" && Number.isFinite(metadata.absoluteValue);

    for (const badge of eligibleBadges) {
      const targetThreshold = Math.max(1, Number(badge.criteria?.threshold) || 1);
      let progress;

      if (hasSnapshotValue) {
        progress = await AchievementProgress.findOneAndUpdate(
          { userId, badgeSlug: badge.slug },
          {
            $setOnInsert: {
              criteriaType: normalizedType,
            },
            $set: {
              targetProgress: targetThreshold,
              lastTrackedAt: new Date(),
            },
            $max: {
              currentProgress: Math.max(0, metadata.absoluteValue),
            },
          },
          { upsert: true, new: true, setDefaultsOnInsert: true },
        );
      } else {
        progress = await AchievementProgress.findOneAndUpdate(
          { userId, badgeSlug: badge.slug },
          {
            $setOnInsert: {
              criteriaType: normalizedType,
            },
            $inc: { currentProgress: count },
            $set: {
              targetProgress: targetThreshold,
              lastTrackedAt: new Date(),
            },
          },
          { upsert: true, new: true, setDefaultsOnInsert: true },
        );
      }

      if (!progress) continue;

      if (progress.currentProgress >= progress.targetProgress && !progress.isCompleted) {
        // Atomic completion claim prevents duplicate concurrent awards and double coin credits
        const claimed = await AchievementProgress.findOneAndUpdate(
          {
            _id: progress._id,
            isCompleted: false,
            currentProgress: { $gte: progress.targetProgress },
          },
          {
            $set: {
              isCompleted: true,
              completedAt: new Date(),
            },
          },
          { new: true },
        );

        if (claimed) {
          await awardBadge(userId, badge, `Completed ${normalizedType} milestone`);
        }
      } else if (!progress.isCompleted) {
        if (io) {
          const progressPayload = {
            badgeSlug: badge.slug,
            currentProgress: progress.currentProgress,
            targetProgress: progress.targetProgress,
            percentage: Math.min(
              100,
              Math.round((progress.currentProgress / progress.targetProgress) * 100),
            ),
          };
          io.to(userId.toString()).emit("achievement:progress", progressPayload);
          io.to(userId.toString()).emit("badge:progress", progressPayload);
        }
      }
    }
  } catch (error) {
    console.error(
      `[AchievementEngine] trackActivity failed for ${activityType}:`,
      error?.message || error,
    );
  }
};

/**
 * Gets a user's full achievement dashboard with progress calculation.
 */
export const getUserAchievements = async (userId) => {
  const [allBadges, userBadges, userProgress] = await Promise.all([
    Badge.find({
      isActive: true,
      isDeleted: { $ne: true },
      $or: [{ status: BADGE_STATUSES.ACTIVE }, { status: { $exists: false } }],
    })
      .sort({ order: 1 })
      .lean(),
    UserBadge.find({ userId, isRevoked: false }).lean(),
    AchievementProgress.find({ userId }).lean(),
  ]);

  const earnedMap = new Map(userBadges.map((ub) => [ub.badgeSlug, ub]));
  const progressMap = new Map(userProgress.map((up) => [up.badgeSlug, up]));

  const visibleBadges = allBadges.filter(
    (b) => b.visibility !== "hidden" && !(b.isSecret && !earnedMap.has(b.slug)),
  );

  const achievements = visibleBadges.map((badge) => {
    const earned = earnedMap.get(badge.slug);
    const prog = progressMap.get(badge.slug);
    const target = badge.criteria?.threshold || 1;
    const current = earned ? target : Math.min(target, prog?.currentProgress || 0);
    const percentage = earned ? 100 : Math.min(100, Math.round((current / target) * 100));

    return {
      _id: badge._id,
      slug: badge.slug,
      name: badge.name,
      description: badge.description,
      icon: badge.icon,
      imageUrl: badge.imageUrl || "",
      category: badge.category,
      rarity: badge.rarity,
      rewards: badge.rewards,
      color: badge.color,
      isSecret: badge.isSecret,
      criteria: badge.criteria,
      isUnlocked: Boolean(earned),
      unlockedAt: earned?.unlockedAt || null,
      isFeatured: earned?.isFeatured || false,
      currentProgress: current,
      targetProgress: target,
      percentage,
    };
  });

  const totalBadges = visibleBadges.length;
  const unlockedCount = achievements.filter((a) => a.isUnlocked).length;
  const totalCompletionPercent =
    totalBadges > 0 ? Math.round((unlockedCount / totalBadges) * 100) : 0;

  const achieved = achievements.filter((a) => a.isUnlocked);
  const inProgress = achievements
    .filter((a) => !a.isUnlocked && a.currentProgress > 0)
    .sort((a, b) => b.percentage - a.percentage);
  const lockedCount = Math.max(
    0,
    totalBadges - unlockedCount - inProgress.length,
  );

  const streakProg = userProgress.find(
    (p) => p.criteriaType === "streak_days" || p.badgeSlug === "streak_master",
  );
  const streak = Math.max(1, streakProg?.currentProgress || 1);

  return {
    achievements,
    achieved,
    inProgress,
    stats: {
      totalBadges,
      unlockedCount,
      inProgressCount: inProgress.length,
      lockedCount,
      completionPercentage: totalCompletionPercent,
      totalCompletionPercent,
      streak,
      activityStreak: streak,
    },
  };
};

/**
 * Returns a user's earned badges, filtered by privacy settings if viewerId != userId.
 * Preserves earned awards even if the badge definition was later disabled or archived.
 */
export const getUserEarnedBadgeResult = async (userId, viewerId = null) => {
  const isOwner = String(userId) === String(viewerId);

  if (!isOwner) {
    const user = await User.findById(userId)
      .select("badgeVisibility blockedUsers")
      .lean();
    if (!user) return { badges: [], visibility: "hidden" };
    if (user.badgeVisibility === "private") return { badges: [], visibility: "hidden" };
    if (user.blockedUsers?.map(String).includes(String(viewerId))) return { badges: [], visibility: "hidden" };
    if (
      viewerId &&
      (await User.exists({ _id: viewerId, blockedUsers: userId }))
    ) {
      return { badges: [], visibility: "hidden" };
    }
    if (
      user.badgeVisibility === "contacts" &&
      !(await Contact.exists({ ownerId: userId, contactId: viewerId }))
    ) {
      return { badges: [], visibility: "hidden" };
    }
  }

  // Awards created before revocation tracking have no isRevoked field. Since
  // only an explicit true value marks an award revoked, include those legacy
  // earned records instead of silently filtering them out.
  const userBadges = await UserBadge.find({
    userId,
    $or: [{ isRevoked: false }, { isRevoked: { $exists: false } }],
  })
    .populate("badgeId")
    .sort({ isFeatured: -1, unlockedAt: -1 })
    .lean();

  const badges = userBadges
    .filter((ub) => ub.badgeId && !ub.badgeId.isDeleted)
    .map((ub) => ({
      _id: ub._id,
      badgeId: ub.badgeId._id,
      slug: ub.badgeSlug,
      name: ub.badgeId.name,
      description: ub.badgeId.description,
      icon: ub.badgeId.icon,
      imageUrl: ub.badgeId.imageUrl || "",
      category: ub.badgeId.category,
      rarity: ub.badgeId.rarity,
      color: ub.badgeId.color,
      rewards: ub.badgeId.rewards,
      badgeStatus: ub.badgeId.status || (ub.badgeId.isActive ? "active" : "disabled"),
      unlockedAt: ub.unlockedAt,
      awardSource: ub.awardSource || "automatic",
      isFeatured: ub.isFeatured,
      displayOrder: ub.displayOrder,
      badge: ub.badgeId,
    }));
  return { badges, visibility: "visible" };
};

// Backwards-compatible list API for existing achievement consumers.
export const getUserEarnedBadges = async (userId, viewerId = null) =>
  (await getUserEarnedBadgeResult(userId, viewerId)).badges;

/**
 * Updates a user's featured badge.
 */
export const setFeaturedBadge = async (userId, badgeId) => {
  if (!badgeId || badgeId === "none") {
    await Promise.all([
      UserBadge.updateMany({ userId }, { $set: { isFeatured: false } }),
      User.findByIdAndUpdate(userId, { featuredBadge: null }),
    ]);
    return null;
  }

  const isObjectId = mongoose.Types.ObjectId.isValid(badgeId);
  const userBadge = await UserBadge.findOne({
    userId,
    ...(isObjectId
      ? { $or: [{ badgeId }, { badgeSlug: badgeId }] }
      : { badgeSlug: badgeId }),
    isRevoked: false,
  }).populate("badgeId");

  if (!userBadge || !userBadge.badgeId || userBadge.badgeId.isDeleted) {
    throw new Error("You have not unlocked this badge yet.");
  }

  await UserBadge.updateMany({ userId }, { $set: { isFeatured: false } });
  userBadge.isFeatured = true;
  await userBadge.save();

  await User.findByIdAndUpdate(userId, { featuredBadge: userBadge.badgeId._id });

  return userBadge.badgeId;
};

/**
 * Admin manual award (kept for backward compatibility; delegates validation).
 */
export const adminAwardBadge = async (adminId, userId, badgeSlug, reason = "") => {
  const badge = await Badge.findOne({
    slug: badgeSlug,
    isActive: true,
    isDeleted: { $ne: true },
  });
  if (!badge) throw new Error("Badge not found or is not active");

  const existing = await UserBadge.findOne({ userId, badgeSlug: badge.slug }).lean();
  if (existing && !existing.isRevoked) {
    throw new Error("User already holds this active badge");
  }
  if (existing && existing.isRevoked) {
    throw new Error("Badge was previously revoked for this user. Use Restore Revoked Award instead.");
  }

  const awarded = await awardBadge(userId, badge, reason || "Manual administrative award", adminId);
  return awarded;
};

/**
 * Admin manual revoke with audit logging and preserved history.
 */
export const adminRevokeBadge = async (adminId, userId, badgeSlug, reason = "") => {
  const now = new Date();
  const userBadge = await UserBadge.findOneAndUpdate(
    { userId, badgeSlug, isRevoked: false },
    {
      $set: {
        isRevoked: true,
        revokedAt: now,
        revokedReason: reason || "Revoked by administrator",
        revokedBy: adminId,
        isFeatured: false,
      },
      $inc: { revocationCount: 1 },
      $push: {
        history: {
          action: "revoked",
          source: "manual",
          actorId: adminId,
          reason: reason || "Revoked by administrator",
          at: now,
        },
      },
    },
    { new: true },
  );
  if (!userBadge) throw new Error("Badge not held by user");

  const userDoc = await User.findById(userId).select("featuredBadge").lean();
  if (String(userDoc?.featuredBadge) === String(userBadge.badgeId)) {
    await User.findByIdAndUpdate(userId, { featuredBadge: null });
  }

  await BadgeAuditLog.create({
    badgeId: userBadge.badgeId,
    badgeSlug,
    userId,
    adminId,
    action: "manual_revoke",
    reason,
  });

  if (io) {
    io.to(userId.toString()).emit("badge:revoked", {
      badgeId: String(userBadge.badgeId),
      badgeSlug,
      reason: reason || "Badge revoked by administrator",
    });
  }

  return true;
};

export const createBadge = async (adminId, badgeData) => {
  const badge = await Badge.create({
    ...badgeData,
    createdBy: adminId,
    updatedBy: adminId,
  });
  await BadgeAuditLog.create({
    badgeId: badge._id,
    badgeSlug: badge.slug,
    badgeName: badge.name,
    adminId,
    userId: null,
    action: "create_badge",
    reason: "New badge definition created by admin",
    newState: {
      slug: badge.slug,
      name: badge.name,
      status: badge.status,
      category: badge.category,
      rarity: badge.rarity,
    },
  });
  return badge;
};
