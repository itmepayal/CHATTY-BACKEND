import { Router } from "express";
import aiController from "../controllers/ai.controller.js";
import authMiddleware from "../../../middlewares/auth.middleware.js";
import { requireAiEnabled } from "../../../middlewares/feature-flags.middleware.js";
import {
  publicChatLimiter,
  toolsLimiter,
} from "../../../middlewares/rateLimit/index.js";
import {
  validateCorrectBody,
  validateRewriteBody,
  validateHinglishBody,
  validateChatbotBody,
} from "../validations/ai.validation.js";
import upload, { enforceTypeSizeLimit, autoCleanupMulterOnFailure } from "../../../middlewares/multer.middleware.js";

const router = Router();

// Public chatbot endpoint (enforces global aiAssistantEnabled + rate limiting)
router.post(
  "/chatbot",
  publicChatLimiter,
  requireAiEnabled,
  validateChatbotBody,
  aiController.chatbot,
);

// All subsequent AI endpoints require authentication and tool rate-limiting
router.use(authMiddleware, toolsLimiter);

/* Non-inference account history, usage telemetry & preference reads remain accessible */
router.get("/history", aiController.getHistory);
router.delete("/history/:id", aiController.deleteHistory);
router.get("/usage", aiController.getUsage);
router.get("/personalization/preferences", aiController.getPreferences);
router.patch("/personalization/preferences", aiController.updatePreferences);
router.get("/personalization/insights", aiController.getInsights);
router.delete("/personalization/memory", aiController.clearMemory);
router.get("/memory", aiController.getMemoryData);
router.patch("/memory/settings", aiController.updateMemorySettings);
router.get("/memory/export", aiController.exportAiData);
router.post("/memory/items", aiController.createMemoryItem);
router.delete("/memory/items/:id", aiController.deleteMemoryItem);
router.delete("/memory", aiController.purgeAiMemory);

router.use(requireAiEnabled);

/* 1. Messaging & Writing */
router.post("/correct", validateCorrectBody, aiController.correctEnglish);
router.post("/rewrite", validateRewriteBody, aiController.rewriteText);
router.post("/hinglish", validateHinglishBody, aiController.hinglishToEnglish);
router.post("/chat", aiController.chat);
router.post("/smart-reply", aiController.smartReply);
router.post("/compose", aiController.composeMessage);
router.post("/email", aiController.generateEmail);
router.post("/translate", aiController.translateMessage);
router.post("/language/detect", aiController.detectLanguage);
router.post("/summarize", aiController.summarizeMessage);
router.post("/conversation/summarize", aiController.summarizeConversation);
router.post("/conversation/digest", aiController.summarizeThreadDigest);
router.post("/sentiment", aiController.sentiment);

/* 1.5 Groups & Communities */
router.post("/group/summarize", aiController.groupSummarize);
router.post("/community/assistant", aiController.communityAssistant);
router.post("/group/announcement", aiController.groupAnnouncement);
router.get("/group/topics", aiController.groupTopics);

/* 2. Voice Studio */
router.post("/voice/transcribe", upload.single("audio"), enforceTypeSizeLimit, autoCleanupMulterOnFailure, aiController.transcribeAudio);
router.post("/voice/speech", aiController.synthesizeSpeech);
router.post("/voice/summarize", aiController.summarizeVoiceNote);

/* 3. Productivity & Tasks */
router.post("/productivity/tasks/extract", aiController.extractTasks);
router.post("/extract-tasks", aiController.extractTasks);
router.post("/detect-reminders", aiController.detectReminders);
router.get("/productivity/tasks", aiController.getUserTasks);
router.patch("/productivity/tasks/:id", aiController.updateTaskStatus);
router.post("/productivity/reminders", aiController.suggestReminders);
router.post("/productivity/calendar", aiController.extractCalendar);
router.get("/productivity/digest", aiController.getDailyDigest);
router.get("/daily-brief", aiController.getDailyBrief);

/* 4. Security & Moderation */
router.post("/security/spam", aiController.checkSpam);
router.post("/security/phishing", aiController.checkPhishing);
router.post("/security/privacy", aiController.scanPrivacyLeaks);
router.post("/security/moderate", aiController.moderateContent);

/* 5. Calling AI */
router.post("/calling/caption", aiController.callCaption);
router.post("/calling/summarize", aiController.summarizeCall);
router.post("/calling/minutes", aiController.meetingMinutes);
router.get("/calling/noise-profile", aiController.noiseProfile);

export default router;
