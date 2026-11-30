import fs from "fs";
import path from "path";
import StickerPack, { PACK_STATUSES } from "../models/sticker-pack.model.js";
import Sticker from "../models/sticker.model.js";
import User from "../../users/models/users.model.js";
import { uploadFileToCloudinary } from "../../../infrastructure/cloudinary/cloudinary.config.js";
import { io } from "../../../infrastructure/socket/socket.js";
import { dispatchNotification } from "../../notifications/services/notification.service.js";
import { NOTIFICATION_TYPES } from "../../notifications/models/notification.model.js";
import { getStickerAssetIntegrityReport } from "./sticker-marketplace.service.js";
import { isValidObjectId } from "../../../shared/utils/object-id.util.js";
import ApiError from "../../../shared/errors/api-error.js";
import { StatusCodes } from "http-status-codes";

export const DISABLE_REASONS = Object.freeze([
  "Accidental disable",
  "Policy violation",
  "Inappropriate content",
  "Broken assets",
  "Duplicate pack",
  "Creator request",
  "Administrative review",
  "Other",
]);

/**
 * Creates a new draft sticker pack.
 */
export const createPack = async (
  creatorId,
  { name, description, category, tags, coverUrl, isPremium, coinPrice },
) => {
  const creator = await User.findById(creatorId)
    .select("fullName username")
    .lean();
  const creatorName = creator?.fullName || creator?.username || "Creator";

  const slug = `${name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "")}-${Date.now().toString(36)}`;

  const pack = await StickerPack.create({
    name: name.trim(),
    slug,
    description: (description || "").trim(),
    category: (category || "custom").toLowerCase().trim(),
    tags: Array.isArray(tags)
      ? tags
      : typeof tags === "string"
        ? tags.split(",").map((t) => t.trim().toLowerCase())
        : [],
    coverUrl:
      coverUrl ||
      "https://images.unsplash.com/photo-1579783902614-a3fb3927b675?auto=format&fit=crop&w=300&q=80",
    creatorId,
    creatorName,
    isPremium: Boolean(isPremium),
    coinPrice: isPremium ? Math.max(0, Number(coinPrice) || 0) : 0,
    status: PACK_STATUSES.DRAFT,
  });

  return pack;
};

/**
 * Uploads stickers into an existing draft or pending pack.
 */
const ALLOWED_MIME_TO_FORMAT = Object.freeze({
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/svg+xml": "svg",
});
const ALLOWED_EXT_SET = new Set(["png", "webp", "gif", "svg"]);
const MAX_STICKER_BYTES = 5 * 1024 * 1024;

export function validateAndSanitizeLocalStickerFile(file) {
  if (!file?.path || !fs.existsSync(file.path)) return { valid: false, reason: "Missing upload file" };
  const stat = fs.statSync(file.path);
  if (stat.size <= 0 || stat.size > MAX_STICKER_BYTES) {
    return { valid: false, reason: "Sticker file size must be between 1 byte and 5MB" };
  }

  const ext = path.extname(file.originalname || file.filename || file.path).replace(".", "").toLowerCase();
  const mimeFmt = ALLOWED_MIME_TO_FORMAT[String(file.mimetype || "").toLowerCase()] || null;
  const format = mimeFmt || (ALLOWED_EXT_SET.has(ext) ? ext : null);
  if (!format || !ALLOWED_EXT_SET.has(format)) {
    return { valid: false, reason: "Unsupported sticker format (allowed: png, webp, gif, svg)" };
  }

  // Verify magic bytes for binary formats or sanitize SVG
  const head = fs.readFileSync(file.path);
  if (format === "png") {
    const isPng = head.length >= 8 && head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47;
    if (!isPng) return { valid: false, reason: "Invalid PNG file signature" };
  } else if (format === "gif") {
    const sig = head.subarray(0, 6).toString("ascii");
    if (sig !== "GIF87a" && sig !== "GIF89a") return { valid: false, reason: "Invalid GIF file signature" };
  } else if (format === "webp") {
    const riff = head.subarray(0, 4).toString("ascii");
    const webp = head.subarray(8, 12).toString("ascii");
    if (riff !== "RIFF" || webp !== "WEBP") return { valid: false, reason: "Invalid WebP file signature" };
  } else if (format === "svg") {
    const rawSvg = head.toString("utf8");
    if (!/<svg[\s>]/i.test(rawSvg)) return { valid: false, reason: "Invalid SVG document" };
    const sanitized = rawSvg
      .replace(/<script[\s\S]*?>[\s\S]*?<\/script>/gi, "")
      .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "")
      .replace(/javascript:/gi, "");
    if (sanitized !== rawSvg) {
      fs.writeFileSync(file.path, sanitized, "utf8");
    }
  }

  return { valid: true, format };
}

export const addStickersToPack = async (
  creatorId,
  packId,
  files = [],
  stickerMeta = [],
) => {
  const pack = await StickerPack.findById(packId);
  if (!pack) throw new Error("Sticker pack not found");
  if (String(pack.creatorId) !== String(creatorId)) {
    throw new Error("Unauthorized: You do not own this sticker pack");
  }

  const existingStickers = await Sticker.find({ packId }).select("url").lean();
  const existingUrls = new Set(existingStickers.map((s) => s.url));
  const existingCount = existingStickers.length;
  const createdStickers = [];

  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    const meta = stickerMeta[i] || {};

    let detectedFormat = "webp";
    if (file?.path) {
      const check = validateAndSanitizeLocalStickerFile(file);
      if (!check.valid) {
        throw new Error(check.reason);
      }
      detectedFormat = check.format;
    } else if (meta.url) {
      const urlExt = path.extname(String(meta.url).split("?")[0]).replace(".", "").toLowerCase();
      if (ALLOWED_EXT_SET.has(urlExt)) detectedFormat = urlExt;
    }

    let assetUrl = meta.url;
    if (file?.path) {
      try {
        const uploaded = await uploadFileToCloudinary(file.path);
        assetUrl = uploaded?.secure_url || uploaded?.url;
      } catch (err) {
        console.error("[StickerCreator] Cloudinary upload error:", err?.message || err);
      }

      if (!assetUrl && file.filename) {
        assetUrl = `/public/upload/${file.filename}`;
      }
    }

    if (!assetUrl || existingUrls.has(assetUrl)) continue;
    existingUrls.add(assetUrl);

    const isAnimated =
      detectedFormat === "gif" ||
      file?.mimetype?.includes("gif") ||
      Boolean(meta.isAnimated);

    const sticker = await Sticker.create({
      packId,
      name: meta.name || `Sticker ${existingCount + createdStickers.length + 1}`,
      url: assetUrl,
      thumbnailUrl: assetUrl,
      altText: meta.altText || meta.name || `Sticker ${existingCount + createdStickers.length + 1}`,
      keywords: Array.isArray(meta.keywords) ? meta.keywords : [],
      format: detectedFormat,
      isAnimated,
      displayOrder: existingCount + createdStickers.length,
    });

    createdStickers.push(sticker);
  }

  // Update pack sticker counter
  pack.stickersCount = await Sticker.countDocuments({ packId });
  if (
    pack.coverUrl ===
      "https://images.unsplash.com/photo-1579783902614-a3fb3927b675?auto=format&fit=crop&w=300&q=80" &&
    createdStickers[0]?.url
  ) {
    pack.coverUrl = createdStickers[0].url;
  }
  await pack.save();

  return createdStickers;
};

/**
 * Submits a pack for moderation review.
 */
export const submitPackForReview = async (creatorId, packId) => {
  const pack = await StickerPack.findById(packId);
  if (!pack) throw new Error("Sticker pack not found");
  if (String(pack.creatorId) !== String(creatorId)) {
    throw new Error("Unauthorized: You do not own this sticker pack");
  }

  const stickerCount = await Sticker.countDocuments({ packId });
  if (stickerCount < 3) {
    throw new Error(
      "A sticker pack must contain at least 3 stickers before submission.",
    );
  }

  pack.status = PACK_STATUSES.PENDING;
  pack.stickersCount = stickerCount;
  await pack.save();

  return pack;
};

/**
 * Fetches creator's own sticker packs.
 */
export const getMyCreatorPacks = async (creatorId) => {
  const packs = await StickerPack.find({ creatorId })
    .sort({ createdAt: -1 })
    .lean();
  return packs;
};

/**
 * Admin: Moderates a sticker pack (approve/publish, reject, disable).
 */
export const adminUpdatePackStatus = async (
  adminId,
  packId,
  { status, rejectionReason = "" },
) => {
  if (!Object.values(PACK_STATUSES).includes(status)) {
    throw new Error(`Invalid pack status: ${status}`);
  }

  const pack = await StickerPack.findById(packId);
  if (!pack) throw new Error("Sticker pack not found");

  const previousStatus = pack.status;
  if (previousStatus === status) {
    return pack;
  }

  pack.status = status;
  if (rejectionReason) pack.rejectionReason = rejectionReason;
  else if (status === PACK_STATUSES.PUBLISHED) pack.rejectionReason = "";
  await pack.save();

  if (status === PACK_STATUSES.PUBLISHED) {
    try {
      await dispatchNotification({
        recipientId: pack.creatorId,
        senderId: adminId,
        category: "sticker",
        type: NOTIFICATION_TYPES.STICKER_PACK_PUBLISHED,
        title: "Sticker Pack Published! 🎨",
        body: `Congratulations! Your sticker pack "${pack.name}" has been approved and is now live in the Marketplace!`,
        data: { packId: String(pack._id) },
      });
    } catch (_e) {}

    if (io) {
      io.emit("sticker:pack:published", {
        packId: pack._id,
        name: pack.name,
        category: pack.category,
      });
    }
  }

  try {
    const { emitAdminEvent } = await import("../../admin/socket/admin.socket.js");
    emitAdminEvent("admin:global", "sticker:pack:updated", {
      packId: String(pack._id),
      status: pack.status,
      previousStatus,
      name: pack.name,
      category: pack.category,
    });
  } catch {}

  return pack;
};

/**
 * Admin: List pending review packs.
 */
export const adminGetPendingPacks = async () => {
  const pendingPacks = await StickerPack.find({ status: PACK_STATUSES.PENDING })
    .sort({ updatedAt: 1 })
    .populate("creatorId", "fullName username email avatar")
    .lean();
  return pendingPacks;
};

/**
 * Admin: Safely disables an active sticker pack while preserving its previousStatusBeforeDisable and full disableHistory.
 */
export const adminDisablePack = async (
  actor,
  packId,
  { reason = "Administrative review", notes = "" } = {},
) => {
  if (!isValidObjectId(packId)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid sticker pack ID.");
  }

  const existing = await StickerPack.findById(packId).lean();
  if (!existing) {
    throw new ApiError(StatusCodes.NOT_FOUND, "Sticker pack not found.");
  }
  if (existing.status === PACK_STATUSES.DISABLED) {
    throw new ApiError(StatusCodes.CONFLICT, "Sticker pack is already disabled.");
  }

  const cleanReason = String(reason || "Administrative review").trim().slice(0, 200);
  const cleanNotes = String(notes || "").trim().slice(0, 500);
  const now = new Date();
  const adminId = actor?._id || actor?.id || null;
  const adminEmail = actor?.email || null;

  const updated = await StickerPack.findOneAndUpdate(
    { _id: packId, status: { $ne: PACK_STATUSES.DISABLED } },
    {
      $set: {
        previousStatusBeforeDisable: existing.status,
        status: PACK_STATUSES.DISABLED,
        disabledAt: now,
        disabledBy: adminId,
        disabledByEmail: adminEmail,
        disableReason: cleanReason,
        disableNotes: cleanNotes,
        rejectionReason: cleanReason,
      },
      $push: {
        disableHistory: {
          $each: [
            {
              action: "disabled",
              previousStatus: existing.status,
              newStatus: PACK_STATUSES.DISABLED,
              adminId,
              adminEmail,
              reason: cleanReason,
              notes: cleanNotes,
              timestamp: now,
            },
          ],
          $slice: -50,
        },
      },
    },
    { new: true },
  );

  if (!updated) {
    throw new ApiError(
      StatusCodes.CONFLICT,
      "Sticker pack was already disabled by another administrator.",
    );
  }

  if (io) {
    io.emit("sticker:pack:disabled", {
      packId: String(updated._id),
      name: updated.name,
      category: updated.category,
    });
  }
  try {
    const { emitAdminEvent } = await import("../../admin/socket/admin.socket.js");
    emitAdminEvent("admin:global", "sticker:pack:updated", {
      packId: String(updated._id),
      status: updated.status,
      previousStatus: existing.status,
      name: updated.name,
      category: updated.category,
    });
  } catch {}

  return { pack: updated, previousStatus: existing.status };
};

/**
 * Admin: Restores a disabled pack back to its previousStatusBeforeDisable (or draft if unpublished),
 * validating asset integrity before restoring to published.
 */
export const adminRestorePack = async (
  actor,
  packId,
  { notes = "" } = {},
) => {
  if (!isValidObjectId(packId)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid sticker pack ID.");
  }

  const existing = await StickerPack.findById(packId).lean();
  if (!existing) {
    throw new ApiError(StatusCodes.NOT_FOUND, "Sticker pack not found.");
  }
  if (existing.status !== PACK_STATUSES.DISABLED) {
    throw new ApiError(StatusCodes.CONFLICT, "Sticker pack is not disabled.");
  }

  const targetStatus =
    existing.previousStatusBeforeDisable &&
    existing.previousStatusBeforeDisable !== PACK_STATUSES.DISABLED
      ? existing.previousStatusBeforeDisable
      : PACK_STATUSES.DRAFT;

  if (targetStatus === PACK_STATUSES.PUBLISHED) {
    const integrity = await getStickerAssetIntegrityReport();
    const packHealth = (integrity.packs || []).find(
      (p) => String(p.id) === String(packId),
    );
    if (!packHealth || !packHealth.isComplete) {
      const reasonParts = [];
      if (!packHealth?.coverValid) reasonParts.push("missing cover");
      if ((packHealth?.missingStickers ?? 0) > 0) {
        reasonParts.push(`${packHealth.missingStickers} missing sticker(s)`);
      }
      if ((packHealth?.invalidStickers ?? 0) > 0) {
        reasonParts.push(`${packHealth.invalidStickers} invalid format(s)`);
      }
      if ((packHealth?.stickersCount ?? 0) === 0) {
        reasonParts.push("no stickers in pack");
      }
      throw new ApiError(
        StatusCodes.UNPROCESSABLE_ENTITY,
        `Cannot restore "${existing.name}" to published: ${reasonParts.join(", ") || "asset integrity failed"}.`,
      );
    }
  }

  const now = new Date();
  const adminId = actor?._id || actor?.id || null;
  const adminEmail = actor?.email || null;
  const cleanNotes = String(notes || "").trim().slice(0, 500);

  const restored = await StickerPack.findOneAndUpdate(
    { _id: packId, status: PACK_STATUSES.DISABLED },
    {
      $set: {
        status: targetStatus,
        restoredAt: now,
        restoredBy: adminId,
      },
      $push: {
        disableHistory: {
          $each: [
            {
              action: "restored",
              previousStatus: PACK_STATUSES.DISABLED,
              newStatus: targetStatus,
              adminId,
              adminEmail,
              reason: "Restored by administrator",
              notes: cleanNotes,
              timestamp: now,
            },
          ],
          $slice: -50,
        },
      },
    },
    { new: true },
  );

  if (!restored) {
    throw new ApiError(
      StatusCodes.CONFLICT,
      "Sticker pack was already restored by another administrator.",
    );
  }

  if (targetStatus === PACK_STATUSES.PUBLISHED && io) {
    io.emit("sticker:pack:published", {
      packId: restored._id,
      name: restored.name,
      category: restored.category,
    });
  }
  try {
    const { emitAdminEvent } = await import("../../admin/socket/admin.socket.js");
    emitAdminEvent("admin:global", "sticker:pack:updated", {
      packId: String(restored._id),
      status: restored.status,
      previousStatus: PACK_STATUSES.DISABLED,
      name: restored.name,
      category: restored.category,
    });
  } catch {}

  return { pack: restored, restoredStatus: targetStatus };
};

export const adminBulkRestorePacks = async (
  actor,
  packIds = [],
  { notes = "" } = {},
) => {
  const uniqueIds = Array.from(new Set((packIds || []).map(String))).slice(0, 50);
  const succeeded = [];
  const failed = [];

  for (const id of uniqueIds) {
    try {
      const res = await adminRestorePack(actor, id, { notes });
      succeeded.push({
        packId: id,
        name: res.pack.name,
        restoredStatus: res.restoredStatus,
      });
    } catch (err) {
      const p = isValidObjectId(id)
        ? await StickerPack.findById(id).select("name").lean().catch(() => null)
        : null;
      failed.push({
        packId: id,
        name: p?.name || id,
        error: err?.message || "Failed to restore pack.",
      });
    }
  }

  return {
    total: uniqueIds.length,
    succeededCount: succeeded.length,
    failedCount: failed.length,
    succeeded,
    failed,
  };
};

export const adminGetDisabledPacks = async ({
  page = 1,
  limit = 20,
  search = "",
  category = "",
  disabledBy = "",
  reason = "",
  originalStatus = "",
  assetHealth = "",
  from = "",
  to = "",
  sort = "disabled_newest",
} = {}) => {
  const query = { status: PACK_STATUSES.DISABLED };

  if (category) query.category = String(category).toLowerCase().trim();
  if (disabledBy) query.disabledByEmail = String(disabledBy).trim();
  if (reason) query.disableReason = String(reason).trim();
  if (originalStatus) query.previousStatusBeforeDisable = String(originalStatus).trim();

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
    if (Object.keys(range).length > 0) query.disabledAt = range;
  }

  if (search && String(search).trim()) {
    const s = String(search).trim();
    const escaped = s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const rx = new RegExp(escaped, "i");
    const orConds = [{ name: rx }, { category: rx }, { creatorName: rx }, { slug: rx }];
    if (isValidObjectId(s)) {
      orConds.push({ _id: s });
    }
    query.$or = orConds;
  }

  let sortSpec = { disabledAt: -1, updatedAt: -1, _id: -1 };
  if (sort === "disabled_oldest") sortSpec = { disabledAt: 1, updatedAt: 1, _id: 1 };
  else if (sort === "name") sortSpec = { name: 1, _id: 1 };
  else if (sort === "stickers_count") sortSpec = { stickersCount: -1, _id: -1 };

  const [allMatching, integrity, distinctDisabledBy, distinctReasons] = await Promise.all([
    StickerPack.find(query).sort(sortSpec).lean(),
    getStickerAssetIntegrityReport(),
    StickerPack.distinct("disabledByEmail", { status: PACK_STATUSES.DISABLED }),
    StickerPack.distinct("disableReason", { status: PACK_STATUSES.DISABLED }),
  ]);

  const healthMap = new Map(
    (integrity.packs || []).map((p) => [String(p.id), p]),
  );

  let enriched = allMatching.map((p) => {
    const h = healthMap.get(String(p._id));
    return {
      ...p,
      id: String(p._id),
      originalStatus: p.previousStatusBeforeDisable || PACK_STATUSES.DRAFT,
      assetHealth: h
        ? {
            isComplete: h.isComplete,
            coverValid: h.coverValid,
            missingStickers: h.missingStickers,
            invalidStickers: h.invalidStickers,
            stickersCount: h.stickersCount,
          }
        : {
            isComplete: false,
            coverValid: false,
            missingStickers: 0,
            invalidStickers: 0,
            stickersCount: p.stickersCount ?? 0,
          },
    };
  });

  if (assetHealth === "valid") {
    enriched = enriched.filter((p) => p.assetHealth.isComplete);
  } else if (assetHealth === "incomplete") {
    enriched = enriched.filter((p) => !p.assetHealth.isComplete);
  }

  const total = enriched.length;
  const parsedPage = Math.max(1, Number(page) || 1);
  const parsedLimit = Math.min(100, Math.max(1, Number(limit) || 20));
  const totalPages = Math.max(1, Math.ceil(total / parsedLimit));
  const safePage = Math.min(parsedPage, totalPages);
  const items = enriched.slice((safePage - 1) * parsedLimit, safePage * parsedLimit);

  return {
    items,
    pagination: {
      page: safePage,
      limit: parsedLimit,
      total,
      totalPages,
    },
    filterOptions: {
      disabledByList: distinctDisabledBy.filter(Boolean).sort(),
      reasons: distinctReasons.filter(Boolean).sort(),
      predefinedReasons: DISABLE_REASONS,
    },
  };
};
