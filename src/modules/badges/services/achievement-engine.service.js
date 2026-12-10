import mongoose from "mongoose";
import Badge, { BADGE_STATUSES, RARITY_POINTS } from "../models/badge.model.js";
import UserBadge from "../models/user-badge.model.js";
import AchievementProgress from "../models/achievement-progress.model.js";
import BadgeAuditLog from "../models/badge-audit-log.model.js";
import BadgeAutomationConfig from "../models/badge-automation-config.model.js";
import User from "../../users/models/users.model.js";
import Contact from "../../contacts/models/contact.model.js";
import ContactRequest from "../../contacts/models/contact-request.model.js";
import Message from "../../messaging/models/message.model.js";
import Group from "../../groups/models/group.model.js";
import GroupMessage from "../../groups/models/group-message.model.js";
import Story from "../../stories/models/story.model.js";
import Call from "../../calling/models/call.model.js";
import GroupCall from "../../calling/models/group-call.model.js";
import DeviceKey from "../../e2ee/models/device-key.model.js";
import { DEFAULT_BADGES } from "../data/default-badges.data.js";
import { enrichBadgePayload, normalizeCriteriaType } from "../data/achievement-rules.data.js";
import {
  io,
  emitProfileUpdatedToAuthorized,
  emitBadgeFeaturedToAuthorized,
} from "../../../infrastructure/socket/socket.js";
import { dispatchNotification } from "../../notifications/services/notification.service.js";
import { NOTIFICATION_TYPES } from "../../notifications/models/notification.model.js";
import { isBlocked } from "../../privacy/services/block.service.js";

const AUTOMATION_CACHE_TTL_MS = 2000;
let automationCache = null;
let automationCacheExpiresAt = 0;

let seedPromise = null;
let seedCompleted = false;

const RECONCILE_COOLDOWN_MS = 5 * 60 * 1000;
const recentReconcileAt = new Map();

/**
 * Matches all non-revoked UserBadge awards, including legacy records
 * created before the `isRevoked` field existed.
 */
export const NOT_REVOKED_FILTER = Object.freeze({
  isRevoked: { $ne: true },
});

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
 * Ensures all default badges exist in the database and safely updates
 * canonical definitions that have not been customized by an administrator.
 * Safe to run multiple times; never deletes user badges or creates duplicates.
 */
export const ensureDefaultBadgesSeeded = async () => {
  try {
    for (const badgeDef of DEFAULT_BADGES) {
      const normalizedType = normalizeCriteriaType(badgeDef.criteria?.type);
      const points =
        typeof badgeDef.points === "number"
          ? badgeDef.points
          : RARITY_POINTS[badgeDef.rarity] ?? 10;

      const existing = await Badge.findOneAndUpdate(
        { slug: badgeDef.slug },
        {
          $setOnInsert: {
            ...badgeDef,
            points,
            status: BADGE_STATUSES.ACTIVE,
            isActive: true,
            isDeleted: false,
            visibility: badgeDef.isSecret ? "secret" : "public",
            autoAwardEnabled: normalizedType !== "manual",
            allowManualAward: true,
          },
        },
        { upsert: true, new: true, setDefaultsOnInsert: true },
      ).lean();

      if (existing && !existing.updatedBy) {
        await Badge.updateOne(
          { _id: existing._id, updatedBy: null },
          {
            $set: {
              name: badgeDef.name,
              description: badgeDef.description,
              icon: badgeDef.icon,
              category: badgeDef.category,
              rarity: badgeDef.rarity,
              points,
              color: badgeDef.color,
              order: badgeDef.order,
              criteria: badgeDef.criteria,
              rewards: badgeDef.rewards,
              autoAwardEnabled: normalizedType !== "manual",
            },
          },
        );
      } else if (existing) {
        const backfill = {};
        if (!existing.criteria?.description && badgeDef.criteria?.description) {
          backfill["criteria.description"] = badgeDef.criteria.description;
        }
        if (typeof existing.points !== "number") {
          backfill.points = points;
        }
        if (Object.keys(backfill).length > 0) {
          await Badge.updateOne({ _id: existing._id }, { $set: backfill });
        }
      }
    }
    seedCompleted = true;
  } catch (error) {
    console.error("[AchievementEngine] Seed error:", error?.message || error);
  }
};

/**
 * Single-flight seed guard for endpoints and server bootstrap.
 */
export const ensureBadgesSeededOnce = async () => {
  if (seedCompleted) {
    const activeCount = await Badge.countDocuments({ isDeleted: { $ne: true } }).catch(() => 0);
    if (activeCount >= DEFAULT_BADGES.length) return;
  }
  if (!seedPromise) {
    seedPromise = ensureDefaultBadgesSeeded().finally(() => {
      seedPromise = null;
    });
  }
  return seedPromise;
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

export const sanitizePublicBadgePayload = (badge) => {
  const rarityKey = String(badge.rarity || "common").toLowerCase();
  const points =
    typeof badge.points === "number"
      ? badge.points
      : RARITY_POINTS[rarityKey] ?? 10;
  return {
    _id: badge._id,
    slug: badge.slug,
    name: badge.name,
    description: badge.description,
    icon: badge.icon,
    imageUrl: badge.imageUrl || "",
    category: badge.category,
    rarity: badge.rarity,
    points,
    achievementPoints: points,
    rewards: badge.rewards,
    color: badge.color,
  };
};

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
      if (existing.isRevoked) {
        return null;
      }
      if (Number(badge.rewards?.coins) > 0) {
        const economy = await import("../../gifts/services/coin-economy.service.js");
        await economy.issueReward({ userId, category: "achievement", type: "achievement_reward", amount: badge.rewards.coins, key: `achievement:${String(userId)}:${badge.slug}`, reason: `Achievement unlocked: ${badge.name}`, metadata: { badgeSlug: badge.slug } });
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
            isRevoked: false,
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

    if (Number(badge.rewards?.coins) > 0) {
      const economy = await import("../../gifts/services/coin-economy.service.js");
      await economy.issueReward({ userId, category: "achievement", type: "achievement_reward", amount: badge.rewards.coins, key: `achievement:${String(userId)}:${badge.slug}`, reason: `Achievement unlocked: ${badge.name}`, metadata: { badgeSlug: badge.slug } });
    }

    const publicBadge = sanitizePublicBadgePayload(badge);

    if (io) {
      const payload = {
        badge: publicBadge,
        userBadge: {
          _id: createdUserBadge._id,
          awardSource,
          unlockedAt: createdUserBadge.unlockedAt,
        },
        rewardCoins: badge.rewards?.coins || 0,
        points: publicBadge.points,
        achievementPoints: publicBadge.points,
        unlockedAt: createdUserBadge.unlockedAt,
      };
      io.to(userId.toString()).emit("badge:unlocked", payload);
      io.to(userId.toString()).emit("achievement:completed", payload);
    }

    if (!options.suppressNotification) {
      try {
        await dispatchNotification({
          recipientId: userId,
          senderId: adminId || null,
          category: "achievement",
          type: NOTIFICATION_TYPES.ACHIEVEMENT_UNLOCKED,
          title: "Achievement Unlocked!",
          body: `You unlocked the ${String(badge.rarity || "common").toUpperCase()} badge "${badge.name}" (+${publicBadge.points} pts)!`,
          data: {
            badgeId: String(badge._id),
            badgeSlug: badge.slug,
            rarity: badge.rarity,
            points: publicBadge.points,
            rewardCoins: badge.rewards?.coins || 0,
          },
        });
      } catch {
        // Non-fatal
      }
    }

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
      return null;
    }
    console.error("[AchievementEngine] awardBadge error:", error?.message || error);
    return null;
  }
};

const claimAndAwardIfComplete = async (userId, badge, progress, normalizedType, options = {}) => {
  if (!progress) return;
  if (progress.currentProgress >= progress.targetProgress && !progress.isCompleted) {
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
      await awardBadge(
        userId,
        badge,
        `Completed ${normalizedType} milestone`,
        null,
        options,
      );
    }
  } else if (!progress.isCompleted && io && !options.suppressProgressSocket) {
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
};

/**
 * Central event-driven progress tracker.
 * Supports incremental, snapshot (`absoluteValue`), exact (`setExact`),
 * and distinct-key deduplicated (`distinctKey`) modes.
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
    const hasSetExact = metadata?.setExact === true && typeof count === "number" && Number.isFinite(count);
    const distinctKey =
      typeof metadata?.distinctKey === "string" && metadata.distinctKey.trim()
        ? metadata.distinctKey.trim()
        : null;

    for (const badge of eligibleBadges) {
      const targetThreshold = Math.max(1, Number(badge.criteria?.threshold) || 1);
      let progress;

      if (distinctKey) {
        const existing = await AchievementProgress.findOne({
          userId,
          badgeSlug: badge.slug,
        }).lean();
        const seenKeys = Array.isArray(existing?.metadata?.keys) ? existing.metadata.keys : [];
        if (seenKeys.includes(distinctKey)) {
          continue;
        }
        const nextKeys = [...seenKeys.slice(-499), distinctKey];
        const nextCount = Math.max(existing?.currentProgress || 0, seenKeys.length + 1);
        progress = await AchievementProgress.findOneAndUpdate(
          { userId, badgeSlug: badge.slug },
          {
            $setOnInsert: { criteriaType: normalizedType },
            $set: {
              targetProgress: targetThreshold,
              lastTrackedAt: new Date(),
              currentProgress: nextCount,
              "metadata.keys": nextKeys,
            },
          },
          { upsert: true, new: true, setDefaultsOnInsert: true },
        );
      } else if (hasSnapshotValue) {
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
      } else if (hasSetExact) {
        progress = await AchievementProgress.findOneAndUpdate(
          { userId, badgeSlug: badge.slug },
          {
            $setOnInsert: {
              criteriaType: normalizedType,
            },
            $set: {
              currentProgress: Math.max(0, count),
              targetProgress: targetThreshold,
              lastTrackedAt: new Date(),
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

      await claimAndAwardIfComplete(userId, badge, progress, normalizedType, {
        suppressNotification: Boolean(metadata?.suppressNotification),
        suppressProgressSocket: Boolean(metadata?.suppressProgressSocket),
      });
    }
  } catch (error) {
    console.error(
      `[AchievementEngine] trackActivity failed for ${activityType}:`,
      error?.message || error,
    );
  }
};

const getUtcDayKey = (date) => date.toISOString().slice(0, 10);

const getYesterdayUtcDayKey = (date) => {
  const prev = new Date(date.getTime() - 86400000);
  return getUtcDayKey(prev);
};

const getIsoWeekKey = (date) => {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil((((d - yearStart) / 86400000) + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(weekNo).padStart(2, "0")}`;
};

/**
 * Date-deduplicated daily engagement tracker for active days, consecutive
 * streaks, weekly active weeks, and late-night chat sessions.
 */
export const recordDailyEngagement = async (userId, at = new Date()) => {
  if (!userId) return;
  try {
    const config = await getBadgeAutomationConfig();
    if (!config?.globalEnabled) return;

    const now = at instanceof Date ? at : new Date(at);
    const dayKey = getUtcDayKey(now);
    const yesterdayKey = getYesterdayUtcDayKey(now);
    const weekKey = getIsoWeekKey(now);
    const hour = now.getUTCHours();
    const isNightHour = hour >= 22 || hour < 5;

    const disabled = new Set(config.disabledCriteriaTypes || []);

    const engagementBadges = await Badge.find({
      "criteria.type": {
        $in: ["active_days", "streak_days", "weekly_active_weeks", "night_owl_nights"],
      },
      isActive: true,
      isDeleted: { $ne: true },
      autoAwardEnabled: { $ne: false },
      $or: [{ status: BADGE_STATUSES.ACTIVE }, { status: { $exists: false } }],
    }).lean();

    for (const badge of engagementBadges) {
      const cType = normalizeCriteriaType(badge.criteria?.type);
      if (disabled.has(cType)) continue;
      const targetThreshold = Math.max(1, Number(badge.criteria?.threshold) || 1);

      if (cType === "night_owl_nights" && !isNightHour) continue;

      const existing = await AchievementProgress.findOne({
        userId,
        badgeSlug: badge.slug,
      }).lean();

      if (cType === "active_days") {
        if (existing?.metadata?.lastDay === dayKey) continue;
        const nextProgress = (existing?.currentProgress || 0) + 1;
        const progress = await AchievementProgress.findOneAndUpdate(
          { userId, badgeSlug: badge.slug },
          {
            $setOnInsert: { criteriaType: cType },
            $set: {
              currentProgress: nextProgress,
              targetProgress: targetThreshold,
              lastTrackedAt: now,
              "metadata.lastDay": dayKey,
            },
          },
          { upsert: true, new: true, setDefaultsOnInsert: true },
        );
        await claimAndAwardIfComplete(userId, badge, progress, cType);
      } else if (cType === "streak_days") {
        const lastDay = existing?.metadata?.lastDay;
        if (lastDay === dayKey) continue;
        const nextStreak =
          lastDay === yesterdayKey ? (existing?.currentProgress || 0) + 1 : 1;
        const progress = await AchievementProgress.findOneAndUpdate(
          { userId, badgeSlug: badge.slug },
          {
            $setOnInsert: { criteriaType: cType },
            $set: {
              currentProgress: nextStreak,
              targetProgress: targetThreshold,
              lastTrackedAt: now,
              "metadata.lastDay": dayKey,
            },
          },
          { upsert: true, new: true, setDefaultsOnInsert: true },
        );
        await claimAndAwardIfComplete(userId, badge, progress, cType);
      } else if (cType === "weekly_active_weeks") {
        if (existing?.metadata?.lastWeek === weekKey) continue;
        const nextWeeks = (existing?.currentProgress || 0) + 1;
        const progress = await AchievementProgress.findOneAndUpdate(
          { userId, badgeSlug: badge.slug },
          {
            $setOnInsert: { criteriaType: cType },
            $set: {
              currentProgress: nextWeeks,
              targetProgress: targetThreshold,
              lastTrackedAt: now,
              "metadata.lastWeek": weekKey,
            },
          },
          { upsert: true, new: true, setDefaultsOnInsert: true },
        );
        await claimAndAwardIfComplete(userId, badge, progress, cType);
      } else if (cType === "night_owl_nights") {
        if (existing?.metadata?.lastNightDay === dayKey) continue;
        const nextNights = (existing?.currentProgress || 0) + 1;
        const progress = await AchievementProgress.findOneAndUpdate(
          { userId, badgeSlug: badge.slug },
          {
            $setOnInsert: { criteriaType: cType },
            $set: {
              currentProgress: nextNights,
              targetProgress: targetThreshold,
              lastTrackedAt: now,
              "metadata.lastNightDay": dayKey,
            },
          },
          { upsert: true, new: true, setDefaultsOnInsert: true },
        );
        await claimAndAwardIfComplete(userId, badge, progress, cType);
      }
    }
  } catch (error) {
    console.error("[AchievementEngine] recordDailyEngagement error:", error?.message || error);
  }
};

/**
 * Evaluates user profile completeness, 2FA, E2EE backup, and account tenure.
 */
export const evaluateProfileCompletion = async (userId) => {
  if (!userId) return;
  try {
    const user = await User.findById(userId)
      .select(
        "avatar username bio phone gender dob location website customStatus twoFactorEnabled email createdAt e2eeBackupVersion privacyUpdatedAt",
      )
      .lean();
    if (!user) return;

    const sections = [
      Boolean(user.avatar?.url),
      Boolean(user.username?.trim()),
      Boolean(user.bio?.trim()),
      Boolean(user.phone?.trim()),
      Boolean(user.gender?.trim()),
      Boolean(user.dob),
      Boolean(user.location?.trim()),
      Boolean(user.website?.trim()),
      Boolean(user.customStatus?.trim()),
    ].filter(Boolean).length;

    const basicComplete =
      Boolean(user.avatar?.url) &&
      Boolean(user.username?.trim()) &&
      Boolean(user.bio?.trim());

    const tasks = [];
    if (basicComplete) {
      tasks.push(trackActivity(userId, "profile_completed", 1, { absoluteValue: 1 }));
    }
    if (sections > 0) {
      tasks.push(
        trackActivity(userId, "profile_sections_completed", 1, { absoluteValue: sections }),
      );
    }
    if (user.twoFactorEnabled) {
      tasks.push(trackActivity(userId, "two_factor_enabled", 1, { absoluteValue: 1 }));
    }
    if (user.twoFactorEnabled && user.email && user.avatar?.url) {
      tasks.push(trackActivity(userId, "identity_verified", 1, { absoluteValue: 1 }));
    }
    if (user.e2eeBackupVersion && user.e2eeBackupVersion > 0) {
      tasks.push(trackActivity(userId, "e2ee_backup_configured", 1, { absoluteValue: 1 }));
    }
    if (user.privacyUpdatedAt) {
      tasks.push(trackActivity(userId, "privacy_configured", 1, { absoluteValue: 1 }));
    }
    if (user.createdAt) {
      const ageDays = Math.floor(
        (Date.now() - new Date(user.createdAt).getTime()) / 86400000,
      );
      if (ageDays > 0) {
        tasks.push(trackActivity(userId, "account_age_days", 1, { absoluteValue: ageDays }));
      }
    }

    await Promise.allSettled(tasks);
  } catch (error) {
    console.error("[AchievementEngine] evaluateProfileCompletion error:", error?.message || error);
  }
};

/**
 * Reconciles missed achievement events against authoritative MongoDB collections.
 * Only upgrades progress using `$max` so existing higher progress is preserved
 * and zero-activity users never receive false badge awards.
 */
export const reconcileUserAchievements = async (userId, { force = false } = {}) => {
  if (!userId) return;
  const uid = String(userId);
  const now = Date.now();
  const last = recentReconcileAt.get(uid) || 0;
  if (!force && now - last < RECONCILE_COOLDOWN_MS) return;
  recentReconcileAt.set(uid, now);

  try {
    await ensureBadgesSeededOnce();
    const userObjId = new mongoose.Types.ObjectId(uid);

    const [
      directMsgsCount,
      groupMsgsCount,
      repliesDirectCount,
      repliesGroupCount,
      contactsCount,
      requestsReceivedCount,
      groupsCreatedCount,
      groupsJoinedCount,
      storiesCount,
      completedVoiceCalls,
      completedVideoCalls,
      completedGroupCalls,
      trustedDevicesCount,
      distinctPeers,
      distinctGroups,
      storyViewsAgg,
    ] = await Promise.all([
      Message.countDocuments({ senderId: userObjId }).catch(() => 0),
      GroupMessage.countDocuments({ senderId: userObjId }).catch(() => 0),
      Message.countDocuments({ senderId: userObjId, replyTo: { $ne: null } }).catch(() => 0),
      GroupMessage.countDocuments({ senderId: userObjId, replyTo: { $ne: null } }).catch(() => 0),
      Contact.countDocuments({ ownerId: userObjId }).catch(() => 0),
      ContactRequest.countDocuments({ recipientId: userObjId }).catch(() => 0),
      Group.countDocuments({ owner: userObjId, status: { $ne: "deleted" } }).catch(() => 0),
      Group.countDocuments({ "members.userId": userObjId, status: { $ne: "deleted" } }).catch(() => 0),
      Story.countDocuments({ userId: userObjId }).catch(() => 0),
      Call.countDocuments({
        $or: [{ callerId: userObjId }, { receiverId: userObjId }],
        status: "completed",
        type: "audio",
        answeredAt: { $ne: null },
      }).catch(() => 0),
      Call.countDocuments({
        $or: [{ callerId: userObjId }, { receiverId: userObjId }],
        status: "completed",
        type: "video",
        answeredAt: { $ne: null },
      }).catch(() => 0),
      GroupCall.countDocuments({
        participants: userObjId,
        status: "completed",
        answeredAt: { $ne: null },
      }).catch(() => 0),
      DeviceKey.countDocuments({
        userId: userObjId,
        isRevoked: { $ne: true },
        trusted: true,
      }).catch(() => 0),
      Message.distinct("receiverId", { senderId: userObjId }).catch(() => []),
      GroupMessage.distinct("groupId", { senderId: userObjId }).catch(() => []),
      Story.aggregate([
        { $match: { userId: userObjId } },
        { $group: { _id: null, totalViews: { $sum: "$viewCount" } } },
      ]).catch(() => []),
    ]);

    const totalMessages = directMsgsCount + groupMsgsCount;
    const totalReplies = repliesDirectCount + repliesGroupCount;
    const totalCalls = completedVoiceCalls + completedVideoCalls + completedGroupCalls;
    const totalStoryViews = storyViewsAgg?.[0]?.totalViews || 0;

    const snapshotUpdates = [
      ["messages_sent", totalMessages],
      ["group_messages_sent", groupMsgsCount],
      ["replies_sent", totalReplies],
      ["contacts_count", contactsCount],
      ["connection_requests_received", requestsReceivedCount],
      ["groups_created", groupsCreatedCount],
      ["groups_joined", groupsJoinedCount],
      ["groups_participated", distinctGroups.length],
      ["conversations_started", distinctPeers.length],
      ["unique_users_interacted", distinctPeers.length],
      ["stories_published", storiesCount],
      ["story_views_received", totalStoryViews],
      ["calls_completed", totalCalls],
      ["voice_calls_completed", completedVoiceCalls],
      ["video_calls_completed", completedVideoCalls],
      ["group_calls_completed", completedGroupCalls],
      ["trusted_devices_count", trustedDevicesCount],
    ];

    for (const [criteriaType, val] of snapshotUpdates) {
      if (val > 0) {
        await trackActivity(userId, criteriaType, 1, {
          absoluteValue: val,
          suppressProgressSocket: true,
        });
      }
    }

    await evaluateProfileCompletion(userId);
  } catch (error) {
    console.error("[AchievementEngine] reconcileUserAchievements error:", error?.message || error);
  }
};

/**
 * Gets a user's full achievement dashboard with progress calculation.
 */
export const getUserAchievements = async (userId) => {
  await ensureBadgesSeededOnce();

  const [allBadges, userBadges, userProgress, userDoc] = await Promise.all([
    Badge.find({
      isActive: true,
      isDeleted: { $ne: true },
      $or: [{ status: BADGE_STATUSES.ACTIVE }, { status: { $exists: false } }],
    })
      .sort({ order: 1, createdAt: 1 })
      .lean(),
    UserBadge.find({ userId, ...NOT_REVOKED_FILTER }).lean(),
    AchievementProgress.find({ userId }).lean(),
    User.findById(userId)
      .select("featuredBadge badgeVisibility")
      .populate("featuredBadge")
      .lean(),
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
    return enrichBadgePayload(
      {
        _id: badge._id,
        slug: badge.slug,
        name: badge.name,
        description: badge.description,
        icon: badge.icon,
        imageUrl: badge.imageUrl || "",
        category: badge.category,
        rarity: badge.rarity,
        points: badge.points,
        rewards: badge.rewards,
        color: badge.color,
        isSecret: badge.isSecret,
        criteria: badge.criteria,
        order: badge.order,
        createdAt: badge.createdAt,
      },
      {
        isUnlocked: Boolean(earned),
        unlockedAt: earned?.unlockedAt || null,
        isFeatured: earned?.isFeatured || false,
        currentProgress: current,
        targetProgress: target,
      },
    );
  });

  const totalBadges = visibleBadges.length;
  const unlockedCount = achievements.filter((a) => a.isUnlocked).length;
  const totalCompletionPercent =
    totalBadges > 0 ? Math.round((unlockedCount / totalBadges) * 100) : 0;

  const achieved = achievements.filter((a) => a.isUnlocked);
  const inProgress = achievements
    .filter((a) => !a.isUnlocked && a.currentProgress > 0)
    .sort((a, b) => b.percentage - a.percentage);
  const lockedCount = Math.max(0, totalBadges - unlockedCount - inProgress.length);

  const totalPoints = achieved.reduce(
    (sum, item) => sum + (Number(item.points) || 0),
    0,
  );
  const totalAvailablePoints = achievements.reduce(
    (sum, item) => sum + (Number(item.points) || 0),
    0,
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
      totalPoints,
      achievementPoints: totalPoints,
      totalAvailablePoints,
      featuredBadge: userDoc?.featuredBadge || null,
      badgeVisibility: userDoc?.badgeVisibility || "public",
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
    if (viewerId && (await isBlocked(userId, viewerId))) {
      return { badges: [], visibility: "hidden" };
    }
    if (
      user.badgeVisibility === "contacts" &&
      !(await Contact.exists({ ownerId: userId, contactId: viewerId }))
    ) {
      return { badges: [], visibility: "hidden" };
    }
  }

  const userBadges = await UserBadge.find({
    userId,
    ...NOT_REVOKED_FILTER,
  })
    .populate("badgeId")
    .sort({ isFeatured: -1, unlockedAt: -1 })
    .lean();

  const badges = userBadges
    .filter((ub) => ub.badgeId && !ub.badgeId.isDeleted)
    .map((ub) => {
      const enrichedBadge = enrichBadgePayload(ub.badgeId, {
        isUnlocked: true,
        unlockedAt: ub.unlockedAt,
        isFeatured: ub.isFeatured,
        currentProgress: ub.badgeId.criteria?.threshold || 1,
        targetProgress: ub.badgeId.criteria?.threshold || 1,
      });
      return {
        _id: ub._id,
        badgeId: ub.badgeId._id,
        slug: ub.badgeSlug,
        name: enrichedBadge.name,
        description: enrichedBadge.description,
        icon: enrichedBadge.icon,
        imageUrl: enrichedBadge.imageUrl || "",
        category: enrichedBadge.category,
        rarity: enrichedBadge.rarity,
        points: enrichedBadge.points,
        achievementPoints: enrichedBadge.achievementPoints,
        color: enrichedBadge.color,
        criteria: enrichedBadge.criteria,
        requirementDescription: enrichedBadge.requirementDescription,
        requirementType: enrichedBadge.requirementType,
        requirementLabel: enrichedBadge.requirementLabel,
        requirementTarget: enrichedBadge.requirementTarget,
        unlockCondition: enrichedBadge.unlockCondition,
        reward: enrichedBadge.reward,
        profileTitle: enrichedBadge.profileTitle,
        rewards: enrichedBadge.rewards,
        badgeStatus: ub.badgeId.status || (ub.badgeId.isActive ? "active" : "disabled"),
        unlockedAt: ub.unlockedAt,
        awardSource: ub.awardSource || "automatic",
        isFeatured: ub.isFeatured,
        displayOrder: ub.displayOrder,
        badge: enrichedBadge,
      };
    });
  return { badges, visibility: "visible" };
};

export const getBadgeDetailForViewer = async (badgeDoc, viewerId = null) => {
  if (!badgeDoc) return null;
  if (!viewerId) {
    return enrichBadgePayload(badgeDoc);
  }
  const [earned, prog] = await Promise.all([
    UserBadge.findOne({
      userId: viewerId,
      badgeSlug: badgeDoc.slug,
      ...NOT_REVOKED_FILTER,
    }).lean(),
    AchievementProgress.findOne({
      userId: viewerId,
      badgeSlug: badgeDoc.slug,
    }).lean(),
  ]);
  const target = badgeDoc.criteria?.threshold || 1;
  return enrichBadgePayload(badgeDoc, {
    isUnlocked: Boolean(earned),
    unlockedAt: earned?.unlockedAt || null,
    isFeatured: earned?.isFeatured || false,
    currentProgress: earned ? target : Math.min(target, prog?.currentProgress || 0),
    targetProgress: target,
  });
};

// Backwards-compatible list API for existing achievement consumers.
export const getUserEarnedBadges = async (userId, viewerId = null) =>
  (await getUserEarnedBadgeResult(userId, viewerId)).badges;

/**
 * Updates a user's featured badge and notifies active clients via Socket.IO.
 */
export const setFeaturedBadge = async (userId, badgeId) => {
  if (!badgeId || badgeId === "none") {
    await Promise.all([
      UserBadge.updateMany({ userId }, { $set: { isFeatured: false } }),
      User.findByIdAndUpdate(userId, { featuredBadge: null }),
    ]);
    if (io) {
      io.to(String(userId)).emit("badge:featured:updated", {
        userId: String(userId),
        featuredBadge: null,
      });
    }
    void emitProfileUpdatedToAuthorized(userId).catch(() => {});
    void emitBadgeFeaturedToAuthorized(userId).catch(() => {});
    return null;
  }

  const isObjectId = mongoose.Types.ObjectId.isValid(badgeId);
  const userBadge = await UserBadge.findOne({
    userId,
    $and: [
      isObjectId
        ? { $or: [{ badgeId }, { badgeSlug: badgeId }] }
        : { badgeSlug: badgeId },
      NOT_REVOKED_FILTER,
    ],
  }).populate("badgeId");

  if (!userBadge || !userBadge.badgeId || userBadge.badgeId.isDeleted) {
    throw new Error("You have not unlocked this badge yet.");
  }

  await UserBadge.updateMany({ userId }, { $set: { isFeatured: false } });
  userBadge.isFeatured = true;
  await userBadge.save();

  await User.findByIdAndUpdate(userId, { featuredBadge: userBadge.badgeId._id });

  const enrichedFeatured = enrichBadgePayload(userBadge.badgeId.toObject());
  if (io) {
    io.to(String(userId)).emit("badge:featured:updated", {
      userId: String(userId),
      featuredBadge: sanitizePublicBadgePayload(enrichedFeatured),
    });
  }
  void emitProfileUpdatedToAuthorized(userId).catch(() => {});
  void emitBadgeFeaturedToAuthorized(userId).catch(() => {});

  return enrichedFeatured;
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
    { userId, badgeSlug, ...NOT_REVOKED_FILTER },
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
