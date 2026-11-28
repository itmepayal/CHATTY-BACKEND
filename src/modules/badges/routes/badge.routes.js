import { Router } from "express";
import authMiddleware from "../../../middlewares/auth.middleware.js";
import * as badgeController from "../controllers/badge.controller.js";
import ApiError from "../../../shared/errors/api-error.js";
import { StatusCodes } from "http-status-codes";
import { auditOnSuccess } from "../../admin/middleware/admin-audit-hook.middleware.js";
import {
  userHasAnyPermission,
  getNormalizedUserAdminRoles,
  isAdminAccount,
} from "../../admin/rbac/permission.service.js";
import { PERMISSIONS } from "../../admin/rbac/permissions.registry.js";

const router = Router();

// Middleware to verify admin privileges
const requireAdmin = (req, _res, next) => {
  if (!isAdminAccount(req.user) || req.user?.status !== "active") {
    throw new ApiError(StatusCodes.FORBIDDEN, "Admin privileges required.");
  }
  const roles = getNormalizedUserAdminRoles(req.user);
  if (roles.length > 0 && !userHasAnyPermission(req.user, PERMISSIONS.BADGES_MANAGE)) {
    throw new ApiError(StatusCodes.FORBIDDEN, "Missing permission (badges.manage).");
  }
  next();
};

// Public / Authenticated catalog endpoints
router.get("/", authMiddleware, badgeController.getBadgesCatalog);
router.get("/catalog", authMiddleware, badgeController.getBadgesCatalog);
router.get("/my", authMiddleware, badgeController.getMyBadges);
router.get("/my/badges", authMiddleware, badgeController.getMyBadges);
router.get("/achievements", authMiddleware, badgeController.getMyAchievements);
router.get("/my/achievements", authMiddleware, badgeController.getMyAchievements);
router.get("/user/:userId", authMiddleware, badgeController.getUserBadges);
router.get("/:badgeId", authMiddleware, badgeController.getBadgeDetails);

// User badge personalization
router.patch("/featured", authMiddleware, badgeController.setFeaturedBadge);
router.put("/featured", authMiddleware, badgeController.setFeaturedBadge);
router.post("/featured/:badgeId", authMiddleware, badgeController.setFeaturedBadge);
router.put("/featured/:badgeId", authMiddleware, badgeController.setFeaturedBadge);
router.patch("/visibility", authMiddleware, badgeController.updateBadgeVisibility);
router.put("/visibility", authMiddleware, badgeController.updateBadgeVisibility);

// Admin endpoints
router.get("/admin/audit-logs", authMiddleware, requireAdmin, badgeController.adminGetAuditLogs);
router.post("/admin/create", authMiddleware, requireAdmin, auditOnSuccess("badge.create", "badge"), badgeController.adminCreateBadge);
router.post("/admin/award", authMiddleware, requireAdmin, auditOnSuccess("badge.award", "badge"), badgeController.adminAwardBadge);
router.post("/admin/revoke", authMiddleware, requireAdmin, auditOnSuccess("badge.revoke", "badge"), badgeController.adminRevokeBadge);

export default router;
