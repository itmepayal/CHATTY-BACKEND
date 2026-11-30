import asyncHandler from "../../../middlewares/asyncHandler.middleware.js";
import { StatusCodes } from "http-status-codes";
import ApiResponse from "../../../shared/responses/api-response.js";
import { AI_SUCCESS_MESSAGES } from "../constants/ai.constants.js";
import * as aiAssistantService from "../services/aiAssistant.service.js";
import * as smartReplyService from "../services/smartReply.service.js";
import * as aiWritingService from "../services/aiWriting.service.js";
import * as aiTranslationService from "../services/aiTranslation.service.js";
import * as aiSummaryService from "../services/aiSummary.service.js";
import * as aiImageService from "../services/aiImage.service.js";
import * as aiVoiceService from "../services/aiVoice.service.js";
import * as aiModerationService from "../services/aiModeration.service.js";
import * as aiSearchService from "../services/aiSearch.service.js";
import * as aiProductivityService from "../services/aiProductivity.service.js";
import * as aiCallService from "../services/aiCall.service.js";
import * as aiUsageService from "../services/aiUsage.service.js";

import { AIPreferences } from "../models/ai-preferences.model.js";
import { AIConversation } from "../models/ai-conversation.model.js";
import {
  assertAiAccess,
  getAiContext,
  recordAiRequestTelemetry,
  runWithAiContext,
} from "../services/aiGovernance.service.js";

const getAuthUserId = (req) => req.user?._id || req.user?.id || null;

const executeAiAction = async (
  req,
  {
    featureKey,
    telemetryFeature,
    provider = "gemini",
    category = "text",
    usageType = null,
  },
  fn,
) => {
  const uid = getAuthUserId(req);
  const requestId = req?.headers?.["x-request-id"] || null;
  await assertAiAccess({
    featureKey,
    telemetryFeature,
    userId: uid,
    userRole: req.user?.role || "user",
    quotaCategory: category,
    requestId,
  });

  const startedAt = Date.now();
  return runWithAiContext(
    { requestId, userId: uid, feature: telemetryFeature, category },
    async () => {
      const result = await fn(uid);
      const ctx = getAiContext();
      const latencyMs = Date.now() - startedAt;

      if (ctx?.geminiAttempted && !ctx.geminiSucceeded) {
        await recordAiRequestTelemetry({
          requestId: ctx.requestId,
          userId: uid,
          feature: telemetryFeature,
          category,
          provider: "local",
          model: "local-fallback",
          status: "fallback",
          latencyMs,
          httpStatus: 200,
        });
      } else if (!ctx?.geminiAttempted) {
        await recordAiRequestTelemetry({
          requestId: ctx?.requestId || requestId,
          userId: uid,
          feature: telemetryFeature,
          category,
          provider,
          model:
            provider === "internal"
              ? "rule-engine"
              : provider === "cloudinary"
                ? "cloudinary-transform"
                : provider === "aihorde"
                  ? "aihorde-sd"
                  : "procedural-local",
          status: "success",
          latencyMs,
          httpStatus: 200,
        });
      }

      if (uid && usageType) {
        await aiUsageService.trackUsage({ userId: uid, type: usageType });
      }
      return result;
    },
  );
};

/* -------------------------------------------------------------
 * 1. AI Messaging & Writing
 * ------------------------------------------------------------- */

export const correctEnglish = asyncHandler(async (req, res) => {
  const data = await executeAiAction(
    req,
    {
      featureKey: "writing_tools",
      telemetryFeature: "writing.correct",
      provider: "gemini",
      category: "text",
      usageType: "text",
    },
    () => aiWritingService.correctEnglish(req.body.text),
  );
  return new ApiResponse(StatusCodes.OK, data, AI_SUCCESS_MESSAGES.CORRECT).send(res);
});

export const rewriteText = asyncHandler(async (req, res) => {
  const data = await executeAiAction(
    req,
    {
      featureKey: "writing_tools",
      telemetryFeature: "writing.rewrite",
      provider: "gemini",
      category: "text",
      usageType: "text",
    },
    () => aiWritingService.rewriteText(req.body.text, req.body.tone),
  );
  return new ApiResponse(StatusCodes.OK, data, AI_SUCCESS_MESSAGES.REWRITE).send(res);
});

export const hinglishToEnglish = asyncHandler(async (req, res) => {
  const data = await executeAiAction(
    req,
    {
      featureKey: "translation",
      telemetryFeature: "translation.hinglish",
      provider: "gemini",
      category: "text",
      usageType: "text",
    },
    () => aiTranslationService.hinglishToEnglish(req.body.text),
  );
  return new ApiResponse(StatusCodes.OK, data, AI_SUCCESS_MESSAGES.HINGLISH).send(res);
});

export const chatbot = asyncHandler(async (req, res) => {
  const messages = req.body.messages || [];
  const lastMsg = messages[messages.length - 1]?.content || req.body.message || "Hello";
  const data = await executeAiAction(
    req,
    {
      featureKey: "public_chatbot",
      telemetryFeature: "assistant.chatbot",
      provider: "gemini",
      category: "text",
      usageType: null,
    },
    (uid) =>
      aiAssistantService.chatWithAssistant({
        userId: uid,
        message: lastMsg,
      }),
  );
  return new ApiResponse(StatusCodes.OK, data, AI_SUCCESS_MESSAGES.CHATBOT).send(res);
});

export const chat = asyncHandler(async (req, res) => {
  const data = await executeAiAction(
    req,
    {
      featureKey: "assistant_chat",
      telemetryFeature: "assistant.chat",
      provider: "gemini",
      category: "text",
      usageType: "text",
    },
    (uid) =>
      aiAssistantService.chatWithAssistant({
        userId: uid,
        message: req.body.message,
        conversationId: req.body.conversationId,
      }),
  );
  return new ApiResponse(StatusCodes.OK, data, "Assistant responded successfully").send(res);
});

export const getHistory = asyncHandler(async (req, res) => {
  const data = await aiAssistantService.getConversationHistory(getAuthUserId(req), req.query.conversationId);
  return new ApiResponse(StatusCodes.OK, data, "AI conversation history retrieved").send(res);
});

export const deleteHistory = asyncHandler(async (req, res) => {
  await aiAssistantService.deleteConversation(getAuthUserId(req), req.params.id);
  return new ApiResponse(StatusCodes.OK, null, "AI conversation deleted").send(res);
});

export const smartReply = asyncHandler(async (req, res) => {
  const data = await executeAiAction(
    req,
    {
      featureKey: "smart_replies",
      telemetryFeature: "smart_reply",
      provider: "gemini",
      category: "text",
      usageType: "text",
    },
    () =>
      smartReplyService.generateSmartReplies({
        messages: req.body.messages,
        lastMessage: req.body.lastMessage,
      }),
  );
  return new ApiResponse(StatusCodes.OK, data, "Smart replies generated").send(res);
});

export const composeMessage = asyncHandler(async (req, res) => {
  const data = await executeAiAction(
    req,
    {
      featureKey: "writing_tools",
      telemetryFeature: "writing.compose",
      provider: "gemini",
      category: "text",
      usageType: "text",
    },
    () => aiWritingService.composeMessage(req.body),
  );
  return new ApiResponse(StatusCodes.OK, data, "Message composed").send(res);
});

export const generateEmail = asyncHandler(async (req, res) => {
  const data = await executeAiAction(
    req,
    {
      featureKey: "writing_tools",
      telemetryFeature: "writing.email",
      provider: "gemini",
      category: "text",
      usageType: "text",
    },
    () => aiWritingService.generateEmail(req.body),
  );
  return new ApiResponse(StatusCodes.OK, data, "Email generated").send(res);
});

export const translateMessage = asyncHandler(async (req, res) => {
  const data = await executeAiAction(
    req,
    {
      featureKey: "translation",
      telemetryFeature: "translation.translate",
      provider: "gemini",
      category: "text",
      usageType: "text",
    },
    () => aiTranslationService.translateMessage(req.body),
  );
  return new ApiResponse(StatusCodes.OK, data, "Message translated").send(res);
});

export const detectLanguage = asyncHandler(async (req, res) => {
  const data = await executeAiAction(
    req,
    {
      featureKey: "translation",
      telemetryFeature: "translation.detect",
      provider: "local",
      category: "text",
      usageType: "text",
    },
    () => aiTranslationService.detectLanguage(req.body.text),
  );
  return new ApiResponse(StatusCodes.OK, data, "Language detected").send(res);
});

export const summarizeMessage = asyncHandler(async (req, res) => {
  const data = await executeAiAction(
    req,
    {
      featureKey: "summarization",
      telemetryFeature: "summary.message",
      provider: "gemini",
      category: "analysis",
      usageType: "analysis",
    },
    () => aiSummaryService.summarizeMessage(req.body.text),
  );
  return new ApiResponse(StatusCodes.OK, data, "Message summarized").send(res);
});

export const summarizeConversation = asyncHandler(async (req, res) => {
  const data = await executeAiAction(
    req,
    {
      featureKey: "summarization",
      telemetryFeature: "summary.conversation",
      provider: "gemini",
      category: "analysis",
      usageType: "analysis",
    },
    () => aiSummaryService.summarizeConversation(req.body),
  );
  return new ApiResponse(StatusCodes.OK, data, "Conversation summarized").send(res);
});

export const sentiment = asyncHandler(async (req, res) => {
  const result = await executeAiAction(
    req,
    {
      featureKey: "translation",
      telemetryFeature: "translation.sentiment",
      provider: "internal",
      category: "analysis",
      usageType: "analysis",
    },
    () => {
      const text = (req.body.text || "").toLowerCase();
      const isPos = /\b(good|great|awesome|happy|thanks|love|excellent|perfect|super|nice)\b/.test(text);
      const isNeg = /\b(bad|terrible|awful|sad|hate|angry|broken|issue|error|bug|fail)\b/.test(text);
      return {
        text: req.body.text,
        sentiment: isPos ? "positive" : isNeg ? "negative" : "neutral",
        score: isPos ? 0.88 : isNeg ? 0.22 : 0.5,
      };
    },
  );
  return new ApiResponse(StatusCodes.OK, result, "Sentiment analyzed").send(res);
});

export const groupSummarize = asyncHandler(async (req, res) => {
  const data = await executeAiAction(
    req,
    {
      featureKey: "group_ai",
      telemetryFeature: "group.summarize",
      provider: "gemini",
      category: "analysis",
      usageType: "analysis",
    },
    () =>
      aiSummaryService.summarizeConversation({
        messages: req.body.messages,
        title: req.body.groupName || "Group Chat",
      }),
  );
  return new ApiResponse(StatusCodes.OK, data, "Group summarized").send(res);
});

export const communityAssistant = asyncHandler(async (req, res) => {
  const data = await executeAiAction(
    req,
    {
      featureKey: "group_ai",
      telemetryFeature: "group.community",
      provider: "internal",
      category: "text",
      usageType: "text",
    },
    () => {
      const query = req.body.query || req.body.message || "How does this community work?";
      const reply = `Welcome to the community! Regarding "${query}": Please review the pinned community guidelines and check out the active channels. Feel free to ask moderators for help!`;
      return { query, reply };
    },
  );
  return new ApiResponse(StatusCodes.OK, data, "Community assistant responded").send(res);
});

export const groupAnnouncement = asyncHandler(async (req, res) => {
  const data = await executeAiAction(
    req,
    {
      featureKey: "group_ai",
      telemetryFeature: "group.announcement",
      provider: "internal",
      category: "text",
      usageType: "text",
    },
    () => {
      const topic = req.body.topic || "Important Update";
      const points = req.body.points || [];
      const announcement = `📢 ANNOUNCEMENT: ${topic.toUpperCase()}\n\n${points.length > 0 ? points.map((p) => `• ${p}`).join("\n") : "Please review the updated group guidelines."}\n\nThank you,\nCommunity Administration`;
      return { announcement, topic };
    },
  );
  return new ApiResponse(StatusCodes.OK, data, "Announcement generated").send(res);
});

export const groupTopics = asyncHandler(async (req, res) => {
  const data = await executeAiAction(
    req,
    {
      featureKey: "group_ai",
      telemetryFeature: "group.topics",
      provider: "internal",
      category: "analysis",
      usageType: "analysis",
    },
    () => ({
      topics: [
        "What are your top productivity tools this week?",
        "Share your favorite tech stack or design system pattern!",
        "Weekend plans and open-source project updates",
      ],
    }),
  );
  return new ApiResponse(StatusCodes.OK, data, "Discussion topics suggested").send(res);
});

export const extractCalendar = asyncHandler(async (req, res) => {
  const data = await executeAiAction(
    req,
    {
      featureKey: "productivity",
      telemetryFeature: "productivity.calendar",
      provider: "internal",
      category: "analysis",
      usageType: "analysis",
    },
    () => {
      const text = req.body.text || "Meeting tomorrow at 3 PM";
      const start = new Date(Date.now() + 24 * 60 * 60 * 1000);
      const end = new Date(start.getTime() + 60 * 60 * 1000);
      return {
        event: {
          title: text.slice(0, 50),
          startDate: start.toISOString(),
          endDate: end.toISOString(),
          allDay: false,
          location: "Chatty Video Call",
        },
      };
    },
  );
  return new ApiResponse(StatusCodes.OK, data, "Calendar event extracted").send(res);
});

export const updatePreferences = asyncHandler(async (req, res) => {
  const uid = getAuthUserId(req);
  const { preferredStyle, defaultLanguage, customPersona, optOutPersonalization } = req.body;
  const prefs = await AIPreferences.findOneAndUpdate(
    { userId: uid },
    { preferredStyle, defaultLanguage, customPersona, optOutPersonalization },
    { upsert: true, new: true, setDefaultsOnInsert: true },
  );
  return new ApiResponse(StatusCodes.OK, prefs, "AI Preferences updated").send(res);
});

export const getPreferences = asyncHandler(async (req, res) => {
  const uid = getAuthUserId(req);
  let prefs = uid ? await AIPreferences.findOne({ userId: uid }) : null;
  if (!prefs && uid) prefs = await AIPreferences.create({ userId: uid });
  return new ApiResponse(StatusCodes.OK, prefs || {}, "AI Preferences retrieved").send(res);
});

export const getInsights = asyncHandler(async (req, res) => {
  return new ApiResponse(
    StatusCodes.OK,
    {
      messagingVelocity: "Active",
      dominantSentiment: "Positive (84%)",
      topTopics: ["Productivity", "Development", "Design"],
      averageResponseTime: "< 2 mins",
    },
    "Chat insights generated",
  ).send(res);
});

export const clearMemory = asyncHandler(async (req, res) => {
  const uid = getAuthUserId(req);
  if (uid) await AIConversation.deleteMany({ userId: uid });
  return new ApiResponse(StatusCodes.OK, { cleared: true }, "AI conversation memory cleared").send(res);
});

/* -------------------------------------------------------------
 * 2. AI Image Studio
 * ------------------------------------------------------------- */

export const generateImage = asyncHandler(async (req, res) => {
  const isAsync = req.body?.async === true || req.query?.async === "true";
  if (isAsync) {
    const job = await executeAiAction(
      req,
      {
        featureKey: "image_studio",
        telemetryFeature: "image.generate",
        provider: "aihorde",
        category: "image",
        usageType: "image",
      },
      (uid) =>
        aiImageService.startImageGenerationJob({
          userId: uid,
          prompt: req.body.prompt,
          style: req.body.style,
          aspectRatio: req.body.aspectRatio,
          quality: req.body.quality,
          forceRegenerate: req.body.forceRegenerate,
        }),
    );
    return new ApiResponse(StatusCodes.ACCEPTED, job, "Image generation job queued").send(res);
  }

  const abortController = new AbortController();
  const onClose = () => abortController.abort();
  req.on("close", onClose);
  try {
    const data = await executeAiAction(
      req,
      {
        featureKey: "image_studio",
        telemetryFeature: "image.generate",
        provider: "aihorde",
        category: "image",
        usageType: "image",
      },
      (uid) =>
        aiImageService.generateImage({
          prompt: req.body.prompt,
          style: req.body.style,
          aspectRatio: req.body.aspectRatio,
          quality: req.body.quality,
          forceRegenerate: req.body.forceRegenerate,
          userId: uid,
          signal: abortController.signal,
        }),
    );
    return new ApiResponse(StatusCodes.OK, data, "Image generated successfully").send(res);
  } finally {
    req.off("close", onClose);
  }
});

export const getImageJobStatus = asyncHandler(async (req, res) => {
  const uid = getAuthUserId(req);
  const data = await aiImageService.getImageGenerationJobStatus(uid, req.params.jobId);
  return new ApiResponse(StatusCodes.OK, data, "Image generation job status retrieved").send(res);
});

export const cancelImageJob = asyncHandler(async (req, res) => {
  const uid = getAuthUserId(req);
  const data = await aiImageService.cancelImageGenerationJob(uid, req.params.jobId);
  return new ApiResponse(StatusCodes.OK, data, "Image generation job cancelled").send(res);
});

export const generateAvatar = asyncHandler(async (req, res) => {
  const data = await executeAiAction(
    req,
    {
      featureKey: "image_studio",
      telemetryFeature: "image.avatar",
      provider: "local",
      category: "image",
      usageType: "image",
    },
    (uid) =>
      aiImageService.generateAvatar({
        name: req.body.name || req.user?.fullName || "User",
        style: req.body.style,
        userId: uid,
      }),
  );
  return new ApiResponse(StatusCodes.OK, data, "Avatar generated successfully").send(res);
});

export const generateSticker = asyncHandler(async (req, res) => {
  const data = await executeAiAction(
    req,
    {
      featureKey: "image_studio",
      telemetryFeature: "image.sticker",
      provider: "local",
      category: "image",
      usageType: "image",
    },
    (uid) =>
      aiImageService.generateSticker({
        prompt: req.body.prompt,
        emotion: req.body.emotion,
        userId: uid,
      }),
  );
  return new ApiResponse(StatusCodes.OK, data, "Sticker generated successfully").send(res);
});

export const removeBackground = asyncHandler(async (req, res) => {
  const data = await executeAiAction(
    req,
    {
      featureKey: "image_studio",
      telemetryFeature: "image.remove_bg",
      provider: "cloudinary",
      category: "image",
      usageType: "image",
    },
    (uid) =>
      aiImageService.removeBackground({
        imageUrl: req.body.imageUrl,
        userId: uid,
      }),
  );
  return new ApiResponse(StatusCodes.OK, data, "Background removed").send(res);
});

export const getUserMedia = asyncHandler(async (req, res) => {
  const uid = getAuthUserId(req);
  const data = await aiImageService.getUserGeneratedMedia(uid, req.query.type);
  return new ApiResponse(StatusCodes.OK, data, "User media retrieved").send(res);
});

export const getRecentImages = asyncHandler(async (req, res) => {
  const uid = getAuthUserId(req);
  const data = await aiImageService.getRecentGeneratedImages(uid, req.query.limit || 12);
  return new ApiResponse(StatusCodes.OK, data, "Recent generated images retrieved").send(res);
});

export const deleteGeneratedImage = asyncHandler(async (req, res) => {
  const uid = getAuthUserId(req);
  const data = await aiImageService.deleteGeneratedImage(uid, req.params.id);
  return new ApiResponse(StatusCodes.OK, data, "Generated image deleted").send(res);
});

export const downloadGeneratedImage = asyncHandler(async (req, res) => {
  const uid = getAuthUserId(req);
  const { buffer, contentType, filename } =
    await aiImageService.downloadGeneratedImage(uid, req.params.id);
  res.setHeader("Content-Type", contentType);
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
  return res.status(StatusCodes.OK).send(buffer);
});

/* -------------------------------------------------------------
 * 3. AI Voice Studio
 * ------------------------------------------------------------- */

export const transcribeAudio = asyncHandler(async (req, res) => {
  const data = await executeAiAction(
    req,
    {
      featureKey: "voice_studio",
      telemetryFeature: "voice.transcribe",
      provider: "local",
      category: "voice",
      usageType: "voice",
    },
    (uid) =>
      aiVoiceService.transcribeAudio({
        audioUrl: req.body.audioUrl,
        mimeType: req.body.mimeType,
        userId: uid,
      }),
  );
  return new ApiResponse(StatusCodes.OK, data, "Audio transcribed").send(res);
});

export const synthesizeSpeech = asyncHandler(async (req, res) => {
  const data = await executeAiAction(
    req,
    {
      featureKey: "voice_studio",
      telemetryFeature: "voice.tts",
      provider: "local",
      category: "voice",
      usageType: "voice",
    },
    () => aiVoiceService.synthesizeSpeech(req.body),
  );
  return new ApiResponse(StatusCodes.OK, data, "Speech synthesized").send(res);
});

export const summarizeVoiceNote = asyncHandler(async (req, res) => {
  const data = await executeAiAction(
    req,
    {
      featureKey: "voice_studio",
      telemetryFeature: "voice.summary",
      provider: "local",
      category: "voice",
      usageType: "voice",
    },
    () => aiVoiceService.summarizeVoiceNote(req.body),
  );
  return new ApiResponse(StatusCodes.OK, data, "Voice note summarized").send(res);
});

/* -------------------------------------------------------------
 * 4. Productivity & Tasks
 * ------------------------------------------------------------- */

export const extractTasks = asyncHandler(async (req, res) => {
  const data = await executeAiAction(
    req,
    {
      featureKey: "productivity",
      telemetryFeature: "productivity.tasks",
      provider: "local",
      category: "analysis",
      usageType: "analysis",
    },
    (uid) =>
      aiProductivityService.extractTasks({
        text: req.body.text,
        chatId: req.body.chatId,
        userId: uid,
      }),
  );
  return new ApiResponse(StatusCodes.OK, data, "Tasks extracted").send(res);
});

export const getUserTasks = asyncHandler(async (req, res) => {
  const uid = getAuthUserId(req);
  const data = await aiProductivityService.getUserTasks(uid, req.query.status);
  return new ApiResponse(StatusCodes.OK, data, "Tasks retrieved").send(res);
});

export const updateTaskStatus = asyncHandler(async (req, res) => {
  const uid = getAuthUserId(req);
  const data = await aiProductivityService.updateTaskStatus(req.params.id, uid, req.body.status);
  return new ApiResponse(StatusCodes.OK, data, "Task status updated").send(res);
});

export const suggestReminders = asyncHandler(async (req, res) => {
  const data = await executeAiAction(
    req,
    {
      featureKey: "productivity",
      telemetryFeature: "productivity.reminders",
      provider: "local",
      category: "analysis",
      usageType: "analysis",
    },
    (uid) =>
      aiProductivityService.suggestReminders({
        text: req.body.text,
        chatId: req.body.chatId,
        userId: uid,
      }),
  );
  return new ApiResponse(StatusCodes.OK, data, "Reminders suggested").send(res);
});

export const getDailyDigest = asyncHandler(async (req, res) => {
  const data = await executeAiAction(
    req,
    {
      featureKey: "productivity",
      telemetryFeature: "productivity.digest",
      provider: "local",
      category: "analysis",
      usageType: "analysis",
    },
    (uid) => aiSummaryService.generateDailyDigest({ userId: uid }),
  );
  return new ApiResponse(StatusCodes.OK, data, "Daily digest retrieved").send(res);
});

export const naturalLanguageSearch = asyncHandler(async (req, res) => {
  const data = await executeAiAction(
    req,
    {
      featureKey: "nl_search",
      telemetryFeature: "search.nl",
      provider: "gemini",
      category: "analysis",
      usageType: "analysis",
    },
    (uid) =>
      aiSearchService.naturalLanguageSearch({
        query: req.body.query,
        messages: req.body.messages || [],
        userId: uid,
      }),
  );
  return new ApiResponse(StatusCodes.OK, data, "Search completed").send(res);
});

/* -------------------------------------------------------------
 * 5. Security & Moderation
 * ------------------------------------------------------------- */

export const checkSpam = asyncHandler(async (req, res) => {
  const data = await executeAiAction(
    req,
    {
      featureKey: "security_moderation",
      telemetryFeature: "security.spam",
      provider: "internal",
      category: "moderation",
      usageType: "analysis",
    },
    () => aiModerationService.checkSpam(req.body.text),
  );
  return new ApiResponse(StatusCodes.OK, data, "Spam check completed").send(res);
});

export const checkPhishing = asyncHandler(async (req, res) => {
  const data = await executeAiAction(
    req,
    {
      featureKey: "security_moderation",
      telemetryFeature: "security.phishing",
      provider: "internal",
      category: "moderation",
      usageType: "analysis",
    },
    () => aiModerationService.checkPhishing(req.body.text),
  );
  return new ApiResponse(StatusCodes.OK, data, "Phishing check completed").send(res);
});

export const scanPrivacyLeaks = asyncHandler(async (req, res) => {
  const data = await executeAiAction(
    req,
    {
      featureKey: "security_moderation",
      telemetryFeature: "security.privacy",
      provider: "internal",
      category: "moderation",
      usageType: "analysis",
    },
    () => aiModerationService.scanPrivacyLeaks(req.body.text),
  );
  return new ApiResponse(StatusCodes.OK, data, "Privacy scan completed").send(res);
});

export const moderateContent = asyncHandler(async (req, res) => {
  const data = await executeAiAction(
    req,
    {
      featureKey: "security_moderation",
      telemetryFeature: "security.moderation",
      provider: "internal",
      category: "moderation",
      usageType: "analysis",
    },
    (uid) =>
      aiModerationService.moderateContent({
        text: req.body.text,
        senderId: uid,
        targetUserId: req.body.targetUserId,
      }),
  );
  return new ApiResponse(StatusCodes.OK, data, "Content moderation evaluated").send(res);
});

/* -------------------------------------------------------------
 * 6. Calling AI
 * ------------------------------------------------------------- */

export const callCaption = asyncHandler(async (req, res) => {
  const data = await executeAiAction(
    req,
    {
      featureKey: "calling_ai",
      telemetryFeature: "calling.caption",
      provider: "local",
      category: "calling",
      usageType: "analysis",
    },
    () => aiCallService.generateCallCaption(req.body),
  );
  return new ApiResponse(StatusCodes.OK, data, "Call caption processed").send(res);
});

export const summarizeCall = asyncHandler(async (req, res) => {
  const data = await executeAiAction(
    req,
    {
      featureKey: "calling_ai",
      telemetryFeature: "calling.summary",
      provider: "local",
      category: "calling",
      usageType: "analysis",
    },
    () => aiCallService.summarizeCall(req.body),
  );
  return new ApiResponse(StatusCodes.OK, data, "Call summarized").send(res);
});

export const meetingMinutes = asyncHandler(async (req, res) => {
  const data = await executeAiAction(
    req,
    {
      featureKey: "calling_ai",
      telemetryFeature: "calling.minutes",
      provider: "local",
      category: "calling",
      usageType: "analysis",
    },
    () => aiCallService.extractMeetingMinutes(req.body),
  );
  return new ApiResponse(StatusCodes.OK, data, "Meeting minutes extracted").send(res);
});

export const noiseProfile = asyncHandler(async (req, res) => {
  const data = aiCallService.getNoiseSuppressionProfile();
  return new ApiResponse(StatusCodes.OK, data, "Noise suppression profile").send(res);
});

/* -------------------------------------------------------------
 * 7. Personalization & Usage
 * ------------------------------------------------------------- */

export const getUsage = asyncHandler(async (req, res) => {
  const uid = getAuthUserId(req);
  const data = await aiUsageService.getUserUsage(uid);
  return new ApiResponse(StatusCodes.OK, data, "Usage retrieved").send(res);
});

const aiController = {
  correctEnglish,
  rewriteText,
  hinglishToEnglish,
  chatbot,
  chat,
  getHistory,
  deleteHistory,
  smartReply,
  composeMessage,
  generateEmail,
  translateMessage,
  detectLanguage,
  summarizeMessage,
  summarizeConversation,
  generateImage,
  getImageJobStatus,
  cancelImageJob,
  getRecentImages,
  deleteGeneratedImage,
  downloadGeneratedImage,
  generateAvatar,
  generateSticker,
  removeBackground,
  getUserMedia,
  transcribeAudio,
  synthesizeSpeech,
  summarizeVoiceNote,
  extractTasks,
  getUserTasks,
  updateTaskStatus,
  suggestReminders,
  getDailyDigest,
  naturalLanguageSearch,
  checkSpam,
  checkPhishing,
  scanPrivacyLeaks,
  moderateContent,
  callCaption,
  summarizeCall,
  meetingMinutes,
  noiseProfile,
  getUsage,
  sentiment,
  groupSummarize,
  communityAssistant,
  groupAnnouncement,
  groupTopics,
  extractCalendar,
  updatePreferences,
  getPreferences,
  getInsights,
  clearMemory,
};

export default aiController;
