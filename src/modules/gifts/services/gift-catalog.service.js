import Gift from "../models/gift.model.js";
import Favorite from "../models/favorite.model.js";
import { GIFTS, GIFT_CATEGORIES } from "../data/gifts-catalog.data.js";
import ApiError from "../../../shared/errors/api-error.js";
import { StatusCodes } from "http-status-codes";

function normalizeGiftFlagAliases(input = {}) {
  if (!input || typeof input !== "object") return input;
  const normalized = { ...input };
  if (
    Object.prototype.hasOwnProperty.call(normalized, "isNew") &&
    normalized.isNewArrival === undefined
  ) {
    normalized.isNewArrival = Boolean(normalized.isNew);
  }
  delete normalized.isNew;
  return normalized;
}

const NEW_ARRIVAL_FILTER = {
  $or: [
    { isNewArrival: true },
    { isNewArrival: { $exists: false }, isNew: true },
  ],
};

let giftsSeedPromise = null;
let giftsSeedVerified = false;

/**
 * Ensures the canonical 600-item Gift catalog is seeded once on cold databases
 * without overwriting administrator edits or duplicating existing documents.
 */
export const ensureGiftsSeededOnce = async () => {
  if (giftsSeedVerified) return;
  if (giftsSeedPromise) return giftsSeedPromise;

  giftsSeedPromise = (async () => {
    const existingCount = await Gift.estimatedDocumentCount();
    if (existingCount > 0) {
      giftsSeedVerified = true;
      return;
    }

    const ops = GIFTS.map((raw, index) => {
      const g = normalizeGiftFlagAliases(raw);
      return {
        updateOne: {
          filter: { slug: String(g.slug).toLowerCase() },
          update: {
            $setOnInsert: {
              name: g.name,
              slug: String(g.slug).toLowerCase(),
              customId: g.id || g.customId || undefined,
              description: g.description || "",
              category: g.category || "Love & Romance",
              subcategory: (g.subcategory || "").toLowerCase(),
              tags: Array.isArray(g.tags) ? g.tags : [],
              coinPrice: Math.max(1, Number(g.coinPrice) || 25),
              icon: g.icon || "🎁",
              image: g.image || "/gifts/default.svg",
              thumbnail: g.thumbnail || g.image || "",
              animationAsset: g.animationAsset || "",
              assetType: g.assetType || "svg",
              isAnimated: Boolean(g.isAnimated),
              isPremium: Boolean(g.isPremium),
              isPopular: Boolean(g.isPopular),
              isTrending: Boolean(g.isTrending),
              isLimitedEdition: Boolean(g.isLimitedEdition),
              isNewArrival: Boolean(g.isNewArrival),
              isActive: g.isActive !== false,
              displayOrder: Number(g.displayOrder ?? index),
              rarity: g.rarity || "common",
              gradient: Array.isArray(g.gradient) ? g.gradient : [],
              badge: g.badge || "",
              color: g.color || "",
            },
          },
          upsert: true,
        },
      };
    });

    if (ops.length > 0) {
      await Gift.bulkWrite(ops, { ordered: false }).catch(() => {});
    }
    giftsSeedVerified = true;
  })().finally(() => {
    giftsSeedPromise = null;
  });

  return giftsSeedPromise;
};

/**
 * Retrieves paginated, filtered, and sorted gift catalog from DB.
 */
export const getGiftCatalog = async (query = {}, currentUserId = null) => {
  await ensureGiftsSeededOnce();
  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limit = Math.min(1000, Math.max(1, parseInt(query.limit, 10) || 100));
  const skip = (page - 1) * limit;
  const userId = currentUserId || query.userId;

  const filter = { isActive: true };

  // Category & subcategory filter
  if (query.category && query.category !== "All" && query.category !== "all") {
    const rawCat = query.category.trim();
    const matchedCategory = GIFT_CATEGORIES.find(
      (c) =>
        c.id.toLowerCase() === rawCat.toLowerCase() ||
        c.name.toLowerCase() === rawCat.toLowerCase() ||
        c.folder.toLowerCase() === rawCat.toLowerCase() ||
        c.id.replace(/-/g, "").toLowerCase() === rawCat.replace(/-/g, "").toLowerCase()
    );
    if (matchedCategory) {
      filter.category = matchedCategory.name;
    } else {
      filter.category = new RegExp(`^${rawCat}$`, "i");
    }
  }
  if (query.subcategory) {
    filter.subcategory = query.subcategory.trim().toLowerCase();
  }

  // Boolean feature filters
  if (query.isAnimated === "true" || query.isAnimated === true) {
    filter.isAnimated = true;
  }
  if (query.isPremium === "true" || query.isPremium === true) {
    filter.isPremium = true;
  }
  if (query.isTrending === "true" || query.isTrending === true) {
    filter.isTrending = true;
  }
  if (query.isPopular === "true" || query.isPopular === true) {
    filter.isPopular = true;
  }
  if (query.isLimitedEdition === "true" || query.isLimitedEdition === true) {
    filter.isLimitedEdition = true;
  }
  if (
    query.isNewArrival === "true" ||
    query.isNewArrival === true ||
    query.isNew === "true" ||
    query.isNew === true
  ) {
    filter.$and = filter.$and || [];
    filter.$and.push(NEW_ARRIVAL_FILTER);
  }

  // Rarity filter
  if (query.rarity && query.rarity !== "all") {
    filter.rarity = query.rarity.toLowerCase();
  }

  // Price bounds
  if (query.minPrice != null && !isNaN(Number(query.minPrice))) {
    filter.coinPrice = { ...filter.coinPrice, $gte: Number(query.minPrice) };
  }
  if (query.maxPrice != null && !isNaN(Number(query.maxPrice))) {
    filter.coinPrice = { ...filter.coinPrice, $lte: Number(query.maxPrice) };
  }

  // Filter only favorites if requested
  if ((query.favoritesOnly === "true" || query.onlyFavorites === "true") && userId) {
    const userFavorites = await Favorite.find({ userId }).select("giftId").lean();
    const favIds = userFavorites.map((f) => f.giftId);
    filter._id = { $in: favIds };
  }

  // Search keyword (name, description, tags)
  if (query.search && query.search.trim()) {
    const term = query.search.trim();
    filter.$or = [
      { name: new RegExp(term, "i") },
      { description: new RegExp(term, "i") },
      { tags: new RegExp(term, "i") },
    ];
  }

  // Sort configuration
  const sortKey = (query.sortBy || query.sort || "").toLowerCase();
  let sort = { displayOrder: 1, createdAt: -1 };
  if (sortKey === "price_asc" || sortKey === "cheapest") {
    sort = { coinPrice: 1, displayOrder: 1 };
  } else if (sortKey === "price_desc" || sortKey === "expensive" || sortKey === "most_expensive") {
    sort = { coinPrice: -1, displayOrder: 1 };
  } else if (sortKey === "newest") {
    sort = { createdAt: -1, displayOrder: 1 };
  } else if (sortKey === "popular" || sortKey === "popularity") {
    sort = { isPopular: -1, coinPrice: -1 };
  } else if (sortKey === "trending") {
    sort = { isTrending: -1, displayOrder: 1 };
  }

  // Fetch favorited IDs for current user to annotate
  let favoriteGiftIdSet = new Set();
  if (userId) {
    const userFavs = await Favorite.find({ userId }).select("giftId").lean();
    favoriteGiftIdSet = new Set(userFavs.map((f) => String(f.giftId)));
  }

  const [items, total] = await Promise.all([
    Gift.find(filter).sort(sort).skip(skip).limit(limit).lean(),
    Gift.countDocuments(filter),
  ]);

  const formatted = items.map((doc) => ({
    ...formatGift(doc),
    isFavorited: favoriteGiftIdSet.has(String(doc._id)),
  }));

  return {
    items: formatted,
    gifts: formatted,
    pagination: {
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
      hasMore: page * limit < total,
    },
  };
};

/**
 * Retrieves category breakdown with real-time active gift counts.
 */
export const getGiftCategories = async () => {
  await ensureGiftsSeededOnce();
  const counts = await Gift.aggregate([
    { $match: { isActive: true } },
    { $group: { _id: "$category", count: { $sum: 1 } } },
  ]);

  const countMap = {};
  for (const c of counts) {
    countMap[c._id] = c.count;
  }

  const result = GIFT_CATEGORIES.map((cat) => {
    const itemCount = countMap[cat.name] || countMap[cat.id] || 0;
    return {
      id: cat.id,
      name: cat.name,
      folder: cat.folder,
      icon: cat.icon,
      count: itemCount,
      itemCount,
      gradient: cat.gradient,
      accent: cat.accent,
    };
  });

  return result;
};

/**
 * Retrieves curated featured gifts for store highlights.
 */
export const getFeaturedGifts = async () => {
  await ensureGiftsSeededOnce();
  const [trending, popular, limited, premium, newArrivals, luxury] = await Promise.all([
    Gift.find({ isActive: true, isTrending: true }).limit(8).lean(),
    Gift.find({ isActive: true, isPopular: true }).limit(8).lean(),
    Gift.find({ isActive: true, isLimitedEdition: true }).limit(8).lean(),
    Gift.find({ isActive: true, isPremium: true }).limit(8).lean(),
    Gift.find({ isActive: true, ...NEW_ARRIVAL_FILTER }).limit(8).lean(),
    Gift.find({ isActive: true, rarity: { $in: ["epic", "legendary"] } }).limit(8).lean(),
  ]);

  return {
    trending: trending.map(formatGift),
    popular: popular.map(formatGift),
    limitedEdition: limited.map(formatGift),
    premium: premium.map(formatGift),
    newArrivals: newArrivals.map(formatGift),
    luxury: luxury.map(formatGift),
  };
};

/**
 * Retrieves a single gift by ID or slug.
 */
/**
 * Authoritatively resolves a Gift document by ObjectId, slug, customId (e.g. gift_love_01), or catalog definition.
 */
export const findGiftByIdOrSlug = async (idOrSlug) => {
  if (!idOrSlug) return null;
  await ensureGiftsSeededOnce();
  const identifier = String(idOrSlug).trim();

  // 1. Valid 24-character hexadecimal MongoDB ObjectId
  if (/^[0-9a-fA-F]{24}$/.test(identifier)) {
    const doc = await Gift.findById(identifier);
    if (doc) return doc;
  }

  // 2. Query MongoDB by slug, customId, or customId lowercase
  const doc = await Gift.findOne({
    $or: [
      { slug: identifier.toLowerCase() },
      { customId: identifier },
      { customId: identifier.toLowerCase() },
    ],
  });
  if (doc) return doc;

  // 3. Fallback: match against in-memory 600-item GIFTS catalog
  const catalogItem = GIFTS.find(
    (item) =>
      item.id === identifier ||
      item.slug === identifier.toLowerCase() ||
      item.name?.toLowerCase() === identifier.toLowerCase(),
  );

  if (catalogItem) {
    let found = await Gift.findOne({
      $or: [
        { slug: catalogItem.slug },
        { customId: catalogItem.id },
        { name: catalogItem.name },
      ],
    });
    if (!found) {
      try {
        found = await Gift.create({
          name: catalogItem.name,
          slug: catalogItem.slug,
          customId: catalogItem.id,
          description: catalogItem.description || "",
          category: catalogItem.category,
          subcategory: catalogItem.subcategory || "",
          tags: catalogItem.tags || [],
          coinPrice: catalogItem.coinPrice || 25,
          icon: catalogItem.icon || "🎁",
          image: catalogItem.image,
          thumbnail: catalogItem.thumbnail || catalogItem.image,
          animationAsset: catalogItem.animationAsset || "",
          assetType: catalogItem.assetType || "svg",
          isAnimated: Boolean(catalogItem.isAnimated),
          isPremium: Boolean(catalogItem.isPremium),
          isPopular: Boolean(catalogItem.isPopular),
          isTrending: Boolean(catalogItem.isTrending),
          isLimitedEdition: Boolean(catalogItem.isLimitedEdition),
          isNewArrival: Boolean(catalogItem.isNewArrival ?? catalogItem.isNew),
          isActive: catalogItem.isActive !== false,
          displayOrder: catalogItem.displayOrder || 0,
          rarity: catalogItem.rarity || "common",
          gradient: catalogItem.gradient || [],
          badge: catalogItem.badge || "",
          color: catalogItem.color || "",
        });
      } catch (_e) {
        found = await Gift.findOne({ slug: catalogItem.slug });
      }
    }
    return found;
  }

  return null;
};

export const getGiftByIdOrSlug = async (idOrSlug) => {
  const gift = await findGiftByIdOrSlug(idOrSlug);
  if (!gift) {
    throw new ApiError(StatusCodes.NOT_FOUND, "Gift not found in catalog.");
  }
  return formatGift(gift.toObject ? gift.toObject() : gift);
};

/**
 * Admin: Creates a new gift entry in the catalog.
 */
export const createGift = async (data) => {
  const payload = normalizeGiftFlagAliases(data);
  if (!payload.name || !payload.category || !payload.coinPrice) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      "Name, category, and coinPrice are required.",
    );
  }
  const slug = (payload.slug || payload.name)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

  const existing = await Gift.findOne({ slug });
  if (existing) {
    throw new ApiError(StatusCodes.CONFLICT, "A gift with this slug already exists.");
  }

  const gift = await Gift.create({
    ...payload,
    slug,
  });

  return formatGift(gift);
};

/**
 * Admin: Updates an existing gift.
 */
export const updateGift = async (idOrSlug, updates) => {
  const gift = await findGiftByIdOrSlug(idOrSlug);
  if (!gift) {
    throw new ApiError(StatusCodes.NOT_FOUND, "Gift not found.");
  }

  const normalizedUpdates = normalizeGiftFlagAliases(updates);
  // Prevent modifying slug
  delete normalizedUpdates.slug;

  Object.assign(gift, normalizedUpdates);
  await gift.save();

  return formatGift(gift);
};

/**
 * Admin: Toggles or deactivates a gift.
 */
export const deleteGift = async (idOrSlug) => {
  const gift = await findGiftByIdOrSlug(idOrSlug);
  if (!gift) {
    throw new ApiError(StatusCodes.NOT_FOUND, "Gift not found.");
  }
  gift.isActive = false;
  await gift.save();
  return { message: "Gift deactivated successfully.", id: gift._id };
};

/**
 * Toggles a gift as favorite for a user.
 */
export const toggleFavorite = async (userId, idOrSlug) => {
  const gift = await findGiftByIdOrSlug(idOrSlug);
  if (!gift) {
    throw new ApiError(StatusCodes.NOT_FOUND, "Gift not found.");
  }

  const existing = await Favorite.findOne({ userId, giftId: gift._id });
  if (existing) {
    await Favorite.deleteOne({ _id: existing._id });
    return {
      isFavorited: false,
      giftId: String(gift._id),
      giftSlug: gift.slug,
      gift: { ...formatGift(gift), isFavorited: false },
    };
  }

  await Favorite.create({
    userId,
    giftId: gift._id,
    giftSlug: gift.slug,
  });

  return {
    isFavorited: true,
    giftId: String(gift._id),
    giftSlug: gift.slug,
    gift: { ...formatGift(gift), isFavorited: true },
  };
};

/**
 * Retrieves all favorited gifts for a user.
 */
export const getUserFavorites = async (userId) => {
  const favorites = await Favorite.find({ userId })
    .sort({ createdAt: -1 })
    .populate("giftId")
    .lean();

  const gifts = favorites
    .filter((fav) => fav.giftId && fav.giftId.isActive !== false)
    .map((fav) => ({
      ...formatGift(fav.giftId),
      isFavorited: true,
      favoritedAt: fav.createdAt,
    }));

  return gifts;
};

/**
 * Normalizes gift document for consistent web and mobile client payloads.
 */
export const formatGift = (doc) => {
  if (!doc) return null;
  const isNewArrival =
    doc.isNewArrival !== undefined
      ? Boolean(doc.isNewArrival)
      : Boolean(doc.isNew);
  return {
    id: String(doc._id || doc.id),
    _id: String(doc._id || doc.id),
    customId: doc.customId || doc.id || "",
    name: doc.name,
    slug: doc.slug,
    description: doc.description || "",
    category: doc.category,
    subcategory: doc.subcategory || "",
    tags: doc.tags || [],
    coinPrice: doc.coinPrice,
    icon: doc.icon || "🎁",
    image: doc.image,
    thumbnail: doc.thumbnail || doc.image,
    animationAsset: doc.animationAsset || "",
    assetType: doc.assetType || "svg",
    isAnimated: Boolean(doc.isAnimated),
    isPremium: Boolean(doc.isPremium),
    isPopular: Boolean(doc.isPopular),
    isTrending: Boolean(doc.isTrending),
    isLimitedEdition: Boolean(doc.isLimitedEdition),
    isNewArrival,
    isNew: isNewArrival,
    isActive: Boolean(doc.isActive),
    displayOrder: doc.displayOrder || 0,
    rarity: doc.rarity || "common",
    gradient: doc.gradient || ["#8b5cf6", "#6d28d9"],
    badge: doc.badge || (doc.rarity ? doc.rarity.toUpperCase() : "COMMON"),
    color: doc.color || "",
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
};

/**
 * Ensures all 600 default gifts exist in MongoDB idempotently on server startup.
 */
export const ensureDefaultGiftsSeeded = async () => {
  try {
    const count = await Gift.countDocuments();
    if (count >= GIFTS.length) {
      return { success: true, count, seeded: false };
    }

    const bulkOps = GIFTS.map((item) => ({
      updateOne: {
        filter: { slug: item.slug },
        update: {
          $set: {
            name: item.name,
            customId: item.id || item.slug,
            description: item.description,
            category: item.category,
            subcategory: item.subcategory,
            tags: item.tags,
            icon: item.icon,
            image: item.image,
            thumbnail: item.thumbnail,
            animationAsset: item.animationAsset,
            assetType: item.assetType,
            isAnimated: item.isAnimated,
            isPremium: item.isPremium,
            isPopular: item.isPopular,
            isTrending: item.isTrending,
            isLimitedEdition: item.isLimitedEdition,
            isNewArrival: Boolean(item.isNewArrival ?? item.isNew),
            isActive: item.isActive !== false,
            displayOrder: item.displayOrder,
            rarity: item.rarity,
            gradient: item.gradient,
            badge: item.badge,
            color: item.color,
          },
          $setOnInsert: {
            coinPrice: item.coinPrice,
          },
        },
        upsert: true,
      },
    }));

    if (bulkOps.length > 0) {
      await Gift.bulkWrite(bulkOps, { ordered: false });
    }

    const totalInDb = await Gift.countDocuments();
    console.log(`[GiftCatalog] Verified gifts in database: ${totalInDb}/${GIFTS.length}`);
    return { success: true, count: totalInDb, seeded: true };
  } catch (err) {
    console.error("[GiftCatalog] Seed error:", err?.message || err);
    return { success: false, error: err?.message };
  }
};
