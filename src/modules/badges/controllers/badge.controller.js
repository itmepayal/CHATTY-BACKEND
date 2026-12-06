import { StatusCodes } from "http-status-codes";
import asyncHandler from "../../../middlewares/asyncHandler.middleware.js";
import * as achievementService from "../services/achievement-engine.service.js";
import * as badgeAdminService from "../services/badge-admin.service.js";
import Badge, { BADGE_STATUSES } from "../models/badge.model.js";
import User from "../../users/models/users.model.js";
import { isValidObjectId } from "../../../shared/utils/object-id.util.js";

// ==========================================
// Public / Authenticated User Endpoints
// ==========================================

export const getBadgesCatalog = async (req, res) => {
  try {
    const badges = await Badge.find({
      isActive: true,
      isDeleted: { $ne: true },
      visibility: { $ne: "hidden" },
      $or: [{ status: BADGE_STATUSES.ACTIVE }, { status: { $exists: false } }],
    })
      .sort({ order: 1 })
      .lean();
    const categories = [...new Set(badges.map((b) => b.category))];
    return res.status(StatusCodes.OK).json({
      success: true,
      data: {
        badges,
        categories,
      },
    });
  } catch (error) {
    return res.status(StatusCodes.INTERNAL_SERVER_ERROR).json({
      success: false,
      message: error?.message || "Failed to fetch badges catalog",
    });
  }
};

export const getBadgeDetails = async (req, res) => {
  try {
    const { badgeId } = req.params;
    const badge = await Badge.findOne({
      $or: [
        { _id: isValidObjectId(badgeId) ? badgeId : null },
        { slug: String(badgeId).toLowerCase() },
      ],
      isActive: true,
      isDeleted: { $ne: true },
    }).lean();

    if (!badge) {
      return res
        .status(StatusCodes.NOT_FOUND)
        .json({ success: false, message: "Badge not found" });
    }

    return res.status(StatusCodes.OK).json({ success: true, data: badge });
  } catch (error) {
    return res.status(StatusCodes.INTERNAL_SERVER_ERROR).json({
      success: false,
      message: error?.message || "Failed to fetch badge details",
    });
  }
};

export const getMyAchievements = async (req, res) => {
  try {
    const data = await achievementService.getUserAchievements(req.user._id);
    return res.status(StatusCodes.OK).json({ success: true, data });
  } catch (error) {
    return res.status(StatusCodes.INTERNAL_SERVER_ERROR).json({
      success: false,
      message: error?.message || "Failed to fetch achievements",
    });
  }
};

export const getMyBadges = async (req, res) => {
  try {
    const [badges, userDoc] = await Promise.all([
      achievementService.getUserEarnedBadges(req.user._id, req.user._id),
      User.findById(req.user._id).populate("featuredBadge").lean(),
    ]);
    return res.status(StatusCodes.OK).json({
      success: true,
      data: {
        badges,
        featuredBadge: userDoc?.featuredBadge || null,
        badgeVisibility: userDoc?.badgeVisibility || "public",
      },
    });
  } catch (error) {
    return res.status(StatusCodes.INTERNAL_SERVER_ERROR).json({
      success: false,
      message: error?.message || "Failed to fetch user badges",
    });
  }
};

export const getUserBadges = async (req, res) => {
  try {
    const { userId } = req.params;
    if (!isValidObjectId(userId)) {
      return res
        .status(StatusCodes.BAD_REQUEST)
        .json({ success: false, message: "Invalid userId." });
    }
    const [badgeResult, userDoc] = await Promise.all([
      achievementService.getUserEarnedBadgeResult(userId, req.user?._id),
      User.findById(userId).populate("featuredBadge").lean(),
    ]);
    const { badges, visibility } = badgeResult;
    return res.status(StatusCodes.OK).json({
      success: true,
      data: {
        badges,
        // getUserEarnedBadges has already applied the owner's badge privacy
        // rules. Never expose a featured badge independently of that result.
        featuredBadge: badges.length ? userDoc?.featuredBadge || null : null,
        // Reveals only whether the collection is viewable, never why it is hidden.
        visibility,
      },
    });
  } catch (error) {
    return res.status(StatusCodes.INTERNAL_SERVER_ERROR).json({
      success: false,
      message: error?.message || "Failed to fetch user badges",
    });
  }
};

export const setFeaturedBadge = async (req, res) => {
  try {
    const rawBadgeId = req.params?.badgeId || req.body?.badgeId;
    const badgeId = rawBadgeId === "none" ? null : rawBadgeId;
    const featured = await achievementService.setFeaturedBadge(req.user._id, badgeId);
    return res.status(StatusCodes.OK).json({
      success: true,
      message: badgeId ? "Featured badge updated." : "Featured badge cleared.",
      data: { featuredBadge: featured },
    });
  } catch (error) {
    return res.status(StatusCodes.BAD_REQUEST).json({
      success: false,
      message: error?.message || "Failed to set featured badge",
    });
  }
};

export const updateBadgeVisibility = async (req, res) => {
  try {
    const { visibility } = req.body;
    if (!["public", "contacts", "private"].includes(visibility)) {
      return res.status(StatusCodes.BAD_REQUEST).json({
        success: false,
        message: "Invalid visibility option. Allowed: public, contacts, private.",
      });
    }

    await User.findByIdAndUpdate(req.user._id, { badgeVisibility: visibility });

    return res.status(StatusCodes.OK).json({
      success: true,
      message: `Badge visibility updated to ${visibility}.`,
      data: { visibility },
    });
  } catch (error) {
    return res.status(StatusCodes.INTERNAL_SERVER_ERROR).json({
      success: false,
      message: error?.message || "Failed to update visibility",
    });
  }
};

// ==========================================
// Enterprise Super Admin Governance Controllers
// ==========================================

export const adminGetOverview = asyncHandler(async (_req, res) => {
  const data = await badgeAdminService.getAdminOverview();
  return res.status(StatusCodes.OK).json({
    success: true,
    data,
  });
});

export const adminListBadges = asyncHandler(async (req, res) => {
  const data = await badgeAdminService.listAdminBadges(req.query);
  return res.status(StatusCodes.OK).json({
    success: true,
    data,
  });
});

export const adminGetBadgeDetail = asyncHandler(async (req, res) => {
  const data = await badgeAdminService.getAdminBadgeDetail(req.params.badgeId);
  return res.status(StatusCodes.OK).json({
    success: true,
    data,
  });
});

export const adminGetBadgeRecipients = asyncHandler(async (req, res) => {
  const data = await badgeAdminService.getBadgeRecipients(req.params.badgeId, req.query);
  return res.status(StatusCodes.OK).json({
    success: true,
    data,
  });
});

export const adminCreateBadge = asyncHandler(async (req, res) => {
  const payload = req.validated?.body || req.body;
  const badge = await badgeAdminService.createAdminBadge(req, payload);
  return res.status(StatusCodes.CREATED).json({
    success: true,
    message: "Badge created successfully.",
    data: badge,
  });
});

export const adminUpdateBadge = asyncHandler(async (req, res) => {
  const payload = req.validated?.body || req.body;
  const badge = await badgeAdminService.updateAdminBadge(
    req,
    req.params.badgeId,
    payload,
  );
  return res.status(StatusCodes.OK).json({
    success: true,
    message: "Badge updated successfully.",
    data: badge,
  });
});

export const adminUpdateBadgeStatus = asyncHandler(async (req, res) => {
  const payload = req.validated?.body || req.body;
  const badge = await badgeAdminService.updateBadgeStatus(
    req,
    req.params.badgeId,
    payload,
  );
  return res.status(StatusCodes.OK).json({
    success: true,
    message: `Badge status updated to ${badge.status}.`,
    data: badge,
  });
});

export const adminUpdateBadgeEligibility = asyncHandler(async (req, res) => {
  const payload = req.validated?.body || req.body;
  const badge = await badgeAdminService.updateBadgeEligibility(
    req,
    req.params.badgeId,
    payload,
  );
  return res.status(StatusCodes.OK).json({
    success: true,
    message: "Badge eligibility configuration updated.",
    data: badge,
  });
});

export const adminBulkBadgeAction = asyncHandler(async (req, res) => {
  const payload = req.validated?.body || req.body;
  const result = await badgeAdminService.bulkBadgeAction(req, payload);
  return res.status(StatusCodes.OK).json({
    success: true,
    message: `Processed ${result.updated.length} badge(s).`,
    data: result,
  });
});

export const adminDeleteBadge = asyncHandler(async (req, res) => {
  const payload = req.validated?.body || req.body;
  const result = await badgeAdminService.deleteAdminBadge(
    req,
    req.params.badgeId,
    payload,
  );
  return res.status(StatusCodes.OK).json({
    success: true,
    message: "Badge safely deleted.",
    data: result,
  });
});

export const adminUploadBadgeArtwork = asyncHandler(async (req, res) => {
  const data = await badgeAdminService.uploadBadgeArtwork(req, req.file);
  return res.status(StatusCodes.OK).json({
    success: true,
    message: "Badge artwork uploaded successfully.",
    data,
  });
});

export const adminSearchUsers = asyncHandler(async (req, res) => {
  const users = await badgeAdminService.searchUsersForBadge(
    req.query.q,
    req.query.limit,
  );
  return res.status(StatusCodes.OK).json({
    success: true,
    data: { users },
  });
});

export const adminListAwards = asyncHandler(async (req, res) => {
  const data = await badgeAdminService.listAdminAwards(req.query);
  return res.status(StatusCodes.OK).json({
    success: true,
    data,
  });
});

export const adminGetUserBadgeProfile = asyncHandler(async (req, res) => {
  const data = await badgeAdminService.getUserBadgeProfile(req.params.userId);
  return res.status(StatusCodes.OK).json({
    success: true,
    data,
  });
});

export const adminAwardBadge = asyncHandler(async (req, res) => {
  const payload = req.validated?.body || req.body;
  const awarded = await badgeAdminService.adminManualAwardBadge(req, payload);
  return res.status(StatusCodes.OK).json({
    success: true,
    message: "Badge awarded successfully.",
    data: awarded,
  });
});

export const adminRevokeBadge = asyncHandler(async (req, res) => {
  const payload = req.validated?.body || req.body;
  const revoked = await badgeAdminService.adminManualRevokeBadge(req, payload);
  return res.status(StatusCodes.OK).json({
    success: true,
    message: "Badge revoked successfully.",
    data: revoked,
  });
});

export const adminRestoreAward = asyncHandler(async (req, res) => {
  const payload = req.validated?.body || req.body;
  const restored = await badgeAdminService.adminRestoreRevokedAward(req, {
    ...payload,
    userBadgeId: req.params.userBadgeId || payload.userBadgeId,
  });
  return res.status(StatusCodes.OK).json({
    success: true,
    message: "Revoked badge award restored successfully.",
    data: restored,
  });
});

export const adminGetAutomation = asyncHandler(async (_req, res) => {
  const data = await badgeAdminService.getAutomationOverview();
  return res.status(StatusCodes.OK).json({
    success: true,
    data,
  });
});

export const adminUpdateAutomation = asyncHandler(async (req, res) => {
  const payload = req.validated?.body || req.body;
  const data = await badgeAdminService.updateAutomationConfig(req, payload);
  return res.status(StatusCodes.OK).json({
    success: true,
    message: "Badge automation configuration updated.",
    data,
  });
});

export const adminGetAuditLogs = asyncHandler(async (req, res) => {
  const data = await badgeAdminService.listBadgeAuditLogs(req.query);
  return res.status(StatusCodes.OK).json({
    success: true,
    data,
  });
});
