import { StatusCodes } from "http-status-codes";
import asyncHandler from "../../../middlewares/asyncHandler.middleware.js";
import ApiResponse from "../../../shared/responses/api-response.js";
import ApiError from "../../../shared/errors/api-error.js";
import Story from "../../stories/models/story.model.js";
import StoryMetricEvent from "../../stories/models/story-metric-event.model.js";
import User from "../../users/models/users.model.js";
import AdminAuditLog from "../audit/models/admin-audit-log.model.js";
import { deleteFileToCloudinary } from "../../../config/cloudinary.config.js";
import { recordAuditLog } from "../audit/services/admin-audit.service.js";
import { emitAdminEvent } from "../socket/admin.socket.js";
import { isValidObjectId } from "../../../shared/utils/object-id.util.js";
import { io } from "../../../infrastructure/socket/socket.js";

const escapeRegex = (str = "") => str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const dedupeStoryViews = (views = [], ownerId = null) => {
  const ownerIdStr = ownerId ? String(ownerId) : null;
  const seen = new Map();
  for (const entry of views || []) {
    if (!entry) continue;
    const rawUser = entry.userId?._id || entry.userId;
    if (!rawUser) continue;
    const uid = String(rawUser);
    if (ownerIdStr && uid === ownerIdStr) continue;
    const prev = seen.get(uid);
    seen.set(uid, {
      reaction: entry.reaction || prev?.reaction || null,
      viewedAt: entry.viewedAt || prev?.viewedAt || null,
    });
  }
  return Array.from(seen.values());
};

const summarizeReactions = (dedupedViews = []) => {
  const reactionSummary = {};
  let reactionsCount = 0;
  for (const view of dedupedViews) {
    if (view.reaction) {
      reactionsCount += 1;
      reactionSummary[view.reaction] = (reactionSummary[view.reaction] || 0) + 1;
    }
  }
  return { reactionsCount, reactionSummary };
};

const formatStoryItem = (story, now = new Date()) => {
  const ownerId = story.userId?._id || story.userId;
  const dedupedViews = dedupeStoryViews(story.views, ownerId);
  const { reactionsCount, reactionSummary } = summarizeReactions(dedupedViews);
  const viewsCount = dedupedViews.length;
  const expiresAtMs = story.expiresAt ? new Date(story.expiresAt).getTime() : 0;
  const remainingMs = Math.max(0, expiresAtMs - now.getTime());
  const isExpired = expiresAtMs <= now.getTime();

  return {
    id: String(story._id),
    _id: story._id,
    userId: story.userId,
    mediaType: story.mediaType,
    mediaUrl: story.mediaUrl || null,
    thumbnailUrl: story.thumbnailUrl || null,
    textContent: story.textContent || null,
    caption: story.caption || null,
    privacy: story.privacy,
    status: isExpired ? "expired" : "active",
    remainingMs,
    viewsCount,
    uniqueViewers: viewsCount,
    reactionsCount,
    reactionSummary,
    allowedViewersCount: Array.isArray(story.allowedViewers) ? story.allowedViewers.length : 0,
    excludedViewersCount: Array.isArray(story.excludedViewers) ? story.excludedViewers.length : 0,
    expiresAt: story.expiresAt,
    createdAt: story.createdAt,
  };
};

const STORY_UNIQUE_VIEWS_STAGE = {
  $project: {
    userId: 1,
    mediaType: 1,
    createdAt: 1,
    expiresAt: 1,
    caption: 1,
    textContent: 1,
    views: { $ifNull: ["$views", []] },
    uniqueViewerIds: {
      $setUnion: [
        {
          $filter: {
            input: {
              $map: {
                input: { $ifNull: ["$views", []] },
                as: "v",
                in: "$$v.userId",
              },
            },
            as: "uid",
            cond: {
              $and: [{ $ne: ["$$uid", null] }, { $ne: ["$$uid", "$userId"] }],
            },
          },
        },
        [],
      ],
    },
    reactionsCount: {
      $size: {
        $filter: {
          input: { $ifNull: ["$views", []] },
          as: "v",
          cond: {
            $and: [
              { $ne: ["$$v.reaction", null] },
              { $ne: ["$$v.reaction", ""] },
              { $ne: ["$$v.userId", "$userId"] },
            ],
          },
        },
      },
    },
  },
};

const buildTrendBuckets = async (range = "7d", now = new Date()) => {
  const safeRange = ["24h", "7d", "30d"].includes(range) ? range : "7d";
  const isHourly = safeRange === "24h";
  const bucketCount = isHourly ? 24 : safeRange === "30d" ? 30 : 7;
  const unitMs = isHourly ? 60 * 60 * 1000 : 24 * 60 * 60 * 1000;
  const startDate = new Date(now.getTime() - (bucketCount - 1) * unitMs);
  if (isHourly) {
    startDate.setMinutes(0, 0, 0);
  } else {
    startDate.setUTCHours(0, 0, 0, 0);
  }

  const dateFormat = isHourly ? "%Y-%m-%d %H:00" : "%Y-%m-%d";

  const [metricRows, storyFallbackRows] = await Promise.all([
    StoryMetricEvent.aggregate([
      { $match: { createdAt: { $gte: startDate } } },
      {
        $group: {
          _id: {
            bucket: { $dateToString: { format: dateFormat, date: "$createdAt" } },
            eventType: "$eventType",
          },
          count: { $sum: 1 },
        },
      },
    ]),
    Story.aggregate([
      { $match: { createdAt: { $gte: startDate } } },
      STORY_UNIQUE_VIEWS_STAGE,
      {
        $project: {
          bucket: { $dateToString: { format: dateFormat, date: "$createdAt" } },
          viewsCount: { $size: "$uniqueViewerIds" },
        },
      },
      {
        $group: {
          _id: "$bucket",
          createdCount: { $sum: 1 },
          viewsCount: { $sum: "$viewsCount" },
        },
      },
    ]),
  ]);

  const metricByBucket = new Map();
  for (const row of metricRows) {
    const key = row._id?.bucket;
    if (!key) continue;
    const entry = metricByBucket.get(key) || { created: 0, views: 0 };
    if (row._id.eventType === "story_created") entry.created += row.count;
    if (row._id.eventType === "story_view") entry.views += row.count;
    metricByBucket.set(key, entry);
  }

  const storyFallbackByBucket = new Map();
  for (const row of storyFallbackRows) {
    storyFallbackByBucket.set(row._id, {
      created: row.createdCount || 0,
      views: row.viewsCount || 0,
    });
  }

  const trends = [];
  for (let i = 0; i < bucketCount; i++) {
    const dt = new Date(startDate.getTime() + i * unitMs);
    const iso = dt.toISOString();
    const bucketKey = isHourly
      ? `${iso.slice(0, 10)} ${iso.slice(11, 13)}:00`
      : iso.slice(0, 10);
    const m = metricByBucket.get(bucketKey) || { created: 0, views: 0 };
    const f = storyFallbackByBucket.get(bucketKey) || { created: 0, views: 0 };
    trends.push({
      date: bucketKey,
      label: isHourly ? `${iso.slice(11, 13)}:00` : iso.slice(5, 10),
      storiesCreated: Math.max(m.created, f.created),
      storyViews: Math.max(m.views, f.views),
    });
  }

  return trends;
};

export const listActiveStories = asyncHandler(async (req, res) => {
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));
  const {
    mediaType = "",
    status = "active",
    search = "",
    sortBy = "createdAt",
    sortOrder = "desc",
    range = "7d",
  } = req.query;

  const now = new Date();
  const todayStart = new Date(now);
  todayStart.setUTCHours(0, 0, 0, 0);
  const weekStart = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
  const monthStart = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);

  const safeStatus = ["active", "expired", "all"].includes(status) ? status : "active";
  const safeSortBy = ["createdAt", "views", "expiresAt"].includes(sortBy) ? sortBy : "createdAt";
  const sortDir = sortOrder === "asc" ? 1 : -1;

  const filter = {};
  if (safeStatus === "active") {
    filter.expiresAt = { $gt: now };
  } else if (safeStatus === "expired") {
    filter.expiresAt = { $lte: now };
  }

  if (mediaType && ["image", "video", "text"].includes(mediaType)) {
    filter.mediaType = mediaType;
  }

  const trimmedSearch = typeof search === "string" ? search.trim() : "";
  if (trimmedSearch) {
    const safeRegex = new RegExp(escapeRegex(trimmedSearch), "i");
    const matchingUsers = await User.find({
      $or: [{ fullName: safeRegex }, { email: safeRegex }, { username: safeRegex }],
    })
      .select("_id")
      .limit(100)
      .lean();
    const userIds = matchingUsers.map((u) => u._id);

    const orClauses = [{ caption: safeRegex }, { textContent: safeRegex }];
    if (userIds.length > 0) {
      orClauses.push({ userId: { $in: userIds } });
    }
    if (isValidObjectId(trimmedSearch)) {
      orClauses.push({ _id: trimmedSearch });
    }
    filter.$or = orClauses;
  }

  // Fetch paginated story rows (supporting sortBy=views deterministically via aggregation)
  const listPromise =
    safeSortBy === "views"
      ? Story.aggregate([
          { $match: filter },
          {
            $addFields: {
              _computedViewsCount: {
                $size: {
                  $setUnion: [
                    {
                      $filter: {
                        input: {
                          $map: {
                            input: { $ifNull: ["$views", []] },
                            as: "v",
                            in: "$$v.userId",
                          },
                        },
                        as: "uid",
                        cond: {
                          $and: [{ $ne: ["$$uid", null] }, { $ne: ["$$uid", "$userId"] }],
                        },
                      },
                    },
                    [],
                  ],
                },
              },
            },
          },
          { $sort: { _computedViewsCount: sortDir, createdAt: -1 } },
          { $skip: (page - 1) * limit },
          { $limit: limit },
        ]).then((docs) =>
          Story.populate(docs, {
            path: "userId",
            select: "fullName email username avatar status",
          }),
        )
      : Story.find(filter)
          .sort({ [safeSortBy]: sortDir, createdAt: -1 })
          .skip((page - 1) * limit)
          .limit(limit)
          .populate("userId", "fullName email username avatar status")
          .lean();

  const [
    stories,
    total,
    activeAggStats,
    allDocsStats,
    expiredUnpurgedCount,
    distinctViewerAgg,
    metricAgg,
    topActiveDocs,
    leastActiveDocs,
    trends,
  ] = await Promise.all([
    listPromise,
    Story.countDocuments(filter),
    Story.aggregate([
      { $match: { expiresAt: { $gt: now } } },
      STORY_UNIQUE_VIEWS_STAGE,
      {
        $group: {
          _id: "$mediaType",
          count: { $sum: 1 },
          totalViews: { $sum: { $size: "$uniqueViewerIds" } },
          totalReactions: { $sum: "$reactionsCount" },
        },
      },
    ]),
    Story.aggregate([
      STORY_UNIQUE_VIEWS_STAGE,
      {
        $group: {
          _id: null,
          docCount: { $sum: 1 },
          docViews: { $sum: { $size: "$uniqueViewerIds" } },
          docsCreatedToday: {
            $sum: { $cond: [{ $gte: ["$createdAt", todayStart] }, 1, 0] },
          },
          viewsOnTodayStories: {
            $sum: {
              $cond: [{ $gte: ["$createdAt", todayStart] }, { $size: "$uniqueViewerIds" }, 0],
            },
          },
        },
      },
    ]),
    Story.countDocuments({ expiresAt: { $lte: now } }),
    Story.aggregate([
      STORY_UNIQUE_VIEWS_STAGE,
      { $unwind: "$uniqueViewerIds" },
      { $group: { _id: "$uniqueViewerIds" } },
      { $count: "distinctCount" },
    ]),
    StoryMetricEvent.aggregate([
      {
        $facet: {
          createdTotal: [{ $match: { eventType: "story_created" } }, { $count: "count" }],
          createdToday: [
            { $match: { eventType: "story_created", createdAt: { $gte: todayStart } } },
            { $count: "count" },
          ],
          viewsTotal: [{ $match: { eventType: "story_view" } }, { $count: "count" }],
          viewsToday: [
            { $match: { eventType: "story_view", createdAt: { $gte: todayStart } } },
            { $count: "count" },
          ],
          viewsWeek: [
            { $match: { eventType: "story_view", createdAt: { $gte: weekStart } } },
            { $count: "count" },
          ],
          viewsMonth: [
            { $match: { eventType: "story_view", createdAt: { $gte: monthStart } } },
            { $count: "count" },
          ],
          distinctViewers: [
            { $match: { eventType: "story_view", viewerHash: { $ne: null } } },
            { $group: { _id: "$viewerHash" } },
            { $count: "count" },
          ],
        },
      },
    ]),
    Story.aggregate([
      { $match: { expiresAt: { $gt: now } } },
      STORY_UNIQUE_VIEWS_STAGE,
      { $addFields: { viewsCount: { $size: "$uniqueViewerIds" } } },
      { $sort: { viewsCount: -1, createdAt: -1 } },
      { $limit: 5 },
    ]).then((docs) =>
      Story.populate(docs, { path: "userId", select: "fullName email username avatar" }),
    ),
    Story.aggregate([
      { $match: { expiresAt: { $gt: now } } },
      STORY_UNIQUE_VIEWS_STAGE,
      { $addFields: { viewsCount: { $size: "$uniqueViewerIds" } } },
      { $sort: { viewsCount: 1, createdAt: -1 } },
      { $limit: 5 },
    ]).then((docs) =>
      Story.populate(docs, { path: "userId", select: "fullName email username avatar" }),
    ),
    buildTrendBuckets(range, now),
  ]);

  const items = stories.map((s) => formatStoryItem(s, now));

  const activeTotals = activeAggStats.reduce(
    (acc, row) => {
      acc.totalActive += row.count;
      acc.activeViews += row.totalViews;
      acc.totalReactions += row.totalReactions;
      acc.byMediaType[row._id] = row.count;
      return acc;
    },
    { totalActive: 0, activeViews: 0, totalReactions: 0, byMediaType: {} },
  );

  const docsSummary = allDocsStats[0] || {
    docCount: 0,
    docViews: 0,
    docsCreatedToday: 0,
    viewsOnTodayStories: 0,
  };
  const metricFacet = metricAgg[0] || {};
  const mCreatedTotal = metricFacet.createdTotal?.[0]?.count || 0;
  const mCreatedToday = metricFacet.createdToday?.[0]?.count || 0;
  const mViewsTotal = metricFacet.viewsTotal?.[0]?.count || 0;
  const mViewsToday = metricFacet.viewsToday?.[0]?.count || 0;
  const mViewsWeek = metricFacet.viewsWeek?.[0]?.count || 0;
  const mViewsMonth = metricFacet.viewsMonth?.[0]?.count || 0;
  const mDistinctViewers = metricFacet.distinctViewers?.[0]?.count || 0;
  const docDistinctViewers = distinctViewerAgg[0]?.distinctCount || 0;

  const totalStories = Math.max(docsSummary.docCount, mCreatedTotal);
  const expiredStories = Math.max(expiredUnpurgedCount, totalStories - activeTotals.totalActive);
  const totalViews = Math.max(docsSummary.docViews, mViewsTotal);
  const uniqueViewers = Math.max(docDistinctViewers, mDistinctViewers);
  const storiesCreatedToday = Math.max(docsSummary.docsCreatedToday, mCreatedToday);
  const viewsToday = Math.max(mViewsToday, docsSummary.viewsOnTodayStories);
  const viewsWeek = Math.max(mViewsWeek, totalViews);
  const viewsMonth = Math.max(mViewsMonth, totalViews);
  const avgViewsPerStory =
    totalStories > 0 ? Number((totalViews / totalStories).toFixed(2)) : 0;

  const formatPerfRow = (doc) => {
    const owner = doc.userId
      ? {
          _id: String(doc.userId._id || doc.userId),
          fullName: doc.userId.fullName || "",
          username: doc.userId.username || "",
          email: doc.userId.email || "",
          avatar: doc.userId.avatar || null,
        }
      : null;
    return {
      id: String(doc._id),
      mediaType: doc.mediaType,
      caption: doc.caption || null,
      textContent: doc.textContent || null,
      owner,
      viewsCount: doc.viewsCount ?? dedupeStoryViews(doc.views, doc.userId?._id || doc.userId).length,
      reactionsCount: doc.reactionsCount ?? 0,
      createdAt: doc.createdAt,
      expiresAt: doc.expiresAt,
    };
  };

  return new ApiResponse(
    StatusCodes.OK,
    {
      summary: {
        totalStories,
        totalActive: activeTotals.totalActive,
        expiredStories,
        totalViews,
        activeViews: activeTotals.activeViews,
        uniqueViewers,
        totalReactions: activeTotals.totalReactions,
        storiesCreatedToday,
        viewsToday,
        viewsWeek,
        viewsMonth,
        avgViewsPerStory,
        byMediaType: activeTotals.byMediaType,
        ttlHours: 24,
        expiredNote:
          "Active stories expire after 24 hours via MongoDB TTL; cumulative metrics preserve aggregate counts without storing viewer identities.",
        privacyNote: "Individual viewer identities are excluded from admin views for user privacy.",
      },
      trends,
      performance: {
        topStories: topActiveDocs.map(formatPerfRow),
        leastViewedStories: leastActiveDocs.map(formatPerfRow),
      },
      items,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
      filters: {
        status: safeStatus,
        mediaType: mediaType || "all",
        search: trimmedSearch,
        sortBy: safeSortBy,
        sortOrder: sortDir === 1 ? "asc" : "desc",
        range: ["24h", "7d", "30d"].includes(range) ? range : "7d",
      },
    },
    "Stories telemetry fetched.",
  ).send(res);
});

export const getStoryDetails = asyncHandler(async (req, res) => {
  const { storyId } = req.params;
  if (!isValidObjectId(storyId)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid story ID.");
  }

  const story = await Story.findById(storyId)
    .populate("userId", "fullName email username avatar status")
    .lean();

  if (!story) {
    throw new ApiError(StatusCodes.NOT_FOUND, "Story not found or expired.");
  }

  const formatted = formatStoryItem(story, new Date());

  return new ApiResponse(
    StatusCodes.OK,
    {
      ...formatted,
      privacyNotice:
        "Viewer identities are private to the story owner and never exposed in admin inspection.",
    },
    "Story metadata fetched.",
  ).send(res);
});

export const listStoryAuditLogs = asyncHandler(async (req, res) => {
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));

  const query = {
    $or: [{ targetType: "story" }, { action: /^story\./ }],
  };

  const [logs, total] = await Promise.all([
    AdminAuditLog.find(query)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .populate("actorId", "fullName email username")
      .lean(),
    AdminAuditLog.countDocuments(query),
  ]);

  return new ApiResponse(
    StatusCodes.OK,
    {
      items: logs,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
    },
    "Story audit logs fetched.",
  ).send(res);
});

export const deleteStoryByAdmin = asyncHandler(async (req, res) => {
  const { storyId } = req.params;
  if (!isValidObjectId(storyId)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid story ID.");
  }

  const story = await Story.findById(storyId);
  if (!story) {
    throw new ApiError(StatusCodes.NOT_FOUND, "Story not found or already expired.");
  }

  const ownerId = String(story.userId);
  const publicId = story.mediaPublicId;
  const resourceType = story.mediaType === "video" ? "video" : "image";

  await Story.findByIdAndDelete(storyId);

  if (publicId && !publicId.startsWith("local_")) {
    await deleteFileToCloudinary(publicId, resourceType).catch(() => {});
  }

  io.emit("story:deleted", {
    storyId: String(storyId),
    userId: ownerId,
    removedByAdmin: true,
  });

  emitAdminEvent("admin:stories", "admin:story:deleted", {
    storyId: String(storyId),
    ownerId,
    removedByAdmin: true,
  });

  await recordAuditLog({
    req,
    action: "story.delete",
    targetType: "story",
    targetId: String(storyId),
    reason: req.body?.reason || "Story removed by moderation",
    metadata: { ownerId, mediaType: story.mediaType },
  });

  return new ApiResponse(
    StatusCodes.OK,
    { deletedStoryId: String(storyId) },
    "Story removed.",
  ).send(res);
});
