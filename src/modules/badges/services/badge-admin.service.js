import fs from "fs";
import path from "path";
import mongoose from "mongoose";
import { StatusCodes } from "http-status-codes";
import ApiError from "../../../shared/errors/api-error.js";
import Badge, { BADGE_STATUSES } from "../models/badge.model.js";
import UserBadge from "../models/user-badge.model.js";
import AchievementProgress from "../models/achievement-progress.model.js";
import BadgeAuditLog from "../models/badge-audit-log.model.js";
import BadgeAutomationConfig from "../models/badge-automation-config.model.js";
import User from "../../users/models/users.model.js";
import { isValidObjectId } from "../../../shared/utils/object-id.util.js";
import { getIp, normalizeIp } from "../../../shared/utils/device-info.js";
import { recordAuditLog } from "../../admin/audit/services/admin-audit.service.js";
import { getNormalizedUserAdminRoles } from "../../admin/rbac/permission.service.js";
import { emitAdminEvent } from "../../admin/socket/admin.socket.js";
import { io } from "../../../infrastructure/socket/socket.js";
import { uploadFileToCloudinary } from "../../../config/cloudinary.config.js";
import {
  ACHIEVEMENT_RULE_DEFINITIONS,
  AUTOMATABLE_CRITERIA_TYPES,
  getRuleDefinition,
  normalizeCriteriaType,
} from "../data/achievement-rules.data.js";
import {
  awardBadge,
  getBadgeAutomationConfig,
  invalidateBadgeAutomationCache,
  runWithOptionalTransaction,
  sanitizePublicBadgePayload,
} from "./achievement-engine.service.js";

const escapeRegex = (val) => String(val).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const SAFE_USER_POPULATE = "fullName username email avatar status";

const RARITY_ORDER = {
  common: 1,
  uncommon: 2,
  rare: 3,
  epic: 4,
  legendary: 5,
  mythic: 6,
};

function snapshotBadgeState(badge) {
  if (!badge) return null;
  return {
    name: badge.name,
    slug: badge.slug,
    description: badge.description,
    icon: badge.icon,
    imageUrl: badge.imageUrl || "",
    category: badge.category,
    rarity: badge.rarity,
    status: badge.status || (badge.isActive === false ? "disabled" : "active"),
    visibility: badge.visibility || (badge.isSecret ? "secret" : "public"),
    isSecret: Boolean(badge.isSecret),
    autoAwardEnabled: badge.autoAwardEnabled !== false,
    allowManualAward: badge.allowManualAward !== false,
    isTemporary: Boolean(badge.isTemporary),
    durationDays: badge.durationDays ?? null,
    criteria: badge.criteria ? { ...badge.criteria } : null,
    rewards: badge.rewards ? { ...badge.rewards } : null,
    order: badge.order ?? 0,
    isDeleted: Boolean(badge.isDeleted),
  };
}

function resolveEffectiveStatus(badge) {
  if (badge?.status) return badge.status;
  return badge?.isActive === false ? BADGE_STATUSES.DISABLED : BADGE_STATUSES.ACTIVE;
}

async function resolveBadgeOrThrow(badgeIdOrSlug, { includeDeleted = false } = {}) {
  const key = String(badgeIdOrSlug || "").trim();
  if (!key) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Badge identifier is required.");
  }
  const query = isValidObjectId(key)
    ? { $or: [{ _id: new mongoose.Types.ObjectId(key) }, { slug: key.toLowerCase() }] }
    : { slug: key.toLowerCase() };

  if (!includeDeleted) {
    query.isDeleted = { $ne: true };
  }

  const badge = await Badge.findOne(query);
  if (!badge) {
    throw new ApiError(StatusCodes.NOT_FOUND, "Badge not found.");
  }
  return badge;
}

async function recordDualBadgeAudit({
  req,
  action,
  adminActionName,
  badge = null,
  targetUserId = null,
  targetId = null,
  reason = "",
  previousState = null,
  newState = null,
  metadata = {},
}) {
  const adminUser = req?.user;
  const adminId = adminUser?._id || adminUser?.id;
  const roles = getNormalizedUserAdminRoles(adminUser);
  const adminRole = roles[0] || adminUser?.role || "admin";
  const requestId = req?.headers?.["x-request-id"] || null;
  const ip = req ? normalizeIp(getIp(req)) : null;

  await BadgeAuditLog.create({
    badgeId: badge?._id || null,
    badgeSlug: badge?.slug || metadata?.badgeSlug || null,
    badgeName: badge?.name || metadata?.badgeName || null,
    userId: targetUserId || null,
    adminId,
    adminRole,
    action,
    reason: reason || "",
    previousState,
    newState,
    requestId,
    ip,
    metadata,
  });

  await recordAuditLog({
    req,
    actor: adminUser,
    action: adminActionName || `badge.${action}`,
    targetType: "badge",
    targetId: String(targetId || badge?._id || badge?.slug || "global"),
    reason: reason || null,
    previousState,
    newState,
    metadata: {
      badgeId: badge?._id ? String(badge._id) : null,
      badgeSlug: badge?.slug || metadata?.badgeSlug || null,
      badgeName: badge?.name || metadata?.badgeName || null,
      targetUserId: targetUserId ? String(targetUserId) : null,
      ...metadata,
    },
  }).catch(() => {});
}

function emitBadgeRealtime({ adminEvent, adminPayload = {}, userId = null, userEvent = null, userPayload = {} }) {
  if (adminEvent) {
    emitAdminEvent("admin:badges", adminEvent, adminPayload);
  }
  if (io && userId && userEvent) {
    io.to(String(userId)).emit(userEvent, userPayload);
  }
}

export const getAdminOverview = async () => {
  const [badgeStats, awardStats, topBadgeAgg, categoryAgg, rarityAgg, automationConfig] =
    await Promise.all([
      Badge.aggregate([
        { $match: { isDeleted: { $ne: true } } },
        {
          $project: {
            effectiveStatus: {
              $ifNull: [
                "$status",
                { $cond: [{ $eq: ["$isActive", false] }, "disabled", "active"] },
              ],
            },
          },
        },
        {
          $group: {
            _id: "$effectiveStatus",
            count: { $sum: 1 },
          },
        },
      ]),
      UserBadge.aggregate([
        {
          $group: {
            _id: null,
            totalRecords: { $sum: 1 },
            activeAwards: { $sum: { $cond: [{ $ne: ["$isRevoked", true] }, 1, 0] } },
            revokedAwards: { $sum: { $cond: [{ $eq: ["$isRevoked", true] }, 1, 0] } },
            manualAwards: {
              $sum: {
                $cond: [
                  {
                    $and: [
                      { $ne: ["$isRevoked", true] },
                      { $eq: ["$awardSource", "manual"] },
                    ],
                  },
                  1,
                  0,
                ],
              },
            },
            automaticAwards: {
              $sum: {
                $cond: [
                  {
                    $and: [
                      { $ne: ["$isRevoked", true] },
                      { $ne: ["$awardSource", "manual"] },
                    ],
                  },
                  1,
                  0,
                ],
              },
            },
            uniqueRecipientIds: {
              $addToSet: {
                $cond: [{ $ne: ["$isRevoked", true] }, "$userId", "$$REMOVE"],
              },
            },
          },
        },
        {
          $project: {
            _id: 0,
            totalRecords: 1,
            activeAwards: 1,
            revokedAwards: 1,
            manualAwards: 1,
            automaticAwards: 1,
            uniqueRecipients: { $size: "$uniqueRecipientIds" },
          },
        },
      ]),
      UserBadge.aggregate([
        { $match: { isRevoked: { $ne: true } } },
        { $group: { _id: "$badgeId", activeAwardCount: { $sum: 1 } } },
        { $sort: { activeAwardCount: -1 } },
        { $limit: 1 },
        {
          $lookup: {
            from: "badges",
            localField: "_id",
            foreignField: "_id",
            as: "badge",
          },
        },
        { $unwind: "$badge" },
        { $match: { "badge.isDeleted": { $ne: true } } },
        {
          $project: {
            _id: "$badge._id",
            slug: "$badge.slug",
            name: "$badge.name",
            icon: "$badge.icon",
            imageUrl: "$badge.imageUrl",
            rarity: "$badge.rarity",
            category: "$badge.category",
            activeAwardCount: 1,
          },
        },
      ]),
      Badge.aggregate([
        { $match: { isDeleted: { $ne: true } } },
        { $group: { _id: "$category", count: { $sum: 1 } } },
        { $sort: { count: -1 } },
      ]),
      Badge.aggregate([
        { $match: { isDeleted: { $ne: true } } },
        { $group: { _id: "$rarity", count: { $sum: 1 } } },
      ]),
      getBadgeAutomationConfig({ fresh: true }),
    ]);

  const statusMap = Object.fromEntries(badgeStats.map((s) => [s._id, s.count]));
  const activeBadges = statusMap.active || 0;
  const disabledBadges = statusMap.disabled || 0;
  const draftBadges = statusMap.draft || 0;
  const archivedBadges = statusMap.archived || 0;
  const totalBadges = activeBadges + disabledBadges + draftBadges + archivedBadges;

  const awards = awardStats[0] || {
    totalRecords: 0,
    activeAwards: 0,
    revokedAwards: 0,
    manualAwards: 0,
    automaticAwards: 0,
    uniqueRecipients: 0,
  };

  return {
    stats: {
      totalBadges,
      activeBadges,
      disabledBadges,
      draftBadges,
      archivedBadges,
      totalAwarded: awards.activeAwards,
      totalAwardRecords: awards.totalRecords,
      uniqueRecipients: awards.uniqueRecipients,
      revokedAwards: awards.revokedAwards,
      manualAwards: awards.manualAwards,
      automaticAwards: awards.automaticAwards,
      mostPopularBadge: topBadgeAgg[0] || null,
    },
    automation: {
      globalEnabled: Boolean(automationConfig?.globalEnabled ?? true),
      disabledCriteriaTypes: automationConfig?.disabledCriteriaTypes || [],
      supportedRulesCount: AUTOMATABLE_CRITERIA_TYPES.length,
    },
    breakdowns: {
      categories: categoryAgg.map((c) => ({ category: c._id, count: c.count })),
      rarities: rarityAgg.map((r) => ({ rarity: r._id, count: r.count })),
    },
  };
};

export const listAdminBadges = async (query = {}) => {
  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(query.limit) || 12));
  const search = String(query.search || "").trim();
  const category = String(query.category || "").trim();
  const rarity = String(query.rarity || "").trim();
  const status = String(query.status || "").trim();
  const visibility = String(query.visibility || "").trim();
  const awardFilter = String(query.awardFilter || "").trim();
  const automation = String(query.automation || "").trim();
  const sortBy = String(query.sortBy || "order").trim();
  const sortOrder = query.sortOrder === "desc" ? -1 : 1;

  const preMatch = { isDeleted: { $ne: true } };
  if (search) {
    const rx = new RegExp(escapeRegex(search), "i");
    preMatch.$or = [{ name: rx }, { slug: rx }, { description: rx }];
  }
  if (category && category !== "all") preMatch.category = category;
  if (rarity && rarity !== "all") preMatch.rarity = rarity;
  if (visibility && visibility !== "all") {
    if (visibility === "secret") {
      preMatch.$or = [
        ...(preMatch.$or || []),
      ];
      preMatch.$and = [
        ...(preMatch.$and || []),
        { $or: [{ visibility: "secret" }, { isSecret: true }] },
      ];
    } else if (visibility === "public") {
      preMatch.$and = [
        ...(preMatch.$and || []),
        {
          $or: [
            { visibility: "public" },
            { visibility: { $exists: false }, isSecret: { $ne: true } },
          ],
        },
      ];
    } else {
      preMatch.visibility = visibility;
    }
  }

  const pipeline = [
    { $match: preMatch },
    {
      $addFields: {
        effectiveStatus: {
          $ifNull: [
            "$status",
            { $cond: [{ $eq: ["$isActive", false] }, "disabled", "active"] },
          ],
        },
        rarityRank: {
          $switch: {
            branches: [
              { case: { $eq: ["$rarity", "common"] }, then: 1 },
              { case: { $eq: ["$rarity", "uncommon"] }, then: 2 },
              { case: { $eq: ["$rarity", "rare"] }, then: 3 },
              { case: { $eq: ["$rarity", "epic"] }, then: 4 },
              { case: { $eq: ["$rarity", "legendary"] }, then: 5 },
              { case: { $eq: ["$rarity", "mythic"] }, then: 6 },
            ],
            default: 0,
          },
        },
      },
    },
  ];

  if (status && status !== "all") {
    pipeline.push({ $match: { effectiveStatus: status } });
  }

  if (automation === "auto") {
    pipeline.push({
      $match: {
        "criteria.type": { $nin: ["manual", "admin_grant"] },
        autoAwardEnabled: { $ne: false },
      },
    });
  } else if (automation === "manual") {
    pipeline.push({
      $match: {
        $or: [
          { "criteria.type": { $in: ["manual", "admin_grant"] } },
          { autoAwardEnabled: false },
        ],
      },
    });
  }

  pipeline.push(
    {
      $lookup: {
        from: "userbadges",
        let: { bid: "$_id" },
        pipeline: [
          { $match: { $expr: { $eq: ["$badgeId", "$$bid"] } } },
          {
            $group: {
              _id: null,
              activeAwardCount: {
                $sum: { $cond: [{ $ne: ["$isRevoked", true] }, 1, 0] },
              },
              revokedAwardCount: {
                $sum: { $cond: [{ $eq: ["$isRevoked", true] }, 1, 0] },
              },
              totalAwardCount: { $sum: 1 },
            },
          },
        ],
        as: "awardStats",
      },
    },
    {
      $addFields: {
        activeAwardCount: {
          $ifNull: [{ $arrayElemAt: ["$awardStats.activeAwardCount", 0] }, 0],
        },
        revokedAwardCount: {
          $ifNull: [{ $arrayElemAt: ["$awardStats.revokedAwardCount", 0] }, 0],
        },
        totalAwardCount: {
          $ifNull: [{ $arrayElemAt: ["$awardStats.totalAwardCount", 0] }, 0],
        },
      },
    },
  );

  if (awardFilter === "awarded") {
    pipeline.push({ $match: { activeAwardCount: { $gt: 0 } } });
  } else if (awardFilter === "unawarded") {
    pipeline.push({ $match: { activeAwardCount: 0 } });
  } else if (awardFilter === "min_10") {
    pipeline.push({ $match: { activeAwardCount: { $gte: 10 } } });
  } else if (awardFilter === "has_revoked") {
    pipeline.push({ $match: { revokedAwardCount: { $gt: 0 } } });
  }

  const sortSpec = (() => {
    switch (sortBy) {
      case "name":
        return { name: sortOrder, _id: 1 };
      case "createdAt":
        return { createdAt: sortOrder, _id: 1 };
      case "updatedAt":
        return { updatedAt: sortOrder, _id: 1 };
      case "awardCount":
        return { activeAwardCount: sortOrder, order: 1, _id: 1 };
      case "rarity":
        return { rarityRank: sortOrder, order: 1, _id: 1 };
      default:
        return { order: sortOrder, createdAt: -1, _id: 1 };
    }
  })();

  pipeline.push({
    $facet: {
      items: [
        { $sort: sortSpec },
        { $skip: (page - 1) * limit },
        { $limit: limit },
        {
          $lookup: {
            from: "users",
            localField: "createdBy",
            foreignField: "_id",
            pipeline: [{ $project: { fullName: 1, username: 1, email: 1 } }],
            as: "createdByArr",
          },
        },
        {
          $lookup: {
            from: "users",
            localField: "statusUpdatedBy",
            foreignField: "_id",
            pipeline: [{ $project: { fullName: 1, username: 1, email: 1 } }],
            as: "statusUpdatedByArr",
          },
        },
        {
          $project: {
            awardStats: 0,
            rarityRank: 0,
          },
        },
        {
          $addFields: {
            createdByUser: { $arrayElemAt: ["$createdByArr", 0] },
            statusUpdatedByUser: { $arrayElemAt: ["$statusUpdatedByArr", 0] },
          },
        },
        {
          $project: {
            createdByArr: 0,
            statusUpdatedByArr: 0,
          },
        },
      ],
      totalCount: [{ $count: "count" }],
    },
  });

  const [result] = await Badge.aggregate(pipeline);
  const rawItems = result?.items || [];
  const total = result?.totalCount?.[0]?.count || 0;

  const items = rawItems.map((b) => {
    const ruleInfo = getRuleDefinition(b.criteria?.type);
    const effectiveStatus = b.effectiveStatus || resolveEffectiveStatus(b);
    return {
      ...b,
      status: effectiveStatus,
      isActive: effectiveStatus === BADGE_STATUSES.ACTIVE,
      visibility: b.visibility || (b.isSecret ? "secret" : "public"),
      autoAwardEnabled:
        ruleInfo.evaluationMode === "manual" ? false : b.autoAwardEnabled !== false,
      allowManualAward: b.allowManualAward !== false,
      ruleInfo,
    };
  });

  return {
    badges: items,
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    },
  };
};

export const getAdminBadgeDetail = async (badgeIdOrSlug) => {
  const badgeDoc = await resolveBadgeOrThrow(badgeIdOrSlug);
  const badge = await Badge.findById(badgeDoc._id)
    .populate("createdBy", SAFE_USER_POPULATE)
    .populate("updatedBy", SAFE_USER_POPULATE)
    .populate("statusUpdatedBy", SAFE_USER_POPULATE)
    .populate("disabledBy", SAFE_USER_POPULATE)
    .populate("archivedBy", SAFE_USER_POPULATE)
    .lean();

  const [
    activeAwardsCount,
    revokedAwardsCount,
    manualAwardsCount,
    automaticAwardsCount,
    progressCount,
    recentRecipients,
    revokedAwards,
    auditLogs,
    automationConfig,
  ] = await Promise.all([
    UserBadge.countDocuments({ badgeId: badge._id, isRevoked: { $ne: true } }),
    UserBadge.countDocuments({ badgeId: badge._id, isRevoked: true }),
    UserBadge.countDocuments({ badgeId: badge._id, isRevoked: { $ne: true }, awardSource: "manual" }),
    UserBadge.countDocuments({
      badgeId: badge._id,
      isRevoked: { $ne: true },
      awardSource: { $ne: "manual" },
    }),
    AchievementProgress.countDocuments({ badgeSlug: badge.slug }),
    UserBadge.find({ badgeId: badge._id, isRevoked: { $ne: true } })
      .sort({ unlockedAt: -1 })
      .limit(20)
      .populate("userId", SAFE_USER_POPULATE)
      .populate("awardedBy", "fullName username email")
      .populate("restoredBy", "fullName username email")
      .lean(),
    UserBadge.find({ badgeId: badge._id, isRevoked: true })
      .sort({ revokedAt: -1 })
      .limit(20)
      .populate("userId", SAFE_USER_POPULATE)
      .populate("revokedBy", "fullName username email")
      .populate("awardedBy", "fullName username email")
      .lean(),
    BadgeAuditLog.find({ $or: [{ badgeId: badge._id }, { badgeSlug: badge.slug }] })
      .sort({ createdAt: -1 })
      .limit(30)
      .populate("userId", SAFE_USER_POPULATE)
      .populate("adminId", "fullName username email adminRole adminRoles")
      .lean(),
    getBadgeAutomationConfig(),
  ]);

  const ruleInfo = getRuleDefinition(badge.criteria?.type);
  const effectiveStatus = resolveEffectiveStatus(badge);
  const isRulePaused = (automationConfig?.disabledCriteriaTypes || []).includes(
    normalizeCriteriaType(badge.criteria?.type),
  );

  return {
    badge: {
      ...badge,
      status: effectiveStatus,
      isActive: effectiveStatus === BADGE_STATUSES.ACTIVE,
      visibility: badge.visibility || (badge.isSecret ? "secret" : "public"),
      autoAwardEnabled:
        ruleInfo.evaluationMode === "manual" ? false : badge.autoAwardEnabled !== false,
      allowManualAward: badge.allowManualAward !== false,
      ruleInfo,
      automationEffective:
        Boolean(automationConfig?.globalEnabled) &&
        !isRulePaused &&
        ruleInfo.backendSupported &&
        ruleInfo.evaluationMode !== "manual" &&
        badge.autoAwardEnabled !== false &&
        effectiveStatus === BADGE_STATUSES.ACTIVE,
      globalAutomationEnabled: Boolean(automationConfig?.globalEnabled ?? true),
      isRulePaused,
    },
    stats: {
      activeAwardsCount,
      revokedAwardsCount,
      totalAwardsCount: activeAwardsCount + revokedAwardsCount,
      manualAwardsCount,
      automaticAwardsCount,
      progressCount,
    },
    recentRecipients,
    revokedAwards,
    auditLogs,
  };
};

export const getBadgeRecipients = async (badgeIdOrSlug, query = {}) => {
  const badge = await resolveBadgeOrThrow(badgeIdOrSlug);
  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(query.limit) || 20));
  const status = String(query.status || "all").trim();
  const source = String(query.source || "all").trim();
  const search = String(query.search || "").trim();

  const filter = { badgeId: badge._id };
  if (status === "active") filter.isRevoked = { $ne: true };
  else if (status === "revoked") filter.isRevoked = true;

  if (source === "manual") filter.awardSource = "manual";
  else if (source === "automatic") filter.awardSource = "automatic";

  if (search) {
    const rx = new RegExp(escapeRegex(search), "i");
    const matchingUsers = await User.find({
      $or: [{ fullName: rx }, { username: rx }, { email: rx }],
    })
      .select("_id")
      .limit(200)
      .lean();
    filter.userId = { $in: matchingUsers.map((u) => u._id) };
  }

  const [items, total] = await Promise.all([
    UserBadge.find(filter)
      .sort({ isRevoked: 1, unlockedAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .populate("userId", SAFE_USER_POPULATE)
      .populate("awardedBy", "fullName username email")
      .populate("revokedBy", "fullName username email")
      .populate("restoredBy", "fullName username email")
      .lean(),
    UserBadge.countDocuments(filter),
  ]);

  return {
    items,
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    },
  };
};

export const createAdminBadge = async (req, payload) => {
  const adminId = req.user._id;
  const slug = String(payload.slug).trim().toLowerCase();

  const existingSlug = await Badge.findOne({ slug }).lean();
  if (existingSlug) {
    throw new ApiError(
      StatusCodes.CONFLICT,
      `A badge with slug "${slug}" already exists.`,
    );
  }

  const criteriaType = normalizeCriteriaType(payload.criteria?.type || "manual");
  const status =
    payload.status ||
    (payload.isActive === false ? BADGE_STATUSES.DISABLED : BADGE_STATUSES.ACTIVE);
  const visibility = payload.visibility || (payload.isSecret ? "secret" : "public");
  const now = new Date();

  const created = await Badge.create({
    slug,
    name: payload.name,
    description: payload.description,
    icon: payload.icon || "Award",
    imageUrl: payload.imageUrl || "",
    imagePublicId: payload.imagePublicId || null,
    category: payload.category || "admin_awarded",
    rarity: payload.rarity || "rare",
    criteria: {
      type: criteriaType,
      threshold: Number(payload.criteria?.threshold) || 1,
      description: payload.criteria?.description || "",
    },
    rewards: {
      coins: Number(payload.rewards?.coins) || 0,
      title: payload.rewards?.title || "",
    },
    status,
    isActive: status === BADGE_STATUSES.ACTIVE,
    statusReason: status === BADGE_STATUSES.DRAFT ? "Created as draft" : "Created active",
    statusUpdatedAt: now,
    statusUpdatedBy: adminId,
    visibility,
    isSecret: visibility === "secret" || Boolean(payload.isSecret),
    autoAwardEnabled:
      criteriaType === "manual" ? false : payload.autoAwardEnabled !== false,
    allowManualAward: payload.allowManualAward !== false,
    isTemporary: Boolean(payload.isTemporary),
    durationDays: payload.isTemporary ? Number(payload.durationDays) : null,
    color: payload.color || "",
    order: Number(payload.order) || 0,
    isDeleted: false,
    createdBy: adminId,
    updatedBy: adminId,
  });

  await recordDualBadgeAudit({
    req,
    action: "create_badge",
    adminActionName: "badge.create",
    badge: created,
    reason: "New badge definition created by administrator",
    newState: snapshotBadgeState(created.toObject()),
  });

  emitBadgeRealtime({
    adminEvent: "admin:badge:created",
    adminPayload: {
      badgeId: String(created._id),
      slug: created.slug,
      name: created.name,
      status: created.status,
    },
  });

  if (created.status === BADGE_STATUSES.ACTIVE && io) {
    io.emit("badge:catalog:updated", {
      action: "created",
      badge: sanitizePublicBadgePayload(created),
    });
  }

  return created;
};

export const updateAdminBadge = async (req, badgeIdOrSlug, payload) => {
  const adminId = req.user._id;
  const badge = await resolveBadgeOrThrow(badgeIdOrSlug);
  const previousState = snapshotBadgeState(badge.toObject());

  if (payload.name !== undefined) badge.name = payload.name;
  if (payload.description !== undefined) badge.description = payload.description;
  if (payload.icon !== undefined) badge.icon = payload.icon;
  if (payload.imageUrl !== undefined) badge.imageUrl = payload.imageUrl;
  if (payload.imagePublicId !== undefined) badge.imagePublicId = payload.imagePublicId;
  if (payload.category !== undefined) badge.category = payload.category;
  if (payload.rarity !== undefined) badge.rarity = payload.rarity;
  if (payload.color !== undefined) badge.color = payload.color;
  if (payload.order !== undefined) badge.order = payload.order;
  if (payload.allowManualAward !== undefined) {
    badge.allowManualAward = Boolean(payload.allowManualAward);
  }
  if (payload.visibility !== undefined) {
    badge.visibility = payload.visibility;
    badge.isSecret = payload.visibility === "secret";
  } else if (payload.isSecret !== undefined) {
    badge.isSecret = Boolean(payload.isSecret);
    badge.visibility = badge.isSecret ? "secret" : "public";
  }

  if (payload.isTemporary !== undefined) {
    badge.isTemporary = Boolean(payload.isTemporary);
    if (!badge.isTemporary) badge.durationDays = null;
  }
  if (payload.durationDays !== undefined) {
    badge.durationDays = badge.isTemporary ? payload.durationDays : null;
  }

  if (payload.criteria !== undefined) {
    const nextType = normalizeCriteriaType(payload.criteria.type);
    badge.criteria = {
      type: nextType,
      threshold: Number(payload.criteria.threshold) || 1,
      description: payload.criteria.description || "",
    };
    if (nextType === "manual") {
      badge.autoAwardEnabled = false;
    }
  }

  if (payload.autoAwardEnabled !== undefined) {
    const effectiveType = normalizeCriteriaType(badge.criteria?.type);
    badge.autoAwardEnabled =
      effectiveType === "manual" ? false : Boolean(payload.autoAwardEnabled);
  }

  if (payload.rewards !== undefined) {
    badge.rewards = {
      coins: Number(payload.rewards.coins) || 0,
      title: payload.rewards.title || "",
    };
  }

  badge.updatedBy = adminId;
  await badge.save();

  const newState = snapshotBadgeState(badge.toObject());

  await recordDualBadgeAudit({
    req,
    action: "update_badge",
    adminActionName: "badge.update",
    badge,
    reason: payload.reason || "Badge configuration updated",
    previousState,
    newState,
  });

  emitBadgeRealtime({
    adminEvent: "admin:badge:updated",
    adminPayload: {
      badgeId: String(badge._id),
      slug: badge.slug,
      name: badge.name,
      status: badge.status,
    },
  });

  if (io && badge.status === BADGE_STATUSES.ACTIVE) {
    io.emit("badge:catalog:updated", {
      action: "updated",
      badge: sanitizePublicBadgePayload(badge),
    });
  }

  return badge;
};

export const updateBadgeStatus = async (req, badgeIdOrSlug, { status, reason }) => {
  const adminId = req.user._id;
  const badge = await resolveBadgeOrThrow(badgeIdOrSlug);
  const prevStatus = resolveEffectiveStatus(badge);

  if (prevStatus === status) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      `Badge is already in "${status}" status.`,
    );
  }

  const previousState = snapshotBadgeState(badge.toObject());
  const now = new Date();

  badge.status = status;
  badge.isActive = status === BADGE_STATUSES.ACTIVE;
  badge.statusReason = reason;
  badge.statusUpdatedAt = now;
  badge.statusUpdatedBy = adminId;
  badge.updatedBy = adminId;

  if (status === BADGE_STATUSES.DISABLED) {
    badge.disabledAt = now;
    badge.disabledBy = adminId;
    badge.disabledReason = reason;
  } else if (status === BADGE_STATUSES.ARCHIVED) {
    badge.archivedAt = now;
    badge.archivedBy = adminId;
    badge.archivedReason = reason;
  }

  await badge.save();

  const action =
    status === BADGE_STATUSES.ACTIVE
      ? prevStatus === BADGE_STATUSES.ARCHIVED
        ? "restore_badge"
        : "activate_badge"
      : status === BADGE_STATUSES.DISABLED
        ? "disable_badge"
        : status === BADGE_STATUSES.ARCHIVED
          ? "archive_badge"
          : "update_badge";

  await recordDualBadgeAudit({
    req,
    action,
    adminActionName: `badge.status.${status}`,
    badge,
    reason,
    previousState,
    newState: snapshotBadgeState(badge.toObject()),
  });

  emitBadgeRealtime({
    adminEvent: "admin:badge:status",
    adminPayload: {
      badgeId: String(badge._id),
      slug: badge.slug,
      previousStatus: prevStatus,
      status,
    },
  });

  if (io) {
    io.emit("badge:catalog:updated", {
      action: status === BADGE_STATUSES.ACTIVE ? "activated" : "deactivated",
      badgeId: String(badge._id),
      slug: badge.slug,
      status,
    });
  }

  return badge;
};

export const updateBadgeEligibility = async (req, badgeIdOrSlug, payload) => {
  const adminId = req.user._id;
  const badge = await resolveBadgeOrThrow(badgeIdOrSlug);
  const previousState = snapshotBadgeState(badge.toObject());

  const nextType = normalizeCriteriaType(payload.criteria.type);
  badge.criteria = {
    type: nextType,
    threshold: Number(payload.criteria.threshold) || 1,
    description: payload.criteria.description || "",
  };

  badge.autoAwardEnabled =
    nextType === "manual"
      ? false
      : payload.autoAwardEnabled !== undefined
        ? Boolean(payload.autoAwardEnabled)
        : badge.autoAwardEnabled;

  if (payload.allowManualAward !== undefined) {
    badge.allowManualAward = Boolean(payload.allowManualAward);
  }
  if (payload.rewards !== undefined) {
    badge.rewards = {
      coins: Number(payload.rewards.coins) || 0,
      title: payload.rewards.title || "",
    };
  }
  if (payload.isTemporary !== undefined) {
    badge.isTemporary = Boolean(payload.isTemporary);
    badge.durationDays = badge.isTemporary ? Number(payload.durationDays) : null;
  }
  badge.updatedBy = adminId;
  await badge.save();

  await recordDualBadgeAudit({
    req,
    action: "eligibility_updated",
    adminActionName: "badge.eligibility.update",
    badge,
    reason: payload.reason || "Eligibility and automation settings updated",
    previousState,
    newState: snapshotBadgeState(badge.toObject()),
  });

  emitBadgeRealtime({
    adminEvent: "admin:badge:updated",
    adminPayload: {
      badgeId: String(badge._id),
      slug: badge.slug,
      name: badge.name,
    },
  });

  return badge;
};

export const bulkBadgeAction = async (req, { badgeIds, action, reason }) => {
  const targetStatus =
    action === "activate" || action === "restore"
      ? BADGE_STATUSES.ACTIVE
      : action === "disable"
        ? BADGE_STATUSES.DISABLED
        : BADGE_STATUSES.ARCHIVED;

  const updated = [];
  const skipped = [];

  for (const id of badgeIds) {
    try {
      const badge = await resolveBadgeOrThrow(id);
      const currentStatus = resolveEffectiveStatus(badge);
      if (currentStatus === targetStatus) {
        skipped.push({ id, slug: badge.slug, reason: `Already ${targetStatus}` });
        continue;
      }
      if (action === "restore" && currentStatus !== BADGE_STATUSES.ARCHIVED && currentStatus !== BADGE_STATUSES.DISABLED) {
        skipped.push({ id, slug: badge.slug, reason: "Only archived or disabled badges can be restored" });
        continue;
      }
      const res = await updateBadgeStatus(req, id, { status: targetStatus, reason });
      updated.push({ id: String(res._id), slug: res.slug, status: res.status });
    } catch (err) {
      skipped.push({ id, reason: err?.message || "Failed" });
    }
  }

  await recordDualBadgeAudit({
    req,
    action: "bulk_action",
    adminActionName: `badge.bulk.${action}`,
    reason,
    metadata: {
      bulkAction: action,
      requestedCount: badgeIds.length,
      updatedCount: updated.length,
      skippedCount: skipped.length,
      updatedSlugs: updated.map((u) => u.slug),
    },
  });

  return { updated, skipped };
};

export const deleteAdminBadge = async (req, badgeIdOrSlug, { confirmName, reason }) => {
  const adminId = req.user._id;
  const badge = await resolveBadgeOrThrow(badgeIdOrSlug);

  const normalizedConfirm = String(confirmName || "").trim().toLowerCase();
  const matchesName = normalizedConfirm === badge.name.trim().toLowerCase();
  const matchesSlug = normalizedConfirm === badge.slug.trim().toLowerCase();
  if (!matchesName && !matchesSlug) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      `Confirmation mismatch. Type "${badge.name}" or "${badge.slug}" to confirm deletion.`,
    );
  }

  const [awardCount, featuredUsersCount] = await Promise.all([
    UserBadge.countDocuments({ badgeId: badge._id }),
    User.countDocuments({ featuredBadge: badge._id }),
  ]);

  if (awardCount > 0) {
    throw new ApiError(
      StatusCodes.CONFLICT,
      `Cannot delete badge "${badge.name}" because ${awardCount} historical user award record(s) exist (${featuredUsersCount} featured). Archive the badge instead to preserve achievement history.`,
    );
  }

  const previousState = snapshotBadgeState(badge.toObject());
  const now = new Date();

  badge.isDeleted = true;
  badge.deletedAt = now;
  badge.deletedBy = adminId;
  badge.status = BADGE_STATUSES.ARCHIVED;
  badge.isActive = false;
  badge.statusReason = reason;
  badge.statusUpdatedAt = now;
  badge.statusUpdatedBy = adminId;
  badge.updatedBy = adminId;
  await badge.save();

  await AchievementProgress.deleteMany({ badgeSlug: badge.slug });

  await recordDualBadgeAudit({
    req,
    action: "delete_badge",
    adminActionName: "badge.delete",
    badge,
    reason,
    previousState,
    newState: snapshotBadgeState(badge.toObject()),
    metadata: { awardCount, featuredUsersCount },
  });

  emitBadgeRealtime({
    adminEvent: "admin:badge:deleted",
    adminPayload: { badgeId: String(badge._id), slug: badge.slug },
  });

  if (io) {
    io.emit("badge:catalog:updated", {
      action: "deleted",
      badgeId: String(badge._id),
      slug: badge.slug,
    });
  }

  return { deleted: true, badgeId: String(badge._id), slug: badge.slug };
};

export const uploadBadgeArtwork = async (req, file) => {
  if (!file || !file.path) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Artwork image file is required.");
  }

  const cleanup = () => {
    try {
      if (fs.existsSync(file.path)) fs.unlinkSync(file.path);
    } catch {}
  };

  try {
    const ext = path.extname(file.originalname || "").toLowerCase();
    const buf = fs.readFileSync(file.path);
    if (buf.length > 5 * 1024 * 1024) {
      throw new ApiError(StatusCodes.BAD_REQUEST, "Badge artwork must be under 5MB.");
    }

    const isPng =
      buf.length >= 8 &&
      buf[0] === 0x89 &&
      buf[1] === 0x50 &&
      buf[2] === 0x4e &&
      buf[3] === 0x47;
    const isJpeg =
      buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
    const isWebp =
      buf.length >= 12 &&
      buf.subarray(0, 4).toString("ascii") === "RIFF" &&
      buf.subarray(8, 12).toString("ascii") === "WEBP";
    const isSvg =
      ext === ".svg" ||
      file.mimetype === "image/svg+xml" ||
      buf.subarray(0, 256).toString("utf8").toLowerCase().includes("<svg");

    if (!isPng && !isJpeg && !isWebp && !isSvg) {
      throw new ApiError(
        StatusCodes.BAD_REQUEST,
        "Unsupported artwork format. Upload PNG, JPG, WEBP, or SVG.",
      );
    }

    if (isSvg) {
      const rawSvg = buf.toString("utf8");
      const sanitizedSvg = rawSvg
        .replace(/<script[\s\S]*?>[\s\S]*?<\/script>/gi, "")
        .replace(/<foreignObject[\s\S]*?>[\s\S]*?<\/foreignObject>/gi, "")
        .replace(/\son\w+\s*=\s*(".*?"|'.*?'|[^\s>]+)/gi, "")
        .replace(/javascript:/gi, "");
      fs.writeFileSync(file.path, sanitizedSvg, "utf8");
    }

    const uploaded = await uploadFileToCloudinary(file.path);
    if (!uploaded?.secure_url) {
      throw new ApiError(
        StatusCodes.BAD_GATEWAY,
        "Failed to store uploaded badge artwork.",
      );
    }

    return {
      url: uploaded.secure_url,
      publicId: uploaded.public_id || null,
    };
  } catch (err) {
    cleanup();
    throw err;
  }
};

export const searchUsersForBadge = async (q = "", limit = 15) => {
  const trimmed = String(q || "").trim();
  const safeLimit = Math.min(30, Math.max(1, Number(limit) || 15));

  const filter = {};
  if (trimmed) {
    if (isValidObjectId(trimmed)) {
      filter._id = new mongoose.Types.ObjectId(trimmed);
    } else {
      const rx = new RegExp(escapeRegex(trimmed), "i");
      filter.$or = [{ fullName: rx }, { username: rx }, { email: rx }];
    }
  }

  const users = await User.find(filter)
    .select("fullName username email avatar status role adminRole createdAt")
    .sort({ createdAt: -1 })
    .limit(safeLimit)
    .lean();

  if (users.length === 0) return [];

  const userIds = users.map((u) => u._id);
  const badgeCounts = await UserBadge.aggregate([
    { $match: { userId: { $in: userIds }, isRevoked: { $ne: true } } },
    { $group: { _id: "$userId", count: { $sum: 1 } } },
  ]);
  const countMap = new Map(badgeCounts.map((b) => [String(b._id), b.count]));

  return users.map((u) => ({
    ...u,
    id: String(u._id),
    activeBadgeCount: countMap.get(String(u._id)) || 0,
  }));
};

export const listAdminAwards = async (query = {}) => {
  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(query.limit) || 20));
  const status = String(query.status || "all").trim();
  const source = String(query.source || "all").trim();
  const search = String(query.search || "").trim();
  const userId = String(query.userId || "").trim();
  const badgeId = String(query.badgeId || "").trim();
  const badgeSlug = String(query.badgeSlug || "").trim();
  const from = String(query.from || "").trim();
  const to = String(query.to || "").trim();

  const filter = {};
  if (status === "active") filter.isRevoked = { $ne: true };
  else if (status === "revoked") filter.isRevoked = true;

  if (source === "manual") filter.awardSource = "manual";
  else if (source === "automatic") filter.awardSource = "automatic";

  if (userId) {
    if (!isValidObjectId(userId)) {
      throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid userId filter.");
    }
    filter.userId = new mongoose.Types.ObjectId(userId);
  }
  if (badgeId) {
    if (!isValidObjectId(badgeId)) {
      throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid badgeId filter.");
    }
    filter.badgeId = new mongoose.Types.ObjectId(badgeId);
  }
  if (badgeSlug) filter.badgeSlug = badgeSlug.toLowerCase();

  if (from || to) {
    const range = {};
    if (from) {
      const d = new Date(from);
      if (!Number.isNaN(d.getTime())) range.$gte = d;
    }
    if (to) {
      const d = new Date(to);
      if (!Number.isNaN(d.getTime())) range.$lte = d;
    }
    if (Object.keys(range).length > 0) filter.unlockedAt = range;
  }

  if (search) {
    const rx = new RegExp(escapeRegex(search), "i");
    const [matchedUsers, matchedBadges] = await Promise.all([
      User.find({
        $or: [{ fullName: rx }, { username: rx }, { email: rx }],
      })
        .select("_id")
        .limit(200)
        .lean(),
      Badge.find({
        $or: [{ name: rx }, { slug: rx }],
      })
        .select("_id")
        .limit(100)
        .lean(),
    ]);
    filter.$or = [
      { userId: { $in: matchedUsers.map((u) => u._id) } },
      { badgeId: { $in: matchedBadges.map((b) => b._id) } },
      { badgeSlug: rx },
      { awardReason: rx },
      { revokedReason: rx },
    ];
  }

  const [awards, total] = await Promise.all([
    UserBadge.find(filter)
      .sort({ unlockedAt: -1, createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .populate("userId", SAFE_USER_POPULATE)
      .populate("badgeId", "name slug icon imageUrl category rarity status isActive isDeleted")
      .populate("awardedBy", "fullName username email")
      .populate("revokedBy", "fullName username email")
      .populate("restoredBy", "fullName username email")
      .lean(),
    UserBadge.countDocuments(filter),
  ]);

  return {
    awards,
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    },
  };
};

export const getUserBadgeProfile = async (userId) => {
  if (!isValidObjectId(userId)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid user ID.");
  }

  const user = await User.findById(userId)
    .select("fullName username email avatar status badgeVisibility featuredBadge createdAt")
    .populate("featuredBadge", "name slug icon imageUrl rarity category")
    .lean();

  if (!user) {
    throw new ApiError(StatusCodes.NOT_FOUND, "User not found.");
  }

  const [awards, progress, auditLogs] = await Promise.all([
    UserBadge.find({ userId })
      .sort({ isRevoked: 1, unlockedAt: -1 })
      .populate("badgeId", "name slug description icon imageUrl category rarity status isActive isDeleted")
      .populate("awardedBy", "fullName username email")
      .populate("revokedBy", "fullName username email")
      .populate("restoredBy", "fullName username email")
      .lean(),
    AchievementProgress.find({ userId }).sort({ lastTrackedAt: -1 }).lean(),
    BadgeAuditLog.find({ userId })
      .sort({ createdAt: -1 })
      .limit(40)
      .populate("adminId", "fullName username email")
      .populate("badgeId", "name slug icon rarity")
      .lean(),
  ]);

  const activeCount = awards.filter((a) => !a.isRevoked).length;
  const revokedCount = awards.filter((a) => a.isRevoked).length;
  const manualCount = awards.filter((a) => !a.isRevoked && a.awardSource === "manual").length;
  const autoCount = awards.filter((a) => !a.isRevoked && a.awardSource !== "manual").length;

  return {
    user: { ...user, id: String(user._id) },
    summary: {
      activeCount,
      revokedCount,
      manualCount,
      autoCount,
      totalRecords: awards.length,
    },
    awards,
    progress,
    auditLogs,
  };
};

export const adminManualAwardBadge = async (
  req,
  { userId, badgeId, badgeSlug, reason, note },
) => {
  const adminId = req.user._id;
  if (!isValidObjectId(userId)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Valid userId is required.");
  }

  const targetUser = await User.findById(userId).select(SAFE_USER_POPULATE).lean();
  if (!targetUser) {
    throw new ApiError(StatusCodes.NOT_FOUND, "Target user not found.");
  }

  const badge = await resolveBadgeOrThrow(badgeSlug || badgeId);
  const effectiveStatus = resolveEffectiveStatus(badge);
  if (effectiveStatus !== BADGE_STATUSES.ACTIVE) {
    throw new ApiError(
      StatusCodes.CONFLICT,
      `Cannot award badge "${badge.name}" because its status is "${effectiveStatus}". Activate the badge first.`,
    );
  }
  if (badge.allowManualAward === false) {
    throw new ApiError(
      StatusCodes.FORBIDDEN,
      `Manual awarding is disabled for badge "${badge.name}".`,
    );
  }

  const existing = await UserBadge.findOne({ userId, badgeSlug: badge.slug }).lean();
  if (existing && !existing.isRevoked) {
    throw new ApiError(
      StatusCodes.CONFLICT,
      `User already holds the active "${badge.name}" badge.`,
    );
  }
  if (existing && existing.isRevoked) {
    throw new ApiError(
      StatusCodes.CONFLICT,
      `User's "${badge.name}" badge was previously revoked. Use Restore Revoked Award to preserve audit history.`,
    );
  }

  const awarded = await awardBadge(
    userId,
    badge,
    reason || "Manual administrative award",
    adminId,
    { note: note || "", skipAuditLog: true },
  );

  if (!awarded) {
    throw new ApiError(
      StatusCodes.CONFLICT,
      "Badge could not be awarded due to a concurrent award or state conflict.",
    );
  }

  await recordDualBadgeAudit({
    req,
    action: "manual_award",
    adminActionName: "badge.award",
    badge,
    targetUserId: userId,
    targetId: String(awarded._id),
    reason: reason || "Manual administrative award",
    newState: {
      userBadgeId: String(awarded._id),
      awardSource: "manual",
      unlockedAt: awarded.unlockedAt,
    },
    metadata: { note: note || "" },
  });

  emitBadgeRealtime({
    adminEvent: "admin:badge:awarded",
    adminPayload: {
      userBadgeId: String(awarded._id),
      badgeId: String(badge._id),
      badgeSlug: badge.slug,
      userId: String(userId),
    },
  });

  return awarded;
};

export const adminManualRevokeBadge = async (
  req,
  { userId, badgeId, badgeSlug, reason, note },
) => {
  const adminId = req.user._id;
  if (!isValidObjectId(userId)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Valid userId is required.");
  }

  const badge = await resolveBadgeOrThrow(badgeSlug || badgeId, { includeDeleted: true });
  const now = new Date();

  const updated = await runWithOptionalTransaction(async (txSession) => {
    const opts = txSession ? { session: txSession } : {};

    const revoked = await UserBadge.findOneAndUpdate(
      { userId, badgeSlug: badge.slug, isRevoked: { $ne: true } },
      {
        $set: {
          isRevoked: true,
          revokedAt: now,
          revokedReason: reason,
          revokedBy: adminId,
          isFeatured: false,
          ...(note ? { adminNote: note } : {}),
        },
        $inc: { revocationCount: 1 },
        $push: {
          history: {
            action: "revoked",
            source: "manual",
            actorId: adminId,
            reason,
            note: note || "",
            at: now,
          },
        },
      },
      { new: true, ...opts },
    );

    if (!revoked) {
      throw new ApiError(
        StatusCodes.NOT_FOUND,
        "Active badge award not found for this user.",
      );
    }

    const userDoc = await User.findById(userId)
      .select("featuredBadge")
      .session(txSession || null)
      .lean();
    if (userDoc && String(userDoc.featuredBadge) === String(revoked.badgeId)) {
      await User.findByIdAndUpdate(userId, { $set: { featuredBadge: null } }, opts);
    }

    return revoked;
  });

  await recordDualBadgeAudit({
    req,
    action: "manual_revoke",
    adminActionName: "badge.revoke",
    badge,
    targetUserId: userId,
    targetId: String(updated._id),
    reason,
    previousState: { isRevoked: false },
    newState: { isRevoked: true, revokedAt: now },
    metadata: { note: note || "" },
  });

  emitBadgeRealtime({
    adminEvent: "admin:badge:revoked",
    adminPayload: {
      userBadgeId: String(updated._id),
      badgeId: String(badge._id),
      badgeSlug: badge.slug,
      userId: String(userId),
    },
    userId,
    userEvent: "badge:revoked",
    userPayload: {
      badgeId: String(badge._id),
      badgeSlug: badge.slug,
      reason: "Revoked by administrator",
    },
  });

  return updated;
};

export const adminRestoreRevokedAward = async (
  req,
  { userBadgeId, userId, badgeId, badgeSlug, reason, note },
) => {
  const adminId = req.user._id;
  const lookupFilter = {};

  if (userBadgeId) {
    if (!isValidObjectId(userBadgeId)) {
      throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid userBadgeId.");
    }
    lookupFilter._id = new mongoose.Types.ObjectId(userBadgeId);
  } else if (userId && (badgeSlug || badgeId)) {
    if (!isValidObjectId(userId)) {
      throw new ApiError(StatusCodes.BAD_REQUEST, "Valid userId is required.");
    }
    const badge = await resolveBadgeOrThrow(badgeSlug || badgeId);
    lookupFilter.userId = new mongoose.Types.ObjectId(userId);
    lookupFilter.badgeSlug = badge.slug;
  } else {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      "Provide userBadgeId or both userId and badgeSlug/badgeId.",
    );
  }

  const existing = await UserBadge.findOne(lookupFilter).lean();
  if (!existing) {
    throw new ApiError(
      StatusCodes.NOT_FOUND,
      "No award record found matching those criteria.",
    );
  }
  if (existing.isRevoked !== true) {
    throw new ApiError(
      StatusCodes.CONFLICT,
      "This badge award is already active.",
    );
  }

  const badge = await Badge.findById(existing.badgeId).lean();
  if (!badge || badge.isDeleted) {
    throw new ApiError(
      StatusCodes.CONFLICT,
      "Cannot restore award because the badge definition no longer exists.",
    );
  }
  const effectiveStatus = resolveEffectiveStatus(badge);
  if (effectiveStatus !== BADGE_STATUSES.ACTIVE) {
    throw new ApiError(
      StatusCodes.CONFLICT,
      `Cannot restore award while badge "${badge.name}" is "${effectiveStatus}". Activate the badge first.`,
    );
  }

  const now = new Date();
  const previousState = {
    isRevoked: true,
    revokedAt: existing.revokedAt,
    revokedReason: existing.revokedReason,
    revokedBy: existing.revokedBy ? String(existing.revokedBy) : null,
  };

  // Atomic conditional update guarantees no duplicate active awards under concurrency
  const restored = await UserBadge.findOneAndUpdate(
    { _id: existing._id, isRevoked: true },
    {
      $set: {
        isRevoked: false,
        restoredAt: now,
        restoredBy: adminId,
        restoredReason: reason,
        ...(note ? { adminNote: note } : {}),
      },
      $push: {
        history: {
          action: "restored",
          source: "manual",
          actorId: adminId,
          reason,
          note: note || "",
          at: now,
        },
      },
    },
    { new: true },
  );

  if (!restored) {
    throw new ApiError(
      StatusCodes.CONFLICT,
      "Award was already restored concurrently.",
    );
  }

  await recordDualBadgeAudit({
    req,
    action: "restore_award",
    adminActionName: "badge.award.restore",
    badge,
    targetUserId: existing.userId,
    targetId: String(restored._id),
    reason,
    previousState,
    newState: {
      isRevoked: false,
      restoredAt: now,
    },
    metadata: { note: note || "" },
  });

  emitBadgeRealtime({
    adminEvent: "admin:badge:restored",
    adminPayload: {
      userBadgeId: String(restored._id),
      badgeId: String(badge._id),
      badgeSlug: badge.slug,
      userId: String(existing.userId),
    },
    userId: existing.userId,
    userEvent: "badge:unlocked",
    userPayload: {
      badge: sanitizePublicBadgePayload(badge),
      userBadge: {
        _id: restored._id,
        awardSource: restored.awardSource,
        unlockedAt: restored.unlockedAt,
        restoredAt: now,
      },
      rewardCoins: 0,
      unlockedAt: restored.unlockedAt,
    },
  });

  return restored;
};

export const getAutomationOverview = async () => {
  const [config, badgeCounts, progressCounts, badges] = await Promise.all([
    getBadgeAutomationConfig({ fresh: true }),
    Badge.aggregate([
      { $match: { isDeleted: { $ne: true } } },
      {
        $group: {
          _id: "$criteria.type",
          totalBadges: { $sum: 1 },
          activeBadges: {
            $sum: {
              $cond: [
                {
                  $or: [
                    { $eq: ["$status", "active"] },
                    {
                      $and: [
                        { $eq: [{ $type: "$status" }, "missing"] },
                        { $ne: ["$isActive", false] },
                      ],
                    },
                  ],
                },
                1,
                0,
              ],
            },
          },
          autoEnabledBadges: {
            $sum: { $cond: [{ $ne: ["$autoAwardEnabled", false] }, 1, 0] },
          },
        },
      },
    ]),
    AchievementProgress.aggregate([
      {
        $group: {
          _id: "$criteriaType",
          totalTracked: { $sum: 1 },
          completedCount: {
            $sum: { $cond: [{ $eq: ["$isCompleted", true] }, 1, 0] },
          },
        },
      },
    ]),
    Badge.find({ isDeleted: { $ne: true } })
      .sort({ order: 1, name: 1 })
      .select(
        "name slug icon imageUrl category rarity status isActive criteria autoAwardEnabled allowManualAward rewards",
      )
      .lean(),
  ]);

  const badgeCountMap = new Map(badgeCounts.map((b) => [b._id, b]));
  const progressMap = new Map(progressCounts.map((p) => [p._id, p]));
  const disabledSet = new Set(config.disabledCriteriaTypes || []);

  const rules = Object.values(ACHIEVEMENT_RULE_DEFINITIONS).map((def) => {
    const bc = badgeCountMap.get(def.type) || {
      totalBadges: 0,
      activeBadges: 0,
      autoEnabledBadges: 0,
    };
    const pc = progressMap.get(def.type) || { totalTracked: 0, completedCount: 0 };
    const isRulePaused = disabledSet.has(def.type);
    const isAutomated =
      def.backendSupported &&
      def.evaluationMode !== "manual" &&
      Boolean(config.globalEnabled) &&
      !isRulePaused;

    return {
      ...def,
      isRulePaused,
      isAutomated,
      totalBadges: bc.totalBadges,
      activeBadges: bc.activeBadges,
      autoEnabledBadges: bc.autoEnabledBadges,
      totalProgressRecords: pc.totalTracked,
      completedCount: pc.completedCount,
    };
  });

  const populatedConfig = await BadgeAutomationConfig.findOne({
    key: "badge_automation_global",
  })
    .populate("updatedBy", "fullName username email")
    .lean();

  return {
    config: populatedConfig || config,
    rules,
    badges: badges.map((b) => ({
      ...b,
      status: resolveEffectiveStatus(b),
      ruleInfo: getRuleDefinition(b.criteria?.type),
    })),
  };
};

export const updateAutomationConfig = async (req, payload) => {
  const adminId = req.user._id;
  const current = await getBadgeAutomationConfig({ fresh: true });
  const previousState = {
    globalEnabled: Boolean(current.globalEnabled),
    disabledCriteriaTypes: [...(current.disabledCriteriaTypes || [])],
  };

  let nextGlobalEnabled = previousState.globalEnabled;
  const disabledSet = new Set(previousState.disabledCriteriaTypes);

  if (payload.globalEnabled !== undefined) {
    nextGlobalEnabled = Boolean(payload.globalEnabled);
  }

  if (payload.toggleRule) {
    const ruleType = normalizeCriteriaType(payload.toggleRule.criteriaType);
    const def = ACHIEVEMENT_RULE_DEFINITIONS[ruleType];
    if (!def || !def.backendSupported || def.evaluationMode === "manual") {
      throw new ApiError(
        StatusCodes.BAD_REQUEST,
        `Rule "${ruleType}" is not backed by an automated backend trigger.`,
      );
    }
    if (payload.toggleRule.enabled) {
      disabledSet.delete(ruleType);
    } else {
      disabledSet.add(ruleType);
    }
  }

  const nextDisabled = Array.from(disabledSet);

  const updated = await BadgeAutomationConfig.findOneAndUpdate(
    { key: "badge_automation_global" },
    {
      $set: {
        globalEnabled: nextGlobalEnabled,
        disabledCriteriaTypes: nextDisabled,
        updatedBy: adminId,
        updatedReason: payload.reason,
      },
    },
    { upsert: true, new: true },
  )
    .populate("updatedBy", "fullName username email")
    .lean();

  invalidateBadgeAutomationCache();

  const newState = {
    globalEnabled: updated.globalEnabled,
    disabledCriteriaTypes: updated.disabledCriteriaTypes,
  };

  await recordDualBadgeAudit({
    req,
    action: "automation_updated",
    adminActionName: "badge.automation.update",
    reason: payload.reason,
    previousState,
    newState,
  });

  emitBadgeRealtime({
    adminEvent: "admin:badge:automation",
    adminPayload: newState,
  });

  return updated;
};

export const listBadgeAuditLogs = async (query = {}) => {
  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(query.limit) || 20));
  const search = String(query.search || "").trim();
  const action = String(query.action || "").trim();
  const adminId = String(query.adminId || "").trim();
  const badgeId = String(query.badgeId || "").trim();
  const badgeSlug = String(query.badgeSlug || "").trim();
  const userId = String(query.userId || "").trim();
  const from = String(query.from || "").trim();
  const to = String(query.to || "").trim();
  const sort = query.sort === "oldest" ? 1 : -1;

  const filter = {};
  if (action && action !== "all") filter.action = action;
  if (adminId) {
    if (!isValidObjectId(adminId)) {
      throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid adminId filter.");
    }
    filter.adminId = new mongoose.Types.ObjectId(adminId);
  }
  if (badgeId) {
    if (!isValidObjectId(badgeId)) {
      throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid badgeId filter.");
    }
    filter.badgeId = new mongoose.Types.ObjectId(badgeId);
  }
  if (badgeSlug) filter.badgeSlug = badgeSlug.toLowerCase();
  if (userId) {
    if (!isValidObjectId(userId)) {
      throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid userId filter.");
    }
    filter.userId = new mongoose.Types.ObjectId(userId);
  }

  if (from || to) {
    const range = {};
    if (from) {
      const d = new Date(from);
      if (!Number.isNaN(d.getTime())) range.$gte = d;
    }
    if (to) {
      const d = new Date(to);
      if (!Number.isNaN(d.getTime())) range.$lte = d;
    }
    if (Object.keys(range).length > 0) filter.createdAt = range;
  }

  if (search) {
    const rx = new RegExp(escapeRegex(search), "i");
    const matchedUsers = await User.find({
      $or: [{ fullName: rx }, { username: rx }, { email: rx }],
    })
      .select("_id")
      .limit(100)
      .lean();
    const matchedIds = matchedUsers.map((u) => u._id);

    filter.$or = [
      { action: rx },
      { badgeSlug: rx },
      { badgeName: rx },
      { reason: rx },
      { adminRole: rx },
      { requestId: rx },
      ...(matchedIds.length > 0
        ? [{ userId: { $in: matchedIds } }, { adminId: { $in: matchedIds } }]
        : []),
    ];
  }

  const [logs, total, availableActions, adminIds, badgesList] = await Promise.all([
    BadgeAuditLog.find(filter)
      .sort({ createdAt: sort, _id: sort })
      .skip((page - 1) * limit)
      .limit(limit)
      .populate("userId", SAFE_USER_POPULATE)
      .populate("adminId", "fullName username email avatar adminRole adminRoles")
      .populate("badgeId", "name slug icon imageUrl rarity category status")
      .lean(),
    BadgeAuditLog.countDocuments(filter),
    BadgeAuditLog.distinct("action"),
    BadgeAuditLog.distinct("adminId"),
    Badge.find({ isDeleted: { $ne: true } })
      .select("name slug")
      .sort({ name: 1 })
      .lean(),
  ]);

  const admins = adminIds.length
    ? await User.find({ _id: { $in: adminIds } })
        .select("fullName username email")
        .lean()
    : [];

  return {
    logs,
    availableActions: availableActions.filter(Boolean).sort(),
    availableAdmins: admins,
    availableBadges: badgesList,
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    },
  };
};
