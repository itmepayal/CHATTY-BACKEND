import { Router } from "express";
import aiController from "../controllers/ai.controller.js";
import authMiddleware from "../../../middlewares/auth.middleware.js";
import { toolsLimiter } from "../../../middlewares/rateLimit/index.js";

const router = Router();
router.use(authMiddleware, toolsLimiter);
router.get("/push-public-key", aiController.getReminderPushKey);
router.get("/", aiController.getUserReminders);
router.post("/", aiController.createUserReminder);
router.patch("/:id", aiController.updateUserReminder);
router.delete("/:id", aiController.deleteUserReminder);
router.post("/:id/snooze", aiController.snoozeUserReminder);
router.post("/:id/complete", aiController.completeUserReminder);
export default router;
