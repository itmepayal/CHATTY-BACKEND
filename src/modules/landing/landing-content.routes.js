import { Router } from "express";
import { getPublicLanding, getAdminLanding, putDraft, publish, unpublish, landingDraftSchema } from "./landing-content.controller.js";
import authMiddleware from "../../middlewares/auth.middleware.js";
import { requireAdminAuth, requireAdminStatus, requireAdminPermission, requireRecentMfa } from "../admin/middleware/admin-auth.middleware.js";
import { validate } from "../../middlewares/validation/validate.middleware.js";
import { PERMISSIONS } from "../admin/rbac/permissions.registry.js";

const router = Router();
router.get("/public", getPublicLanding);
router.use("/admin", authMiddleware, requireAdminAuth, requireAdminStatus);
router.get("/admin", requireAdminPermission(PERMISSIONS.LANDING_CONTENT_READ), getAdminLanding);
router.put("/admin/draft", requireAdminPermission(PERMISSIONS.LANDING_CONTENT_UPDATE), validate(landingDraftSchema, "body"), putDraft);
router.post("/admin/publish", requireAdminPermission(PERMISSIONS.LANDING_CONTENT_PUBLISH), requireRecentMfa, publish);
router.post("/admin/unpublish", requireAdminPermission(PERMISSIONS.LANDING_CONTENT_PUBLISH), requireRecentMfa, unpublish);
export default router;
