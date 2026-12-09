import express from "express";

import messageController from "../controllers/messages.controller.js";
import authMiddleware from "../../../middlewares/auth.middleware.js";
import { requireTrustedDevice } from "../../../middlewares/device-trust.middleware.js";
import requireChatUnlocked from "../../../middlewares/chat-lock.middleware.js";

import upload, {
  enforceTypeSizeLimit,
  autoCleanupMulterOnFailure,
  handleMulterError,
} from "../../../middlewares/multer.middleware.js";

import {
  sendMessageLimiter,
  reactLimiter,
  forwardLimiter,
  reportLimiter,
  settingsLimiter,
} from "../../../middlewares/rateLimit/index.js";

const router = express.Router();

router.use(authMiddleware, requireTrustedDevice);

router.get("/", messageController.getUsersForSidebar);

router.post("/location/share", settingsLimiter, messageController.startShare);
router.patch(
  "/location/stop/:id",
  settingsLimiter,
  messageController.stopShare,
);
router.get("/location/active", messageController.getActiveShares);

router.get("/scheduled", messageController.getScheduled);
router.get("/search/:id", requireChatUnlocked("id"), messageController.searchMessages);
router.get("/pinned/:id", requireChatUnlocked("id"), messageController.getPinned);
router.get("/disappearing/:id", requireChatUnlocked("id"), messageController.getDisappearing);

router.get("/:id", requireChatUnlocked("id"), messageController.getMessage);

router.post(
  "/send/:id",
  sendMessageLimiter,
  upload.single("image"),
  autoCleanupMulterOnFailure,
  enforceTypeSizeLimit,
  messageController.sendMessage,
);

router.post(
  "/schedule/:id",
  sendMessageLimiter,
  messageController.scheduleMessage,
);
router.patch("/scheduled/:scheduleId", messageController.updateScheduled);
router.delete("/scheduled/:scheduleId", messageController.cancelScheduled);
router.post(
  "/scheduled/:scheduleId/send-now",
  sendMessageLimiter,
  messageController.sendScheduledNow,
);
router.post(
  "/scheduled/:scheduleId/send",
  sendMessageLimiter,
  messageController.sendScheduledNow,
);

router.post(
  "/forward/:messageId",
  forwardLimiter,
  messageController.forwardMessage,
);

router.patch(
  "/edit/:messageId",
  sendMessageLimiter,
  messageController.editMessage,
);

router.patch("/pin/:messageId", messageController.togglePin);

router.patch("/seen/:id", messageController.markMessagesSeen);

router.patch("/react/:messageId", reactLimiter, messageController.reactMessage);

router.put(
  "/disappearing/:id",
  settingsLimiter,
  messageController.setDisappearing,
);

router.post("/report/:id", reportLimiter, messageController.reportUser);

router.patch("/archive/:id", settingsLimiter, messageController.setArchive);

router.delete(
  "/delete-for-me/:messageId",
  messageController.deleteMessageForMe,
);
router.delete(
  "/delete-for-everyone/:messageId",
  messageController.deleteMessageForEveryone,
);

router.use(handleMulterError);

export default router;
