import { StatusCodes } from "http-status-codes";
import asyncHandler from "../../../middlewares/asyncHandler.middleware.js";
import ApiResponse from "../../../shared/responses/api-response.js";
import ApiError from "../../../shared/errors/api-error.js";
import Story from "../../stories/models/story.model.js";
import { deleteFileToCloudinary } from "../../../config/cloudinary.config.js";
import { recordAuditLog } from "../audit/services/admin-audit.service.js";
import { isValidObjectId } from "../../../shared/utils/object-id.util.js";
import { io } from "../../../infrastructure/socket/socket.js";

export const listActiveStories = asyncHandler(async (req, res) => {
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));
  const { mediaType = "" } = req.query;
  const now = new Date();

  const filter = { expiresAt: { $gt: now } };
  if (mediaType && ["image", "video", "text"].includes(mediaType)) {
    filter.mediaType = mediaType;
  }

  const [stories, total, aggStats] = await Promise.all([
    Story.find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .populate("userId", "fullName email username avatar status")
      .lean(),
    Story.countDocuments(filter),
    Story.aggregate([
      { $match: { expiresAt: { $gt: now } } },
      {
        $project: {
          mediaType: 1,
          viewsCount: { $size: { $ifNull: ["$viewers", []] } },
          reactionsCount: {
            $size: {
              $filter: {
                input: { $ifNull: ["$viewers", []] },
                as: "v",
                cond: { $ne: ["$$v.reaction", null] },
              },
            },
          },
        },
      },
      {
        $group: {
          _id: "$mediaType",
          count: { $sum: 1 },
          totalViews: { $sum: "$viewsCount" },
          totalReactions: { $sum: "$reactionsCount" },
        },
      },
    ]),
  ]);

  const items = stories.map((s) => {
    const viewers = Array.isArray(s.viewers) ? s.viewers : [];
    const reactionsCount = viewers.filter((v) => Boolean(v.reaction)).length;
    return {
      id: String(s._id),
      _id: s._id,
      userId: s.userId,
      mediaType: s.mediaType,
      mediaUrl: s.mediaUrl || null,
      thumbnailUrl: s.thumbnailUrl || null,
      textContent: s.textContent || null,
      caption: s.caption || null,
      privacy: s.privacy,
      viewsCount: viewers.length,
      reactionsCount,
      expiresAt: s.expiresAt,
      createdAt: s.createdAt,
    };
  });

  const totals = aggStats.reduce(
    (acc, row) => {
      acc.totalActive += row.count;
      acc.totalViews += row.totalViews;
      acc.totalReactions += row.totalReactions;
      acc.byMediaType[row._id] = row.count;
      return acc;
    },
    { totalActive: 0, totalViews: 0, totalReactions: 0, byMediaType: {} },
  );

  return new ApiResponse(
    StatusCodes.OK,
    {
      summary: {
        ...totals,
        ttlHours: 24,
        expiredNote: "MongoDB TTL index automatically purges expired stories after 24 hours.",
      },
      items,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
    },
    "Active stories fetched.",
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

  if (publicId) {
    await deleteFileToCloudinary(publicId, resourceType).catch(() => {});
  }

  io.to(ownerId).emit("story:deleted", {
    storyId: String(storyId),
    userId: ownerId,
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
