import { Router } from "express";
import authMiddleware from "../../../middlewares/auth.middleware.js";
import * as giftController from "../controllers/gift.controller.js";
import ApiError from "../../../shared/errors/api-error.js";
import { StatusCodes } from "http-status-codes";
import { auditOnSuccess } from "../../admin/middleware/admin-audit-hook.middleware.js";
import {
  userHasAnyPermission,
  getNormalizedUserAdminRoles,
  isAdminAccount,
} from "../../admin/rbac/permission.service.js";
import { PERMISSIONS } from "../../admin/rbac/permissions.registry.js";
import * as coinEconomyController from "../controllers/coin-economy.controller.js";
import { strictLimiter } from "../../../middlewares/rateLimit/index.js";

const router = Router();

const requireAdmin = (req, res, next) => {
  if (!isAdminAccount(req.user) || req.user?.status !== "active") {
    throw new ApiError(
      StatusCodes.FORBIDDEN,
      "Administrative privileges required.",
    );
  }
  const roles = getNormalizedUserAdminRoles(req.user);
  if (roles.length > 0 && !userHasAnyPermission(req.user, PERMISSIONS.GIFTS_MANAGE)) {
    throw new ApiError(
      StatusCodes.FORBIDDEN,
      "Missing permission (gifts.manage).",
    );
  }
  next();
};

// Public / Authenticated catalog discovery routes
router.get("/", giftController.getCatalog);
router.get("/categories", giftController.getCategories);
router.get("/featured", giftController.getFeatured);
router.get("/collection/:userId", giftController.getUserCollection);

// User Wallet routes (Requires Auth)
router.get("/wallet/me", authMiddleware, giftController.getMyWallet);
router.get("/wallet/rewards", authMiddleware, coinEconomyController.getRewards);
router.post(
  "/wallet/claim-daily-bonus",
  authMiddleware,
  giftController.claimBonus,
);
router.post("/wallet/check-in", authMiddleware, strictLimiter, coinEconomyController.claimCheckIn);
router.post("/wallet/campaigns/:campaignId/claim", authMiddleware, strictLimiter, coinEconomyController.claimCampaign);
router.get(
  "/wallet/transactions",
  authMiddleware,
  giftController.getTransactions,
);
router.get(
  "/wallet/transactions/:id",
  authMiddleware,
  giftController.getTransactionDetail,
);

// Gifting Actions & History (Requires Auth)
router.post("/send", authMiddleware, giftController.sendGift);
router.get("/history/sent", authMiddleware, giftController.getSentHistory);
router.get(
  "/history/received",
  authMiddleware,
  giftController.getReceivedHistory,
);

// Favorites (Requires Auth) - Must be registered before /:idOrSlug
router.get("/favorites", authMiddleware, giftController.getFavorites);
router.post("/favorites/toggle/:idOrSlug", authMiddleware, giftController.toggleFavorite);
router.post("/:idOrSlug/favorite", authMiddleware, giftController.toggleFavorite);

// Single gift by ID or slug
router.get("/:idOrSlug", giftController.getGift);

// Admin Marketplace Management
router.post("/admin", authMiddleware, requireAdmin, auditOnSuccess("gift.create", "gift"), giftController.adminCreateGift);
router.patch(
  "/admin/:id",
  authMiddleware,
  requireAdmin,
  auditOnSuccess("gift.update", "gift"),
  giftController.adminUpdateGift,
);
router.delete(
  "/admin/:id",
  authMiddleware,
  requireAdmin,
  auditOnSuccess("gift.delete", "gift"),
  giftController.adminDeleteGift,
);
router.post(
  "/admin/credit-wallet",
  authMiddleware,
  strictLimiter,
  requireAdmin,
  auditOnSuccess("wallet.credit", "gift"),
  giftController.adminCreditCoins,
);
router.post(
  "/admin/wallet/credit",
  authMiddleware,
  strictLimiter,
  requireAdmin,
  auditOnSuccess("wallet.credit", "gift"),
  giftController.adminCreditCoins,
);

export default router;
