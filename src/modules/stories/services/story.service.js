import crypto from "crypto";
import fs from "fs/promises";
import path from "path";
import { StatusCodes } from "http-status-codes";
import Story from "../models/story.model.js";
import StoryMetricEvent from "../models/story-metric-event.model.js";
import User from "../../users/models/users.model.js";
import Contact from "../../contacts/models/contact.model.js";
import { canUserViewStory } from "./story-privacy.service.js";
import messageSendService from "../../messaging/services/sending/message-send.service.js";
import { uploadFileToCloudinary, deleteFileToCloudinary } from "../../../config/cloudinary.config.js";
import {
  STORY_ALLOWED_PRIVACY,
  STORY_MAX_CAPTION_LENGTH,
  STORY_MAX_TEXT_LENGTH,
  getStoryDefaultTtlMs,
} from "../constants/story.constants.js";
import {
  deriveVideoThumbnailUrl,
  inspectAndValidateStoryMedia,
  resolveValidatedStoryDuration,
} from "../utils/story-media.util.js";
import { io } from "../../../infrastructure/socket/socket.js";
import { onlineUsers } from "../../../infrastructure/socket/socket-state.js";
import { emitAdminEvent } from "../../admin/socket/admin.socket.js";
import ApiError from "../../../shared/errors/api-error.js";
import { trackActivity } from "../../badges/services/achievement-engine.service.js";
import * as notificationService from "../../notifications/services/notification.service.js";
import {
  NOTIFICATION_TYPES,
  NOTIFICATION_CATEGORIES,
} from "../../notifications/models/notification.model.js";

const hashViewerId = (viewerId) =>
  crypto.createHash("sha256").update(String(viewerId)).digest("hex");

const getDeduplicatedViews = (views = [], ownerId = null) => {
  const ownerIdStr = ownerId ? String(ownerId) : null;
  const byViewer = new Map();
  for (const entry of views || []) {
    if (!entry) continue;
    const rawUser = entry.userId?._id || entry.userId;
    if (!rawUser) continue;
    const viewerStr = String(rawUser);
    if (ownerIdStr && viewerStr === ownerIdStr) continue;
    const prev = byViewer.get(viewerStr);
    if (!prev) {
      byViewer.set(viewerStr, entry);
      continue;
    }
    const prevTime = new Date(prev.viewedAt || 0).getTime();
    const curTime = new Date(entry.viewedAt || 0).getTime();
    byViewer.set(viewerStr, {
      ...prev,
      ...entry,
      reaction: entry.reaction || prev.reaction || null,
      reactedAt: entry.reactedAt || prev.reactedAt || null,
      viewedAt: curTime >= prevTime ? entry.viewedAt : prev.viewedAt,
    });
  }
  return Array.from(byViewer.values());
};

const recordStoryMetric = async (payload) => {
  try {
    await StoryMetricEvent.create(payload);
  } catch (err) {
    if (err?.code !== 11000) {
      console.error("[story] metric event failed:", err?.message || err);
    }
  }
};

const sanitizeUser = (user) => {
  if (!user) return null;
  return {
    _id: String(user._id || user.id),
    fullName: user.fullName || "",
    username: user.username || "",
    avatar:
      user.avatar?.url ||
      (typeof user.avatar === "string" ? user.avatar : "") ||
      user.profilePic ||
      "",
  };
};

/**
 * Create a new 24-hour Story.
 */
export const createStory = async ({
  userId,
  mediaType = "text",
  file,
  textContent = "",
  caption = "",
  textAlignment = "center",
  textSize = "lg",
  overlays = [],
  background,
  privacy = "contacts",
  allowedViewers = [],
  excludedViewers = [],
  duration = 5,
}) => {
  if (!userId) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "User ID is required.");
  }

  if (!STORY_ALLOWED_PRIVACY.includes(privacy)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid story privacy setting.");
  }

  const trimmedCaption = String(caption || "").trim();
  if (trimmedCaption.length > STORY_MAX_CAPTION_LENGTH) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      `Caption cannot exceed ${STORY_MAX_CAPTION_LENGTH} characters.`,
    );
  }

  const trimmedText = String(textContent || "").trim();
  if (trimmedText.length > STORY_MAX_TEXT_LENGTH) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      `Text content cannot exceed ${STORY_MAX_TEXT_LENGTH} characters.`,
    );
  }

  let parsedAllowed = [];
  if (allowedViewers) {
    try {
      parsedAllowed = typeof allowedViewers === "string" ? JSON.parse(allowedViewers) : allowedViewers;
    } catch (_e) {
      throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid allowedViewers format.");
    }
  }
  if (!Array.isArray(parsedAllowed)) parsedAllowed = [];

  let parsedExcluded = [];
  if (excludedViewers) {
    try {
      parsedExcluded = typeof excludedViewers === "string" ? JSON.parse(excludedViewers) : excludedViewers;
    } catch (_e) {
      throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid excludedViewers format.");
    }
  }
  if (!Array.isArray(parsedExcluded)) parsedExcluded = [];

  let parsedOverlays = [];
  if (overlays) {
    try {
      parsedOverlays = typeof overlays === "string" ? JSON.parse(overlays) : overlays;
    } catch (_e) {
      parsedOverlays = [];
    }
  }
  if (!Array.isArray(parsedOverlays)) parsedOverlays = [];

  let parsedBackground = {
    type: "gradient",
    value: "linear-gradient(135deg, #6366f1 0%, #a855f7 50%, #ec4899 100%)",
    textColor: "#FFFFFF",
    font: "sans",
  };

  if (background) {
    try {
      const bgObj = typeof background === "string" ? JSON.parse(background) : background;
      parsedBackground = {
        type: bgObj.type || parsedBackground.type,
        value: bgObj.value || parsedBackground.value,
        textColor: bgObj.textColor || parsedBackground.textColor,
        font: bgObj.font || parsedBackground.font,
      };
    } catch (_e) {
      // Keep defaults
    }
  }

  let finalMediaType = mediaType;
  let mediaUrl = "";
  let thumbnailUrl = "";
  let mediaPublicId = "";
  let mimeType = "";
  let fileSize = 0;
  let finalDuration = Number(duration) || 5;

  if (file) {
    let inspected;
    try {
      inspected = await inspectAndValidateStoryMedia(file, mediaType, duration);
    } catch (err) {
      await fs.unlink(file.path).catch(() => {});
      throw err;
    }

    finalMediaType = inspected.mediaType;
    mimeType = inspected.mimeType;
    fileSize = inspected.fileSize;
    finalDuration = inspected.duration;

    const uploadOptions =
      finalMediaType === "video"
        ? {
            resource_type: "video",
            folder: "chatty/stories/videos",
            eager: [
              {
                format: "jpg",
                transformation: [{ width: 720, crop: "limit" }, { start_offset: "0" }],
              },
            ],
            eager_async: false,
            throwOnError: true,
          }
        : {
            resource_type: "image",
            folder: "chatty/stories/images",
            throwOnError: true,
          };

    let uploadRes = null;
    try {
      uploadRes = await uploadFileToCloudinary(file.path, uploadOptions);
    } catch (uploadErr) {
      throw new ApiError(
        StatusCodes.BAD_GATEWAY,
        uploadErr?.message || "Failed to upload story media.",
      );
    }

    if (!uploadRes?.secure_url) {
      throw new ApiError(
        StatusCodes.BAD_GATEWAY,
        "Media storage did not return a valid URL.",
      );
    }

    mediaUrl = uploadRes.secure_url;
    mediaPublicId = uploadRes.public_id || "";

    try {
      finalDuration = resolveValidatedStoryDuration({
        mediaType: finalMediaType,
        inspectedDuration: inspected.inspectedDuration,
        uploadDuration: uploadRes.duration,
        clientDuration: duration,
      });
    } catch (durErr) {
      if (mediaPublicId) {
        await deleteFileToCloudinary(
          mediaPublicId,
          finalMediaType === "video" ? "video" : "image",
        ).catch(() => {});
      }
      throw durErr;
    }

    if (finalMediaType === "video") {
      thumbnailUrl = deriveVideoThumbnailUrl({
        uploadResult: uploadRes,
        mediaUrl,
        publicId: mediaPublicId,
      });
    }
  } else if (finalMediaType === "text") {
    if (!trimmedText) {
      throw new ApiError(StatusCodes.BAD_REQUEST, "Text story content cannot be empty.");
    }
    finalDuration = resolveValidatedStoryDuration({
      mediaType: "text",
      clientDuration: duration,
    });
  } else {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      "Media file is required for image or video stories.",
    );
  }

  const expiresAt = new Date(Date.now() + getStoryDefaultTtlMs());

  let story;
  try {
    story = await Story.create({
      userId,
      mediaType: finalMediaType,
      mediaUrl,
      thumbnailUrl,
      mediaPublicId,
      mimeType,
      fileSize,
      duration: finalDuration,
      textContent: trimmedText,
      caption: trimmedCaption,
      textAlignment: ["left", "center", "right"].includes(textAlignment)
        ? textAlignment
        : "center",
      textSize: ["sm", "md", "lg", "xl"].includes(textSize) ? textSize : "lg",
      overlays: parsedOverlays,
      background: parsedBackground,
      privacy,
      allowedViewers: parsedAllowed,
      excludedViewers: parsedExcluded,
      expiresAt,
    });
  } catch (dbErr) {
    if (mediaPublicId && !mediaPublicId.startsWith("local_")) {
      await deleteFileToCloudinary(
        mediaPublicId,
        finalMediaType === "video" ? "video" : "image",
      ).catch(() => {});
    }
    throw dbErr;
  }

  // Track gamification activity asynchronously
  trackActivity(userId, "stories_published", 1);

  // Record aggregate non-PII story creation metric and notify admin channel
  recordStoryMetric({
    eventType: "story_created",
    storyId: story._id,
    ownerId: userId,
    mediaType: finalMediaType,
    dedupKey: `created:${story._id}`,
  });
  emitAdminEvent("admin:stories", "admin:story:created", {
    storyId: String(story._id),
    ownerId: String(userId),
    mediaType: finalMediaType,
  });

  const populatedStory = await Story.findById(story._id).populate(
    "userId",
    "fullName username avatar profilePic"
  );

  // Broadcast real-time event to socket (privacy-aware delivery)
  try {
    const storyData = {
      ...populatedStory.toObject(),
      userId: sanitizeUser(populatedStory.userId),
    };

    // Always emit to story owner's socket room
    io.to(String(userId)).emit("story:new", storyData);

    const [currentUser, blockers] = await Promise.all([
      User.findById(userId).select("blockedUsers").lean(),
      User.find({ blockedUsers: userId }).select("_id").lean(),
    ]);
    const blockedIds = new Set([
      ...(currentUser?.blockedUsers || []).map(String),
      ...blockers.map((b) => String(b._id)),
    ]);

    if (privacy === "everyone") {
      for (const viewerIdStr of onlineUsers.keys()) {
        if (viewerIdStr !== String(userId) && !blockedIds.has(viewerIdStr)) {
          io.to(viewerIdStr).emit("story:new", storyData);
        }
      }
    } else if (privacy === "contacts") {
      const contacts = await Contact.find({ ownerId: userId }).select("contactId");
      for (const c of contacts) {
        const contactIdStr = String(c.contactId);
        if (!blockedIds.has(contactIdStr)) {
          io.to(contactIdStr).emit("story:new", storyData);
        }
      }
    } else if (privacy === "custom") {
      for (const viewerId of parsedAllowed) {
        const viewerIdStr = String(viewerId);
        if (!blockedIds.has(viewerIdStr)) {
          io.to(viewerIdStr).emit("story:new", storyData);
        }
      }
    } else if (privacy === "excluded") {
      const excludedSet = new Set(parsedExcluded.map(String));
      const contacts = await Contact.find({ ownerId: userId }).select("contactId");
      for (const c of contacts) {
        const contactIdStr = String(c.contactId);
        if (!excludedSet.has(contactIdStr) && !blockedIds.has(contactIdStr)) {
          io.to(contactIdStr).emit("story:new", storyData);
        }
      }
    }

    // Notify favorite contacts who opted into story notifications (respecting visibility)
    let visibleContactIds = null;
    if (privacy === "contacts" || privacy === "excluded") {
      const contacts = await Contact.find({ ownerId: userId }).select("contactId").lean();
      visibleContactIds = new Set(contacts.map((c) => String(c.contactId)));
    }
    const excludedSet = new Set((parsedExcluded || []).map(String));
    const allowedSet = new Set((parsedAllowed || []).map(String));
    const canViewThisStory = (targetId) => {
      const tid = String(targetId);
      if (!tid || tid === String(userId) || blockedIds.has(tid)) return false;
      if (privacy === "everyone") return true;
      if (privacy === "custom") return allowedSet.has(tid);
      if (privacy === "excluded") {
        return Boolean(visibleContactIds?.has(tid)) && !excludedSet.has(tid);
      }
      if (privacy === "contacts") return Boolean(visibleContactIds?.has(tid));
      return false;
    };

    const creatorName =
      populatedStory.userId?.fullName ||
      populatedStory.userId?.username ||
      "A contact";

    User.find({
      favoriteUsers: userId,
      "notificationPreferences.storiesFavorites": { $ne: false },
    })
      .select("_id")
      .lean()
      .then((favUsers) => {
        for (const fav of favUsers || []) {
          const fid = String(fav._id);
          if (canViewThisStory(fid)) {
            notificationService
              .dispatchNotification({
                recipientId: fid,
                senderId: String(userId),
                category: NOTIFICATION_CATEGORIES.STORY,
                type: NOTIFICATION_TYPES.STORY_FAVORITE_POSTED,
                title: "New Story",
                body: `${creatorName} shared a new story`,
                data: { storyId: String(story._id) },
                dedupKey: `story_fav_${story._id}_${fid}`,
              })
              .catch(() => {});
          }
        }
      })
      .catch(() => {});

    // Story @username mentions (only notify users permitted by story privacy settings)
    const mentionText = `${trimmedText || ""} ${trimmedCaption || ""}`;
    const mentionMatches = Array.from(
      new Set(
        Array.from(mentionText.matchAll(/@([a-zA-Z0-9_]{2,30})/g)).map((m) =>
          m[1].toLowerCase(),
        ),
      ),
    ).slice(0, 15);
    if (mentionMatches.length > 0) {
      User.find({ username: { $in: mentionMatches } })
        .select("_id username")
        .lean()
        .then((mentionedUsers) => {
          for (const mu of mentionedUsers || []) {
            const mid = String(mu._id);
            if (canViewThisStory(mid)) {
              notificationService
                .dispatchNotification({
                  recipientId: mid,
                  senderId: String(userId),
                  category: NOTIFICATION_CATEGORIES.STORY,
                  type: NOTIFICATION_TYPES.STORY_MENTION,
                  title: "Mentioned in a story",
                  body: `${creatorName} mentioned you in their story`,
                  data: { storyId: String(story._id), senderId: String(userId) },
                  dedupKey: `story_mention_${story._id}_${mid}`,
                })
                .catch(() => {});
            }
          }
        })
        .catch(() => {});
    }
  } catch (sockErr) {
    console.error("[story] socket emit story:new failed:", sockErr?.message || sockErr);
  }

  return populatedStory;
};

/**
 * Get active stories grouped by user for the viewer's feed.
 */
export const getStoryFeed = async (viewerId) => {
  const now = new Date();

  // Find active stories (expiresAt > now)
  const activeStories = await Story.find({
    expiresAt: { $gt: now },
  })
    .populate("userId", "fullName username avatar profilePic")
    .sort({ createdAt: 1 })
    .lean();

  // Filter stories the viewer is authorized to see
  const authorizedStories = [];
  for (const story of activeStories) {
    const canView = await canUserViewStory(story, viewerId);
    if (canView) {
      authorizedStories.push(story);
    }
  }

  // Group stories by user
  const userMap = new Map();

  for (const story of authorizedStories) {
    const ownerId = String(story.userId?._id || story.userId);
    const isOwner = ownerId === String(viewerId);
    const dedupedViews = getDeduplicatedViews(story.views, ownerId);
    const hasViewed = isOwner
      ? true
      : dedupedViews.some((v) => String(v.userId?._id || v.userId) === String(viewerId));
    const { views: _omittedViews, ...safeStory } = story;

    if (!userMap.has(ownerId)) {
      userMap.set(ownerId, {
        user: sanitizeUser(story.userId),
        isSelf: isOwner,
        stories: [],
        hasUnseen: false,
        latestStoryAt: story.createdAt,
      });
    }

    const group = userMap.get(ownerId);
    group.stories.push({
      ...safeStory,
      userId: sanitizeUser(story.userId),
      hasViewed,
      viewCount: isOwner ? dedupedViews.length : undefined,
      uniqueViewers: isOwner ? dedupedViews.length : undefined,
    });

    if (!hasViewed && !isOwner) {
      group.hasUnseen = true;
    }

    if (new Date(story.createdAt) > new Date(group.latestStoryAt)) {
      group.latestStoryAt = story.createdAt;
    }
  }

  const feedGroups = Array.from(userMap.values());

  // Sort feed:
  // 1. Own user first (if exists)
  // 2. Contacts with unseen stories (sorted by latestStoryAt desc)
  // 3. Contacts with fully seen stories (sorted by latestStoryAt desc)
  feedGroups.sort((a, b) => {
    if (a.isSelf) return -1;
    if (b.isSelf) return 1;
    if (a.hasUnseen && !b.hasUnseen) return -1;
    if (!a.hasUnseen && b.hasUnseen) return 1;
    return new Date(b.latestStoryAt).getTime() - new Date(a.latestStoryAt).getTime();
  });

  return feedGroups;
};

/**
 * Get active stories of a specific user.
 */
export const getUserStories = async (targetUserId, viewerId) => {
  const now = new Date();
  const stories = await Story.find({
    userId: targetUserId,
    expiresAt: { $gt: now },
  })
    .populate("userId", "fullName username avatar profilePic")
    .sort({ createdAt: 1 })
    .lean();

  const authorized = [];
  for (const story of stories) {
    const canView = await canUserViewStory(story, viewerId);
    if (canView) {
      const ownerId = String(story.userId?._id || story.userId);
      const isOwner = ownerId === String(viewerId);
      const dedupedViews = getDeduplicatedViews(story.views, ownerId);
      const hasViewed = isOwner
        ? true
        : dedupedViews.some((v) => String(v.userId?._id || v.userId) === String(viewerId));
      const { views: _omittedViews, ...safeStory } = story;
      authorized.push({
        ...safeStory,
        userId: sanitizeUser(story.userId),
        hasViewed,
        viewCount: isOwner ? dedupedViews.length : undefined,
        uniqueViewers: isOwner ? dedupedViews.length : undefined,
      });
    }
  }

  return authorized;
};

/**
 * Record a story view uniquely with atomic race-condition protection.
 */
export const recordStoryView = async (storyId, viewerId) => {
  const now = new Date();
  const story = await Story.findOne({
    _id: storyId,
    expiresAt: { $gt: now },
  }).lean();

  if (!story) {
    throw new ApiError(StatusCodes.NOT_FOUND, "Story not found or expired.");
  }

  const canView = await canUserViewStory(story, viewerId);
  if (!canView) {
    throw new ApiError(StatusCodes.FORBIDDEN, "You are not authorized to view this story.");
  }

  const ownerIdStr = String(story.userId);
  const viewerIdStr = String(viewerId);
  const existingDeduped = getDeduplicatedViews(story.views, ownerIdStr);

  // Story owner viewing their own story never increments viewer count or enters views list
  if (ownerIdStr === viewerIdStr) {
    return {
      success: true,
      alreadyViewed: true,
      isOwner: true,
      viewCount: existingDeduped.length,
      uniqueViewers: existingDeduped.length,
    };
  }

  const alreadyViewed = existingDeduped.some(
    (v) => String(v.userId?._id || v.userId) === viewerIdStr
  );
  if (alreadyViewed) {
    return {
      success: true,
      alreadyViewed: true,
      viewCount: existingDeduped.length,
      uniqueViewers: existingDeduped.length,
    };
  }

  const viewedAt = new Date();

  // Atomic conditional push so concurrent requests never create duplicate viewer entries
  const updatedStory = await Story.findOneAndUpdate(
    {
      _id: storyId,
      expiresAt: { $gt: now },
      "views.userId": { $ne: viewerId },
    },
    {
      $push: { views: { userId: viewerId, viewedAt } },
      $inc: { viewCount: 1 },
    },
    { new: true }
  ).lean();

  if (!updatedStory) {
    const latestStory = await Story.findById(storyId).select("views viewCount").lean();
    const latestCount = getDeduplicatedViews(latestStory?.views, ownerIdStr).length;
    return {
      success: true,
      alreadyViewed: true,
      viewCount: latestCount,
      uniqueViewers: latestCount,
    };
  }

  const uniqueCount = getDeduplicatedViews(updatedStory.views, ownerIdStr).length;
  if (updatedStory.viewCount !== uniqueCount) {
    await Story.updateOne({ _id: storyId }, { $set: { viewCount: uniqueCount } });
  }
  trackActivity(story.userId, "story_views_received", 1);

  // Record aggregate non-PII view metric for historical Super Admin analytics
  recordStoryMetric({
    eventType: "story_view",
    storyId: story._id,
    ownerId: story.userId,
    mediaType: story.mediaType,
    viewerHash: hashViewerId(viewerIdStr),
    dedupKey: `view:${story._id}:${viewerIdStr}`,
  });

  // Real-time socket notification to story owner + privacy-safe admin telemetry
  try {
    const viewerUser = await User.findById(viewerId).select("fullName username avatar profilePic");
    io.to(ownerIdStr).emit("story:viewed", {
      storyId: String(storyId),
      viewer: sanitizeUser(viewerUser),
      viewedAt,
      viewCount: uniqueCount,
      uniqueViewers: uniqueCount,
    });
    emitAdminEvent("admin:stories", "admin:story:viewed", {
      storyId: String(storyId),
      ownerId: ownerIdStr,
      mediaType: story.mediaType,
      viewCount: uniqueCount,
    });
  } catch (err) {
    console.error("[story] emit story:viewed failed:", err?.message || err);
  }

  return {
    success: true,
    alreadyViewed: false,
    viewCount: uniqueCount,
    uniqueViewers: uniqueCount,
  };
};

/**
 * React to a story with an emoji.
 */
export const reactToStory = async (storyId, viewerId, emoji) => {
  if (!emoji || typeof emoji !== "string") {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Reaction emoji is required.");
  }

  const now = new Date();
  const story = await Story.findOne({
    _id: storyId,
    expiresAt: { $gt: now },
  });

  if (!story) {
    throw new ApiError(StatusCodes.NOT_FOUND, "Story not found or expired.");
  }

  const canView = await canUserViewStory(story, viewerId);
  if (!canView) {
    throw new ApiError(StatusCodes.FORBIDDEN, "You are not authorized to react to this story.");
  }

  const ownerIdStr = String(story.userId);
  const viewerIdStr = String(viewerId);
  const reactedAt = new Date();
  let uniqueCount = getDeduplicatedViews(story.views, ownerIdStr).length;

  if (ownerIdStr !== viewerIdStr) {
    // Ensure a unique view record exists atomically first, then attach the reaction atomically
    await Story.findOneAndUpdate(
      {
        _id: storyId,
        expiresAt: { $gt: now },
        "views.userId": { $ne: viewerId },
      },
      {
        $push: {
          views: {
            userId: viewerId,
            viewedAt: reactedAt,
            reaction: emoji,
            reactedAt,
          },
        },
        $inc: { viewCount: 1 },
      },
      { new: true }
    );

    const updatedAfterReact = await Story.findOneAndUpdate(
      {
        _id: storyId,
        expiresAt: { $gt: now },
        "views.userId": viewerId,
      },
      {
        $set: {
          "views.$.reaction": emoji,
          "views.$.reactedAt": reactedAt,
        },
      },
      { new: true }
    ).lean();

    if (updatedAfterReact) {
      uniqueCount = getDeduplicatedViews(updatedAfterReact.views, ownerIdStr).length;
      if (updatedAfterReact.viewCount !== uniqueCount) {
        await Story.updateOne({ _id: storyId }, { $set: { viewCount: uniqueCount } });
      }
      recordStoryMetric({
        eventType: "story_view",
        storyId: story._id,
        ownerId: story.userId,
        mediaType: story.mediaType,
        viewerHash: hashViewerId(viewerIdStr),
        dedupKey: `view:${story._id}:${viewerIdStr}`,
      });
    }
  }

  // Real-time socket notification to story owner
  try {
    const viewerUser = await User.findById(viewerId).select("fullName username avatar profilePic");
    io.to(ownerIdStr).emit("story:reaction", {
      storyId: String(storyId),
      viewer: sanitizeUser(viewerUser),
      emoji,
      reactedAt,
      viewCount: uniqueCount,
      uniqueViewers: uniqueCount,
    });

    if (ownerIdStr !== viewerIdStr) {
      const viewerName =
        viewerUser?.fullName || viewerUser?.username || "Someone";
      notificationService
        .dispatchNotification({
          recipientId: ownerIdStr,
          senderId: viewerIdStr,
          category: NOTIFICATION_CATEGORIES.STORY,
          type: NOTIFICATION_TYPES.STORY_REACTION,
          title: "Story Reaction",
          body: `${viewerName} reacted ${emoji} to your story`,
          data: {
            storyId: String(storyId),
            emoji,
          },
        })
        .catch(() => {});
    }
  } catch (err) {
    console.error("[story] emit story:reaction failed:", err?.message || err);
  }

  return { success: true, emoji, storyId };
};

/**
 * Reply to a story. Directly integrates into the 1:1 chat conversation with story owner!
 */
export const replyToStory = async (storyId, senderId, text) => {
  if (!text || !text.trim()) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Reply message cannot be empty.");
  }

  const now = new Date();
  const story = await Story.findOne({
    _id: storyId,
    expiresAt: { $gt: now },
  });

  if (!story) {
    throw new ApiError(StatusCodes.NOT_FOUND, "Story not found or expired.");
  }

  const canView = await canUserViewStory(story, senderId);
  if (!canView) {
    throw new ApiError(StatusCodes.FORBIDDEN, "You are not authorized to reply to this story.");
  }

  const ownerId = story.userId;

  if (String(ownerId) === String(senderId)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "You cannot reply to your own story.");
  }

  const storyReplyPayload = {
    storyId: story._id,
    storyOwnerId: ownerId,
    storyMediaType: story.mediaType,
    storyPreviewUrl:
      story.mediaType === "video"
        ? story.thumbnailUrl || story.mediaUrl || ""
        : story.mediaUrl || story.thumbnailUrl || "",
    storyCaption: story.caption || "",
    storyTextContent: story.textContent || "",
  };

  // Send message through regular 1:1 DM messaging engine
  const result = await messageSendService.sendMessage(
    senderId,
    ownerId,
    {
      text: text.trim(),
      storyReply: storyReplyPayload,
      messageType: "story_reply",
    }
  );

  // Also record a view if not already recorded
  await recordStoryView(storyId, senderId).catch(() => {});

  return result;
};

/**
 * Delete a story (owner only). Cleans up Cloudinary asset if present.
 */
export const deleteStory = async (storyId, userId) => {
  const story = await Story.findById(storyId);

  if (!story) {
    throw new ApiError(StatusCodes.NOT_FOUND, "Story not found.");
  }

  if (String(story.userId) !== String(userId)) {
    throw new ApiError(StatusCodes.FORBIDDEN, "You can only delete your own stories.");
  }

  // Clean up Cloudinary asset if available
  if (story.mediaPublicId && !story.mediaPublicId.startsWith("local_")) {
    try {
      await deleteFileToCloudinary(
        story.mediaPublicId,
        story.mediaType === "video" ? "video" : "image"
      );
    } catch (err) {
      console.error("[story] failed to delete asset from Cloudinary:", err?.message || err);
    }
  }

  await Story.findByIdAndDelete(storyId);

  // Emit real-time deletion event
  try {
    io.emit("story:deleted", {
      storyId: String(storyId),
      userId: String(userId),
    });
    emitAdminEvent("admin:stories", "admin:story:deleted", {
      storyId: String(storyId),
      ownerId: String(userId),
      deletedBy: String(userId),
    });
  } catch (sockErr) {
    console.error("[story] emit story:deleted failed:", sockErr?.message || sockErr);
  }

  return { success: true, message: "Story deleted successfully." };
};

/**
 * Clean up expired stories and destroy their Cloudinary image/video assets.
 */
export const cleanupExpiredStories = async ({ batchSize = 100 } = {}) => {
  const now = new Date();
  const expiredStories = await Story.find({ expiresAt: { $lte: now } })
    .select("_id mediaType mediaPublicId")
    .limit(batchSize)
    .lean();

  if (!expiredStories.length) {
    return { deletedCount: 0, assetsDeleted: 0 };
  }

  let assetsDeleted = 0;
  for (const st of expiredStories) {
    if (st.mediaPublicId && !st.mediaPublicId.startsWith("local_")) {
      const resourceType = st.mediaType === "video" ? "video" : "image";
      try {
        await deleteFileToCloudinary(st.mediaPublicId, resourceType);
        assetsDeleted += 1;
      } catch (err) {
        console.error(
          "[story-cleanup] Cloudinary destroy failed:",
          err?.message || err,
        );
      }
    }
  }

  const ids = expiredStories.map((s) => s._id);
  const delRes = await Story.deleteMany({ _id: { $in: ids } });
  return {
    deletedCount: delRes?.deletedCount || ids.length,
    assetsDeleted,
  };
};

/**
 * Get viewers list for a story (story owner only) with pagination.
 */
export const getStoryViewers = async (
  storyId,
  userId,
  { page = 1, limit = 50 } = {}
) => {
  const story = await Story.findById(storyId).populate(
    "views.userId",
    "fullName username avatar profilePic"
  );

  if (!story) {
    throw new ApiError(StatusCodes.NOT_FOUND, "Story not found.");
  }

  if (String(story.userId) !== String(userId)) {
    throw new ApiError(
      StatusCodes.FORBIDDEN,
      "Only the story owner can view the viewers list."
    );
  }

  const dedupedViews = getDeduplicatedViews(story.views || [], story.userId);
  const viewers = dedupedViews.map((v) => ({
    user: sanitizeUser(v.userId),
    viewedAt: v.viewedAt,
    reaction: v.reaction || null,
    reactedAt: v.reactedAt || null,
  }));

  // Sort newest viewers first deterministically
  viewers.sort((a, b) => new Date(b.viewedAt || 0).getTime() - new Date(a.viewedAt || 0).getTime());

  const numPage = Math.max(1, parseInt(page, 10) || 1);
  const numLimit = Math.max(1, parseInt(limit, 10) || 50);
  const startIndex = (numPage - 1) * numLimit;
  const paginatedViewers = viewers.slice(startIndex, startIndex + numLimit);

  return {
    storyId: String(story._id),
    totalViews: viewers.length,
    uniqueViewers: viewers.length,
    page: numPage,
    limit: numLimit,
    hasMore: viewers.length > startIndex + numLimit,
    viewers: paginatedViewers,
  };
};

/**
 * Get current user's active stories with remaining lifetime and analytics.
 */
export const getMyStories = async (userId) => {
  const now = new Date();
  const stories = await Story.find({
    userId,
    expiresAt: { $gt: now },
  })
    .sort({ createdAt: -1 })
    .lean();

  return stories.map((story) => {
    const remainingMs = Math.max(0, new Date(story.expiresAt).getTime() - Date.now());
    const remainingHours = Math.floor(remainingMs / (1000 * 60 * 60));
    const remainingMinutes = Math.floor((remainingMs % (1000 * 60 * 60)) / (1000 * 60));

    const dedupedViews = getDeduplicatedViews(story.views || [], userId);

    // Calculate reaction breakdown from deduplicated viewers
    const reactionCounts = {};
    for (const v of dedupedViews) {
      if (v.reaction) {
        reactionCounts[v.reaction] = (reactionCounts[v.reaction] || 0) + 1;
      }
    }

    const { views: _omittedViews, ...safeStory } = story;

    return {
      ...safeStory,
      viewCount: dedupedViews.length,
      uniqueViewers: dedupedViews.length,
      reactionCounts,
      remainingMs,
      remainingFormatted: `${remainingHours}h ${remainingMinutes}m`,
    };
  });
};

const storyService = {
  createStory,
  getStoryFeed,
  getUserStories,
  getMyStories,
  recordStoryView,
  reactToStory,
  replyToStory,
  deleteStory,
  getStoryViewers,
  cleanupExpiredStories,
};

export default storyService;
