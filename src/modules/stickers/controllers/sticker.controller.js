import { z } from "zod";
import { StatusCodes } from "http-status-codes";
import * as marketplaceService from "../services/sticker-marketplace.service.js";
import * as creatorService from "../services/sticker-creator.service.js";
import StickerCategory from "../models/sticker-category.model.js";
import StickerPack from "../models/sticker-pack.model.js";
import Sticker from "../models/sticker.model.js";
import UserStickerLibrary from "../models/user-sticker-library.model.js";
import StickerPurchase from "../models/sticker-purchase.model.js";
import { isAdminAccount } from "../../admin/rbac/permission.service.js";
import { isValidObjectId } from "../../../shared/utils/object-id.util.js";
import { recordAuditLog } from "../../admin/audit/services/admin-audit.service.js";

const categoryCreateSchema = z.object({
  name: z.string().trim().min(1, "Category name is required").max(60),
  slug: z
    .string()
    .trim()
    .min(1, "Category slug is required")
    .max(60)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/i, "Slug must contain only letters, numbers, and hyphens"),
  description: z.string().trim().max(300).optional().default(""),
  icon: z.string().trim().max(40).optional().default("Sparkles"),
  displayOrder: z.coerce.number().int().min(0).max(9999).optional().default(0),
  isActive: z.boolean().optional().default(true),
});

const categoryUpdateSchema = categoryCreateSchema.partial();

const packUpdateSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  description: z.string().trim().max(400).optional(),
  category: z.string().trim().min(1).max(60).optional(),
  isFeatured: z.boolean().optional(),
  isPremium: z.boolean().optional(),
  coinPrice: z.coerce.number().min(0).max(100000).optional(),
  displayOrder: z.coerce.number().int().min(0).max(9999).optional(),
});

async function emitStickerAdminSocket(event, payload) {
  try {
    const { emitAdminEvent } = await import("../../admin/socket/admin.socket.js");
    emitAdminEvent("admin:global", event, payload);
  } catch {}
}

export const getMarketplace = async (req, res) => {
  try {
    const { category, search, filter, sort, status, includeAllStatuses, page, limit } =
      req.query;
    const allowAll =
      includeAllStatuses === "true" && isAdminAccount(req.user);
    const data = await marketplaceService.getMarketplaceFeed({
      category,
      search,
      filter,
      sort,
      status,
      includeAllStatuses: allowAll,
      page,
      limit,
      userId: req.user?._id,
    });
    return res.status(StatusCodes.OK).json({ success: true, data });
  } catch (error) {
    return res.status(StatusCodes.INTERNAL_SERVER_ERROR).json({
      success: false,
      message: error?.message || "Failed to fetch sticker marketplace",
    });
  }
};

export const getDiscover = async (req, res) => {
  try {
    const discoverData = await marketplaceService.getDiscoverFeed(req.user?._id);
    return res.status(StatusCodes.OK).json({ success: true, data: discoverData });
  } catch (error) {
    return res.status(StatusCodes.INTERNAL_SERVER_ERROR).json({
      success: false,
      message: error?.message || "Failed to fetch sticker discover feed",
    });
  }
};

export const getCategories = async (_req, res) => {
  try {
    const categories = await marketplaceService.getCategoriesWithCounts();
    return res.status(StatusCodes.OK).json({ success: true, data: categories });
  } catch (error) {
    return res.status(StatusCodes.INTERNAL_SERVER_ERROR).json({
      success: false,
      message: error?.message || "Failed to fetch sticker categories",
    });
  }
};

export const getPackDetails = async (req, res) => {
  try {
    const { packId } = req.params;
    const pack = await marketplaceService.getPackDetails(packId, req.user?._id);
    return res.status(StatusCodes.OK).json({ success: true, data: pack });
  } catch (error) {
    return res.status(StatusCodes.NOT_FOUND).json({
      success: false,
      message: error?.message || "Sticker pack not found",
    });
  }
};

export const searchStickers = async (req, res) => {
  try {
    const { q, limit = 40 } = req.query;
    if (!q || !q.trim()) {
      return res.status(StatusCodes.OK).json({
        success: true,
        data: { stickers: [], packs: [] },
      });
    }

    const regex = new RegExp(q.trim(), "i");
    const parsedLimit = Math.max(1, Math.min(100, Number(limit) || 40));

    // Search matching packs
    const matchingPacks = await StickerPack.find({
      status: "published",
      $or: [
        { name: regex },
        { category: regex },
        { tags: { $in: [regex] } },
        { creatorName: regex },
        { description: regex },
      ],
    })
      .limit(16)
      .lean();

    const matchingPackIds = matchingPacks.map((p) => p._id);

    // Search stickers matching name, altText, keywords, or from matching packs
    const stickers = await Sticker.find({
      $or: [
        { name: regex },
        { altText: regex },
        { keywords: { $in: [regex] } },
        { packId: { $in: matchingPackIds } },
      ],
    })
      .limit(parsedLimit)
      .populate("packId", "name slug isPremium coinPrice coverUrl isAnimated")
      .lean();

    return res.status(StatusCodes.OK).json({
      success: true,
      data: {
        stickers: stickers.map((s) => ({
          _id: s._id,
          id: String(s._id),
          name: s.name,
          url: s.url,
          thumbnailUrl: s.thumbnailUrl || s.url,
          altText: s.altText || s.name,
          format: s.format,
          isAnimated: Boolean(s.isAnimated),
          keywords: s.keywords || [],
          packId: s.packId?._id || s.packId,
          packName: s.packId?.name || "",
        })),
        packs: matchingPacks.map((p) => ({
          _id: p._id,
          id: String(p._id),
          name: p.name,
          coverUrl: p.coverUrl,
          category: p.category,
          isAnimated: Boolean(p.isAnimated),
          isPremium: Boolean(p.isPremium),
          coinPrice: p.coinPrice || 0,
          stickersCount: p.stickersCount || 0,
        })),
      },
    });
  } catch (error) {
    return res.status(StatusCodes.INTERNAL_SERVER_ERROR).json({
      success: false,
      message: error?.message || "Search failed",
    });
  }
};

export const getUserLibrary = async (req, res) => {
  try {
    const library = await marketplaceService.getUserLibrary(req.user._id);
    return res.status(StatusCodes.OK).json({ success: true, data: library });
  } catch (error) {
    return res.status(StatusCodes.INTERNAL_SERVER_ERROR).json({
      success: false,
      message: error?.message || "Failed to fetch sticker library",
    });
  }
};

export const installPack = async (req, res) => {
  try {
    const { packId } = req.params;
    const installed = await marketplaceService.installPack(req.user._id, packId);
    return res.status(StatusCodes.OK).json({
      success: true,
      message: "Sticker pack installed successfully",
      data: installed,
    });
  } catch (error) {
    return res.status(StatusCodes.BAD_REQUEST).json({
      success: false,
      message: error?.message || "Failed to install sticker pack",
    });
  }
};

export const uninstallPack = async (req, res) => {
  try {
    const { packId } = req.params;
    await marketplaceService.uninstallPack(req.user._id, packId);
    return res.status(StatusCodes.OK).json({
      success: true,
      message: "Sticker pack removed from library",
    });
  } catch (error) {
    return res.status(StatusCodes.INTERNAL_SERVER_ERROR).json({
      success: false,
      message: error?.message || "Failed to uninstall sticker pack",
    });
  }
};

export const purchasePack = async (req, res) => {
  try {
    const { packId } = req.params;
    const result = await marketplaceService.purchasePack(req.user._id, packId);
    return res.status(StatusCodes.OK).json({
      success: true,
      message: "Sticker pack purchased successfully",
      data: result,
    });
  } catch (error) {
    return res.status(StatusCodes.BAD_REQUEST).json({
      success: false,
      message: error?.message || "Purchase failed",
    });
  }
};

export const toggleFavorite = async (req, res) => {
  try {
    const { stickerId } = req.params;
    const result = await marketplaceService.toggleFavoriteSticker(req.user._id, stickerId);
    return res.status(StatusCodes.OK).json({ success: true, data: result });
  } catch (error) {
    return res.status(StatusCodes.BAD_REQUEST).json({
      success: false,
      message: error?.message || "Failed to toggle favorite",
    });
  }
};

export const getFavorites = async (req, res) => {
  try {
    const favorites = await marketplaceService.getFavoriteStickers(req.user._id);
    return res.status(StatusCodes.OK).json({ success: true, data: favorites });
  } catch (error) {
    return res.status(StatusCodes.INTERNAL_SERVER_ERROR).json({
      success: false,
      message: error?.message || "Failed to fetch favorite stickers",
    });
  }
};

export const getRecents = async (req, res) => {
  try {
    const recents = await marketplaceService.getRecentStickers(req.user._id);
    return res.status(StatusCodes.OK).json({ success: true, data: recents });
  } catch (error) {
    return res.status(StatusCodes.INTERNAL_SERVER_ERROR).json({
      success: false,
      message: error?.message || "Failed to fetch recent stickers",
    });
  }
};

export const clearRecents = async (req, res) => {
  try {
    await marketplaceService.clearRecentStickers(req.user._id);
    return res.status(StatusCodes.OK).json({
      success: true,
      message: "Recent stickers cleared successfully",
    });
  } catch (error) {
    return res.status(StatusCodes.INTERNAL_SERVER_ERROR).json({
      success: false,
      message: error?.message || "Failed to clear recent stickers",
    });
  }
};

export const reorderPacks = async (req, res) => {
  try {
    const { orderedPackIds } = req.body;
    await marketplaceService.reorderInstalledPacks(req.user._id, orderedPackIds);
    return res.status(StatusCodes.OK).json({ success: true, message: "Packs reordered successfully" });
  } catch (error) {
    return res.status(StatusCodes.INTERNAL_SERVER_ERROR).json({
      success: false,
      message: error?.message || "Failed to reorder packs",
    });
  }
};

// Creator Studio Controllers
export const createPackDraft = async (req, res) => {
  try {
    const pack = await creatorService.createPack(req.user._id, req.body);
    return res.status(StatusCodes.CREATED).json({ success: true, data: pack });
  } catch (error) {
    return res.status(StatusCodes.BAD_REQUEST).json({
      success: false,
      message: error?.message || "Failed to create sticker pack draft",
    });
  }
};

export const uploadPackStickers = async (req, res) => {
  try {
    const { packId } = req.params;
    let files = [];
    if (Array.isArray(req.files)) {
      files = req.files;
    } else if (req.files && typeof req.files === "object") {
      files = [...(req.files.files || []), ...(req.files.stickers || [])];
    } else if (req.file) {
      files = [req.file];
    }
    const meta = typeof req.body.metadata === "string" ? JSON.parse(req.body.metadata) : req.body.metadata || [];

    const stickers = await creatorService.addStickersToPack(req.user._id, packId, files, meta);
    return res.status(StatusCodes.OK).json({ success: true, data: stickers });
  } catch (error) {
    return res.status(StatusCodes.BAD_REQUEST).json({
      success: false,
      message: error?.message || "Failed to upload stickers",
    });
  }
};

export const submitPackForReview = async (req, res) => {
  try {
    const { packId } = req.params;
    const pack = await creatorService.submitPackForReview(req.user._id, packId);
    return res.status(StatusCodes.OK).json({ success: true, data: pack });
  } catch (error) {
    return res.status(StatusCodes.BAD_REQUEST).json({
      success: false,
      message: error?.message || "Failed to submit pack for review",
    });
  }
};

export const getMyCreatorPacks = async (req, res) => {
  try {
    const packs = await creatorService.getMyCreatorPacks(req.user._id);
    return res.status(StatusCodes.OK).json({ success: true, data: packs });
  } catch (error) {
    return res.status(StatusCodes.INTERNAL_SERVER_ERROR).json({
      success: false,
      message: error?.message || "Failed to fetch creator packs",
    });
  }
};

// Admin Controllers
export const adminGetPendingPacks = async (_req, res) => {
  try {
    const pending = await creatorService.adminGetPendingPacks();
    return res.status(StatusCodes.OK).json({ success: true, data: pending });
  } catch (error) {
    return res.status(StatusCodes.INTERNAL_SERVER_ERROR).json({
      success: false,
      message: error?.message || "Failed to fetch pending packs",
    });
  }
};

export const adminUpdatePackStatus = async (req, res) => {
  try {
    const { packId } = req.params;
    const { status, rejectionReason, notes } = req.body;
    if (status === "disabled") {
      const result = await creatorService.adminDisablePack(req.user, packId, {
        reason: rejectionReason || "Administrative review",
        notes,
      });
      await recordAuditLog({
        req,
        actor: req.user,
        action: "sticker.pack_disable",
        targetType: "sticker",
        targetId: String(packId),
        reason: rejectionReason || "Administrative review",
        previousState: { status: result.previousStatus },
        newState: { status: "disabled" },
      }).catch(() => {});
      return res.status(StatusCodes.OK).json({ success: true, data: result.pack });
    }
    const updated = await creatorService.adminUpdatePackStatus(req.user._id, packId, {
      status,
      rejectionReason,
    });
    return res.status(StatusCodes.OK).json({ success: true, data: updated });
  } catch (error) {
    return res.status(error?.statusCode || StatusCodes.BAD_REQUEST).json({
      success: false,
      message: error?.message || "Failed to update pack status",
    });
  }
};

export const adminGetDisabledPacks = async (req, res) => {
  try {
    const data = await creatorService.adminGetDisabledPacks(req.query);
    return res.status(StatusCodes.OK).json({ success: true, data });
  } catch (error) {
    return res.status(StatusCodes.INTERNAL_SERVER_ERROR).json({
      success: false,
      message: error?.message || "Failed to fetch disabled packs",
    });
  }
};

export const adminDisablePack = async (req, res) => {
  try {
    const { packId } = req.params;
    const reason = String(req.body?.reason || "").trim();
    const notes = String(req.body?.notes || "").trim();
    if (!reason) {
      return res.status(StatusCodes.BAD_REQUEST).json({
        success: false,
        message: "A disable reason is required.",
      });
    }
    const result = await creatorService.adminDisablePack(req.user, packId, {
      reason,
      notes,
    });
    await recordAuditLog({
      req,
      actor: req.user,
      action: "sticker.pack_disable",
      targetType: "sticker",
      targetId: String(packId),
      reason,
      previousState: { status: result.previousStatus },
      newState: { status: "disabled", disableReason: reason },
      metadata: { packName: result.pack.name, notes },
    });
    return res.status(StatusCodes.OK).json({ success: true, data: result.pack });
  } catch (error) {
    return res.status(error?.statusCode || StatusCodes.BAD_REQUEST).json({
      success: false,
      message: error?.message || "Failed to disable sticker pack",
    });
  }
};

export const adminRestorePack = async (req, res) => {
  try {
    const { packId } = req.params;
    const notes = String(req.body?.notes || "").trim();
    const result = await creatorService.adminRestorePack(req.user, packId, {
      notes,
    });
    await recordAuditLog({
      req,
      actor: req.user,
      action: "sticker.pack_restore",
      targetType: "sticker",
      targetId: String(packId),
      reason: notes || "Restored from disabled state",
      previousState: { status: "disabled" },
      newState: { status: result.restoredStatus },
      metadata: { packName: result.pack.name },
    });
    return res.status(StatusCodes.OK).json({
      success: true,
      data: { pack: result.pack, restoredStatus: result.restoredStatus },
    });
  } catch (error) {
    return res.status(error?.statusCode || StatusCodes.BAD_REQUEST).json({
      success: false,
      message: error?.message || "Failed to restore sticker pack",
    });
  }
};

export const adminBulkRestorePacks = async (req, res) => {
  try {
    const packIds = Array.isArray(req.body?.packIds) ? req.body.packIds : [];
    const notes = String(req.body?.notes || "").trim();
    if (packIds.length === 0) {
      return res.status(StatusCodes.BAD_REQUEST).json({
        success: false,
        message: "At least one packId is required.",
      });
    }
    const result = await creatorService.adminBulkRestorePacks(req.user, packIds, {
      notes,
    });
    await recordAuditLog({
      req,
      actor: req.user,
      action: "sticker.pack_bulk_restore",
      targetType: "sticker",
      targetId: "bulk",
      reason: notes || "Bulk restore disabled sticker packs",
      metadata: {
        total: result.total,
        succeededCount: result.succeededCount,
        failedCount: result.failedCount,
      },
    }).catch(() => {});
    return res.status(StatusCodes.OK).json({ success: true, data: result });
  } catch (error) {
    return res.status(error?.statusCode || StatusCodes.BAD_REQUEST).json({
      success: false,
      message: error?.message || "Failed to bulk restore packs",
    });
  }
};

export const adminGetMarketplaceAnalytics = async (_req, res) => {
  try {
    const [totalPacks, disabledPacks, totalStickers, totalInstalls, totalPurchases] =
      await Promise.all([
        StickerPack.countDocuments({ status: "published" }),
        StickerPack.countDocuments({ status: "disabled" }),
        Sticker.countDocuments(),
        UserStickerLibrary.countDocuments(),
        StickerPurchase.countDocuments(),
      ]);
    return res.status(StatusCodes.OK).json({
      success: true,
      data: {
        totalPacks,
        disabledPacks,
        totalStickers,
        totalInstalls,
        totalPurchases,
      },
    });
  } catch (error) {
    return res.status(StatusCodes.INTERNAL_SERVER_ERROR).json({
      success: false,
      message: error?.message || "Failed to fetch analytics",
    });
  }
};

export const adminGetCategories = async (_req, res) => {
  try {
    const categories = await marketplaceService.getCategoriesWithCounts({
      includeInactive: true,
    });
    return res.status(StatusCodes.OK).json({ success: true, data: categories });
  } catch (error) {
    return res.status(StatusCodes.INTERNAL_SERVER_ERROR).json({
      success: false,
      message: error?.message || "Failed to fetch admin categories",
    });
  }
};

export const adminCreateCategory = async (req, res) => {
  try {
    const parsed = categoryCreateSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(StatusCodes.BAD_REQUEST).json({
        success: false,
        message: parsed.error.issues.map((i) => i.message).join("; "),
      });
    }

    const normalizedSlug = parsed.data.slug.toLowerCase();
    const existing = await StickerCategory.findOne({ slug: normalizedSlug }).lean();
    if (existing) {
      return res.status(StatusCodes.CONFLICT).json({
        success: false,
        message: `Category slug "${normalizedSlug}" already exists.`,
      });
    }

    const cat = await StickerCategory.create({
      ...parsed.data,
      slug: normalizedSlug,
    });
    await emitStickerAdminSocket("sticker:category:updated", {
      action: "created",
      categoryId: String(cat._id),
      slug: cat.slug,
    });
    return res.status(StatusCodes.CREATED).json({ success: true, data: cat });
  } catch (error) {
    return res.status(StatusCodes.BAD_REQUEST).json({
      success: false,
      message: error?.message || "Failed to create category",
    });
  }
};

export const adminUpdateCategory = async (req, res) => {
  try {
    const { categoryId } = req.params;
    if (!isValidObjectId(categoryId)) {
      return res.status(StatusCodes.BAD_REQUEST).json({
        success: false,
        message: "Invalid category ID.",
      });
    }

    const parsed = categoryUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(StatusCodes.BAD_REQUEST).json({
        success: false,
        message: parsed.error.issues.map((i) => i.message).join("; "),
      });
    }

    const category = await StickerCategory.findById(categoryId);
    if (!category) {
      return res.status(StatusCodes.NOT_FOUND).json({
        success: false,
        message: "Category not found.",
      });
    }

    const oldSlug = category.slug;
    if (parsed.data.slug !== undefined) {
      const nextSlug = parsed.data.slug.toLowerCase();
      if (nextSlug !== oldSlug) {
        const dup = await StickerCategory.findOne({
          slug: nextSlug,
          _id: { $ne: category._id },
        }).lean();
        if (dup) {
          return res.status(StatusCodes.CONFLICT).json({
            success: false,
            message: `Category slug "${nextSlug}" already exists.`,
          });
        }
        category.slug = nextSlug;
      }
    }

    if (parsed.data.name !== undefined) category.name = parsed.data.name;
    if (parsed.data.description !== undefined) category.description = parsed.data.description;
    if (parsed.data.icon !== undefined) category.icon = parsed.data.icon;
    if (parsed.data.displayOrder !== undefined) category.displayOrder = parsed.data.displayOrder;
    if (parsed.data.isActive !== undefined) category.isActive = parsed.data.isActive;

    await category.save();

    if (category.slug !== oldSlug) {
      await StickerPack.updateMany(
        { category: oldSlug },
        { $set: { category: category.slug } },
      );
    }

    await emitStickerAdminSocket("sticker:category:updated", {
      action: "updated",
      categoryId: String(category._id),
      slug: category.slug,
    });

    return res.status(StatusCodes.OK).json({ success: true, data: category });
  } catch (error) {
    return res.status(StatusCodes.BAD_REQUEST).json({
      success: false,
      message: error?.message || "Failed to update category",
    });
  }
};

export const adminDeleteCategory = async (req, res) => {
  try {
    const { categoryId } = req.params;
    if (!isValidObjectId(categoryId)) {
      return res.status(StatusCodes.BAD_REQUEST).json({
        success: false,
        message: "Invalid category ID.",
      });
    }

    const category = await StickerCategory.findById(categoryId);
    if (!category) {
      return res.status(StatusCodes.NOT_FOUND).json({
        success: false,
        message: "Category not found.",
      });
    }

    const associatedCount = await StickerPack.countDocuments({
      category: category.slug,
    });
    const reassignTo = String(
      req.query.reassignTo || req.body?.reassignTo || "",
    )
      .trim()
      .toLowerCase();

    if (associatedCount > 0) {
      if (!reassignTo) {
        return res.status(StatusCodes.CONFLICT).json({
          success: false,
          message: `Cannot delete category "${category.name}" while ${associatedCount} sticker pack(s) are assigned to it. Reassign packs first or specify reassignTo.`,
          data: { associatedPacksCount: associatedCount },
        });
      }
      if (reassignTo === category.slug) {
        return res.status(StatusCodes.BAD_REQUEST).json({
          success: false,
          message: "Target reassignment category must be different.",
        });
      }
      const targetCat = await StickerCategory.findOne({ slug: reassignTo }).lean();
      if (!targetCat) {
        return res.status(StatusCodes.BAD_REQUEST).json({
          success: false,
          message: `Reassignment category "${reassignTo}" does not exist.`,
        });
      }

      await StickerPack.updateMany(
        { category: category.slug },
        { $set: { category: targetCat.slug } },
      );
    }

    await StickerCategory.deleteOne({ _id: category._id });
    await emitStickerAdminSocket("sticker:category:updated", {
      action: "deleted",
      categoryId: String(category._id),
      slug: category.slug,
      reassignedTo: reassignTo || null,
    });

    return res.status(StatusCodes.OK).json({
      success: true,
      data: {
        deletedId: String(category._id),
        reassignedCount: associatedCount,
        reassignedTo: reassignTo || null,
      },
    });
  } catch (error) {
    return res.status(StatusCodes.INTERNAL_SERVER_ERROR).json({
      success: false,
      message: error?.message || "Failed to delete category",
    });
  }
};

export const adminUpdatePack = async (req, res) => {
  try {
    const { packId } = req.params;
    if (!isValidObjectId(packId)) {
      return res.status(StatusCodes.BAD_REQUEST).json({
        success: false,
        message: "Invalid pack ID.",
      });
    }
    const parsed = packUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(StatusCodes.BAD_REQUEST).json({
        success: false,
        message: parsed.error.issues.map((i) => i.message).join("; "),
      });
    }
    const pack = await StickerPack.findByIdAndUpdate(
      packId,
      { $set: parsed.data },
      { new: true },
    );
    if (!pack) {
      return res.status(StatusCodes.NOT_FOUND).json({
        success: false,
        message: "Sticker pack not found.",
      });
    }
    await emitStickerAdminSocket("sticker:pack:updated", {
      packId: String(pack._id),
      status: pack.status,
      name: pack.name,
      category: pack.category,
    });
    return res.status(StatusCodes.OK).json({ success: true, data: pack });
  } catch (error) {
    return res.status(StatusCodes.BAD_REQUEST).json({
      success: false,
      message: error?.message || "Failed to update sticker pack",
    });
  }
};

export const adminDeletePack = async (req, res) => {
  try {
    const { packId } = req.params;
    if (!isValidObjectId(packId)) {
      return res.status(StatusCodes.BAD_REQUEST).json({
        success: false,
        message: "Invalid pack ID.",
      });
    }
    const pack = await StickerPack.findById(packId);
    if (!pack) {
      return res.status(StatusCodes.NOT_FOUND).json({
        success: false,
        message: "Sticker pack not found.",
      });
    }
    await Promise.all([
      Sticker.deleteMany({ packId: pack._id }),
      UserStickerLibrary.deleteMany({ packId: pack._id }),
      StickerPack.deleteOne({ _id: pack._id }),
    ]);
    await emitStickerAdminSocket("sticker:pack:updated", {
      packId: String(pack._id),
      action: "deleted",
    });
    return res.status(StatusCodes.OK).json({
      success: true,
      data: { deletedId: String(pack._id) },
    });
  } catch (error) {
    return res.status(StatusCodes.INTERNAL_SERVER_ERROR).json({
      success: false,
      message: error?.message || "Failed to delete sticker pack",
    });
  }
};

export const getStickerAssetIntegrityReport = async (_req, res) => {
  try {
    const report = await marketplaceService.getStickerAssetIntegrityReport();
    return res.status(StatusCodes.OK).json({ success: true, data: report });
  } catch (error) {
    return res.status(StatusCodes.INTERNAL_SERVER_ERROR).json({
      success: false,
      message: error?.message || "Failed to generate sticker asset integrity report",
    });
  }
};

export const adminScanStickerIntegrity = async (_req, res) => {
  try {
    const report = await marketplaceService.getStickerAssetIntegrityReport();
    await emitStickerAdminSocket("sticker:integrity:scanned", {
      timestamp: report.timestamp,
      totalStickers: report.totalStickers,
      missingAssets: report.missingAssets,
      packsWithIncompleteArtwork: report.packsWithIncompleteArtwork,
    });
    return res.status(StatusCodes.OK).json({ success: true, data: report });
  } catch (error) {
    return res.status(StatusCodes.INTERNAL_SERVER_ERROR).json({
      success: false,
      message: error?.message || "Failed to run sticker integrity scan",
    });
  }
};
