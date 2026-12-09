import { Router } from "express";
import authMiddleware from "../../../middlewares/auth.middleware.js";
import upload, {
  autoCleanupMulterOnFailure,
  handleMulterError,
} from "../../../middlewares/multer.middleware.js";
import { validate } from "../../../middlewares/validation/validate.middleware.js";
import * as badgeController from "../controllers/badge.controller.js";
import {
  adminRateLimiter,
  adminSensitiveActionRateLimiter,
  requireAdminAuth,
  requireAdminPermission,
  requireAdminStatus,
  requireSuperAdmin,
} from "../../admin/middleware/admin-auth.middleware.js";
import { PERMISSIONS } from "../../admin/rbac/permissions.registry.js";
import {
  awardBadgeSchema,
  bulkBadgeActionSchema,
  createBadgeSchema,
  deleteBadgeSchema,
  restoreAwardSchema,
  revokeBadgeSchema,
  updateAutomationConfigSchema,
  updateBadgeEligibilitySchema,
  updateBadgeSchema,
  updateBadgeStatusSchema,
} from "../validations/badge.validation.js";

const router = Router();

// Public / Authenticated catalog endpoints
router.get("/", authMiddleware, badgeController.getBadgesCatalog);
router.get("/catalog", authMiddleware, badgeController.getBadgesCatalog);
router.get("/my", authMiddleware, badgeController.getMyBadges);
router.get("/my/badges", authMiddleware, badgeController.getMyBadges);
router.get("/achievements", authMiddleware, badgeController.getMyAchievements);
router.get("/my/achievements", authMiddleware, badgeController.getMyAchievements);
router.post("/reconcile", authMiddleware, badgeController.reconcileMyAchievements);
router.get("/user/:userId", authMiddleware, badgeController.getUserBadges);

// User badge personalization
router.patch("/featured", authMiddleware, badgeController.setFeaturedBadge);
router.put("/featured", authMiddleware, badgeController.setFeaturedBadge);
router.post("/featured/:badgeId", authMiddleware, badgeController.setFeaturedBadge);
router.put("/featured/:badgeId", authMiddleware, badgeController.setFeaturedBadge);
router.patch("/visibility", authMiddleware, badgeController.updateBadgeVisibility);
router.put("/visibility", authMiddleware, badgeController.updateBadgeVisibility);

// ==========================================
// Zero-Trust Admin & Super Admin Governance Routes
// (Mounted BEFORE "/:badgeId" so "/admin/*" never collides with parameter route)
// ==========================================
const adminBase = [
  authMiddleware,
  requireAdminAuth,
  requireAdminStatus,
  adminRateLimiter,
];

router.get(
  "/admin/overview",
  ...adminBase,
  requireAdminPermission(PERMISSIONS.BADGES_MANAGE),
  badgeController.adminGetOverview,
);

router.get(
  "/admin/badges",
  ...adminBase,
  requireAdminPermission(PERMISSIONS.BADGES_MANAGE),
  badgeController.adminListBadges,
);

router.get(
  "/admin/badges/:badgeId",
  ...adminBase,
  requireAdminPermission(PERMISSIONS.BADGES_MANAGE),
  badgeController.adminGetBadgeDetail,
);

router.get(
  "/admin/badges/:badgeId/recipients",
  ...adminBase,
  requireAdminPermission(PERMISSIONS.BADGES_MANAGE),
  badgeController.adminGetBadgeRecipients,
);

router.post(
  "/admin/create",
  ...adminBase,
  adminSensitiveActionRateLimiter,
  requireAdminPermission(PERMISSIONS.BADGES_MANAGE),
  validate(createBadgeSchema, "body"),
  badgeController.adminCreateBadge,
);

router.post(
  "/admin/badges",
  ...adminBase,
  adminSensitiveActionRateLimiter,
  requireAdminPermission(PERMISSIONS.BADGES_MANAGE),
  validate(createBadgeSchema, "body"),
  badgeController.adminCreateBadge,
);

router.post(
  "/admin/upload-artwork",
  ...adminBase,
  adminSensitiveActionRateLimiter,
  requireAdminPermission(PERMISSIONS.BADGES_MANAGE),
  autoCleanupMulterOnFailure,
  upload.single("artwork"),
  handleMulterError,
  badgeController.adminUploadBadgeArtwork,
);

router.patch(
  "/admin/badges/:badgeId",
  ...adminBase,
  adminSensitiveActionRateLimiter,
  requireAdminPermission(PERMISSIONS.BADGES_MANAGE),
  validate(updateBadgeSchema, "body"),
  badgeController.adminUpdateBadge,
);

router.patch(
  "/admin/badges/:badgeId/status",
  ...adminBase,
  adminSensitiveActionRateLimiter,
  requireAdminPermission(PERMISSIONS.BADGES_MANAGE),
  validate(updateBadgeStatusSchema, "body"),
  badgeController.adminUpdateBadgeStatus,
);

router.patch(
  "/admin/badges/:badgeId/eligibility",
  ...adminBase,
  adminSensitiveActionRateLimiter,
  requireAdminPermission(PERMISSIONS.BADGES_MANAGE),
  validate(updateBadgeEligibilitySchema, "body"),
  badgeController.adminUpdateBadgeEligibility,
);

router.post(
  "/admin/badges/bulk",
  ...adminBase,
  adminSensitiveActionRateLimiter,
  requireAdminPermission(PERMISSIONS.BADGES_MANAGE),
  validate(bulkBadgeActionSchema, "body"),
  badgeController.adminBulkBadgeAction,
);

router.delete(
  "/admin/badges/:badgeId",
  ...adminBase,
  adminSensitiveActionRateLimiter,
  requireSuperAdmin,
  requireAdminPermission(PERMISSIONS.BADGES_MANAGE),
  validate(deleteBadgeSchema, "body"),
  badgeController.adminDeleteBadge,
);

router.get(
  "/admin/users/search",
  ...adminBase,
  requireAdminPermission(PERMISSIONS.BADGES_MANAGE),
  badgeController.adminSearchUsers,
);

router.get(
  "/admin/users/:userId/badges",
  ...adminBase,
  requireAdminPermission(PERMISSIONS.BADGES_MANAGE),
  badgeController.adminGetUserBadgeProfile,
);

router.get(
  "/admin/awards",
  ...adminBase,
  requireAdminPermission(PERMISSIONS.BADGES_MANAGE),
  badgeController.adminListAwards,
);

router.post(
  "/admin/award",
  ...adminBase,
  adminSensitiveActionRateLimiter,
  requireAdminPermission(PERMISSIONS.BADGES_MANAGE),
  validate(awardBadgeSchema, "body"),
  badgeController.adminAwardBadge,
);

router.post(
  "/admin/revoke",
  ...adminBase,
  adminSensitiveActionRateLimiter,
  requireAdminPermission(PERMISSIONS.BADGES_MANAGE),
  validate(revokeBadgeSchema, "body"),
  badgeController.adminRevokeBadge,
);

router.post(
  "/admin/awards/:userBadgeId/restore",
  ...adminBase,
  adminSensitiveActionRateLimiter,
  requireAdminPermission(PERMISSIONS.BADGES_MANAGE),
  validate(restoreAwardSchema, "body"),
  badgeController.adminRestoreAward,
);

router.post(
  "/admin/restore-award",
  ...adminBase,
  adminSensitiveActionRateLimiter,
  requireAdminPermission(PERMISSIONS.BADGES_MANAGE),
  validate(restoreAwardSchema, "body"),
  badgeController.adminRestoreAward,
);

router.get(
  "/admin/automation",
  ...adminBase,
  requireAdminPermission(PERMISSIONS.BADGES_MANAGE),
  badgeController.adminGetAutomation,
);

router.patch(
  "/admin/automation",
  ...adminBase,
  adminSensitiveActionRateLimiter,
  requireSuperAdmin,
  requireAdminPermission(PERMISSIONS.BADGES_MANAGE),
  validate(updateAutomationConfigSchema, "body"),
  badgeController.adminUpdateAutomation,
);

router.get(
  "/admin/audit-logs",
  ...adminBase,
  requireAdminPermission([PERMISSIONS.BADGES_MANAGE, PERMISSIONS.AUDIT_READ]),
  badgeController.adminGetAuditLogs,
);

// Public single badge detail lookup (placed AFTER /admin/*)
router.get("/:badgeId", authMiddleware, badgeController.getBadgeDetails);

export default router;
