import asyncHandler from "../../../middlewares/asyncHandler.middleware.js";
import mongoose from "mongoose";
import { readFile } from "node:fs/promises";
import { StatusCodes } from "http-status-codes";
import ApiResponse from "../../../shared/responses/api-response.js";
import ApiError from "../../../shared/errors/api-error.js";
import { AI_SUCCESS_MESSAGES } from "../constants/ai.constants.js";
import * as aiAssistantService from "../services/aiAssistant.service.js";
import * as smartReplyService from "../services/smartReply.service.js";
import * as aiWritingService from "../services/aiWriting.service.js";
import * as aiTranslationService from "../services/aiTranslation.service.js";
import * as aiSummaryService from "../services/aiSummary.service.js";
import * as aiVoiceService from "../services/aiVoice.service.js";
import * as aiModerationService from "../services/aiModeration.service.js";
import * as aiProductivityService from "../services/aiProductivity.service.js";
import * as aiCallService from "../services/aiCall.service.js";
import * as aiUsageService from "../services/aiUsage.service.js";
import * as dailyBriefService from "../services/dailyBrief.service.js";
import * as aiGroupService from "../services/aiGroup.service.js";
import * as reminderService from "../services/reminder.service.js";
import { getVapidPublicKey } from "../../notifications/services/web-push.service.js";
import { reserveAiUsage, recordUsage, releaseAiUsageReservation, estimateTokens, getTokenUsage } from "../services/ai-token-usage.service.js";
import { AiMemory, AiPurgeAudit } from "../models/ai-memory.model.js";
import { AiUsageLedger } from "../models/ai-usage-ledger.model.js";
import { AITask } from "../models/ai-task.model.js";
import { Reminder } from "../models/reminder.model.js";
import { z } from "zod";
import { cleanupMulterFiles } from "../../../middlewares/multer.middleware.js";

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
    deferUsage = false,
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

  const endpoint = req?.originalUrl?.split("?")[0] || req?.path || "unknown";
  const inputTokens = estimateTokens(req?.body || {});
  // Reserve estimated input plus a conservative output allowance before inference.
  const reservation = await reserveAiUsage({ user: req.user, userId: uid, estimate: inputTokens + Math.min(2048, Math.max(256, Math.ceil(inputTokens * 0.75))), endpoint });

  const startedAt = Date.now();
  let providerUsage = null;
  try {
  const result = await runWithAiContext(
    { requestId, userId: uid, feature: telemetryFeature, category },
    async () => {
      const result = await fn(uid, { reservation, endpoint, inputTokens });
      const ctx = getAiContext();
      if (ctx && Number.isFinite(ctx.inputTokens) && Number.isFinite(ctx.outputTokens)) {
        providerUsage = { inputTokens: ctx.inputTokens, outputTokens: ctx.outputTokens, model: ctx.model };
      }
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
  const usageResult = result && typeof result === "object" && result.audioBase64
    ? { text: result.text || "", voice: result.voice || "" }
    : result;
  const outputTokens = providerUsage?.outputTokens ?? estimateTokens(usageResult || {});
  const measuredInputTokens = providerUsage?.inputTokens ?? inputTokens;
  if (!deferUsage) {
    try { await recordUsage({ reservation, userId: uid, feature: category === "voice" ? "voice" : category === "analysis" ? "analysis" : "text", endpoint, model: providerUsage?.model || process.env.GEMINI_MODEL || "unknown", inputTokens: measuredInputTokens, outputTokens, estimated: !providerUsage, status: "success" }); }
    catch (usageError) { console.error("AI usage ledger write failed:", usageError.message); }
  }
  return result;
  } catch (error) {
    if (deferUsage) {
      try { await releaseAiUsageReservation({ reservation, userId: uid }); }
      catch (usageError) { console.error("AI usage reservation release failed:", usageError.message); }
    } else if (reservation && !reservation.local) {
      try { await recordUsage({ reservation, userId: uid, feature: category === "voice" ? "voice" : category === "analysis" ? "analysis" : "text", endpoint, model: process.env.GEMINI_MODEL || "unknown", inputTokens, outputTokens: 0, estimated: true, status: "error" }); } catch (usageError) { console.error("AI usage ledger write failed:", usageError.message); }
    }
    throw error;
  }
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
        messages,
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
    (uid) => aiSummaryService.summarizeMessage(req.body.text, uid),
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
    (uid) => aiSummaryService.summarizeConversation({ ...req.body, userId: uid }),
  );
  return new ApiResponse(StatusCodes.OK, data, "Conversation summarized").send(res);
});

export const summarizeThreadDigest = asyncHandler(async (req, res) => {
  const data = await executeAiAction(
    req,
    { featureKey: "summarization", telemetryFeature: "conversation.thread_digest", provider: "gemini", category: "analysis", usageType: "analysis" },
    (uid) => aiSummaryService.summarizeThreadDigest(req.body?.text, uid),
  );
  return new ApiResponse(StatusCodes.OK, data, "Thread digest generated").send(res);
});

export const sentiment = asyncHandler(async (req, res) => {
  const result = await executeAiAction(
    req,
    {
      featureKey: "translation",
      telemetryFeature: "translation.sentiment",
      provider: "gemini",
      category: "analysis",
      usageType: "analysis",
    },
    (uid) => aiSummaryService.analyzeSentiment(req.body.text, uid),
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
    (uid) =>
      aiSummaryService.summarizeConversation({
        messages: req.body.messages,
        title: req.body.groupName || "Group Chat",
        userId: uid,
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
      provider: "gemini",
      category: "text",
      usageType: "text",
    },
    (uid) => aiGroupService.communityAssistant({ query: req.body.query || req.body.message, guidelines: req.body.guidelines, userId: uid }),
  );
  return new ApiResponse(StatusCodes.OK, data, "Community assistant responded").send(res);
});

export const groupAnnouncement = asyncHandler(async (req, res) => {
  const data = await executeAiAction(
    req,
    {
      featureKey: "group_ai",
      telemetryFeature: "group.announcement",
      provider: "gemini",
      category: "text",
      usageType: "text",
    },
    (uid) => aiGroupService.groupAnnouncement({ topic: req.body.topic, points: req.body.points, userId: uid }),
  );
  return new ApiResponse(StatusCodes.OK, data, "Announcement generated").send(res);
});

export const groupTopics = asyncHandler(async (req, res) => {
  const data = await executeAiAction(
    req,
    {
      featureKey: "group_ai",
      telemetryFeature: "group.topics",
      provider: "gemini",
      category: "analysis",
      usageType: "analysis",
    },
    (uid) => aiGroupService.suggestGroupTopics({ context: req.query.context, userId: uid }).then((topics) => ({ topics })),
  );
  return new ApiResponse(StatusCodes.OK, data, "Discussion topics suggested").send(res);
});

export const extractCalendar = asyncHandler(async (req, res) => {
  const data = await executeAiAction(
    req,
    {
      featureKey: "productivity",
      telemetryFeature: "productivity.calendar",
      provider: "gemini",
      category: "analysis",
      usageType: "analysis",
    },
    (uid) => aiGroupService.extractCalendarEvent({ text: req.body.text, timezone: req.body.timezone, currentDateTime: req.body.currentDateTime, userId: uid }),
  );
  return new ApiResponse(StatusCodes.OK, data, "Calendar event extracted").send(res);
});

export const updatePreferences = asyncHandler(async (req, res) => {
  const parsed = z.object({
    preferredStyle: z.enum(["concise", "detailed", "friendly", "professional"]).optional(),
    defaultLanguage: z.string().trim().min(2).max(16).optional(),
    customPersona: z.string().trim().max(500).optional(),
    optOutPersonalization: z.boolean().optional(),
  }).strict().refine((value) => Object.keys(value).length > 0, "At least one preference is required.").safeParse(req.body);
  if (!parsed.success) throw ApiError.badRequest(parsed.error.issues[0]?.message || "Invalid AI preferences.");
  const uid = getAuthUserId(req);
  const prefs = await AIPreferences.findOneAndUpdate(
    { userId: uid },
    { $set: parsed.data },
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
  const userId = getAuthUserId(req);
  const [conversations, preferences] = await Promise.all([
    AIConversation.find({ userId }).select("topic messages updatedAt").sort({ updatedAt: -1 }).limit(100).lean(),
    AIPreferences.findOne({ userId }).select("preferredStyle defaultLanguage").lean(),
  ]);
  const topics = [...new Set(conversations.map((item) => item.topic).filter((topic) => typeof topic === "string" && topic.trim()))].slice(0, 10);
  return new ApiResponse(
    StatusCodes.OK,
    {
      conversationCount: conversations.length,
      messageCount: conversations.reduce((count, item) => count + (Array.isArray(item.messages) ? item.messages.length : 0), 0),
      recentTopics: topics,
      preferences: preferences || {},
      computedAt: new Date().toISOString(),
    },
    "Chat insights generated",
  ).send(res);
});

export const clearMemory = asyncHandler(async (req, res) => {
  const uid = getAuthUserId(req);
  if (uid) await AIConversation.deleteMany({ userId: uid });
  return new ApiResponse(StatusCodes.OK, { cleared: true }, "AI conversation memory cleared").send(res);
});

export const getUsageLedger = asyncHandler(async (req, res) => {
  const data = await getTokenUsage(getAuthUserId(req), req.user);
  return new ApiResponse(StatusCodes.OK, data, "AI token usage retrieved").send(res);
});

export const getMemoryData = asyncHandler(async (req, res) => {
  const userId = getAuthUserId(req);
  let preferences = await AIPreferences.findOne({ userId }).select("memoryEnabled preferredStyle defaultLanguage customPersona optOutPersonalization").lean();
  if (!preferences) preferences = await AIPreferences.create({ userId });
  const [conversations, memories] = await Promise.all([
    AIConversation.find({ userId }).select("title topic messages createdAt updatedAt").sort({ updatedAt: -1 }).lean(),
    AiMemory.find({ userId }).select("key value source createdAt updatedAt").sort({ updatedAt: -1 }).lean(),
  ]);
  return new ApiResponse(StatusCodes.OK, {
    memoryEnabled: preferences.memoryEnabled !== false,
    counts: { conversations: conversations.length, memoryItems: memories.length, embeddings: 0 },
    sizes: { conversationsBytes: Buffer.byteLength(JSON.stringify(conversations)), memoryBytes: Buffer.byteLength(JSON.stringify(memories)), preferencesBytes: Buffer.byteLength(JSON.stringify(preferences)), embeddingsBytes: 0 },
    preferences: { preferredStyle: preferences.preferredStyle, defaultLanguage: preferences.defaultLanguage, customPersona: preferences.customPersona, optOutPersonalization: preferences.optOutPersonalization },
    conversations: conversations.map(({ _id, title, topic, createdAt, updatedAt, messages }) => ({ id: _id, title, topic, createdAt, updatedAt, messageCount: messages?.length || 0 })),
    memories,
    usageLedgerRetained: true,
  }, "AI memory data retrieved").send(res);
});

export const updateMemorySettings = asyncHandler(async (req, res) => {
  const parsed = z.object({ memoryEnabled: z.boolean() }).safeParse(req.body);
  if (!parsed.success) throw ApiError.badRequest(parsed.error.issues[0]?.message || "Invalid memory setting.");
  const preferences = await AIPreferences.findOneAndUpdate({ userId: getAuthUserId(req) }, { $set: { memoryEnabled: parsed.data.memoryEnabled } }, { upsert: true, new: true, setDefaultsOnInsert: true }).select("memoryEnabled");
  return new ApiResponse(StatusCodes.OK, preferences, "AI memory setting saved").send(res);
});

export const createMemoryItem = asyncHandler(async (req, res) => {
  const parsed = z.object({ key: z.string().trim().min(1).max(100), value: z.string().trim().min(1).max(500) }).safeParse(req.body);
  if (!parsed.success) throw ApiError.badRequest(parsed.error.issues[0]?.message || "Invalid memory item.");
  const userId = getAuthUserId(req);
  const preferences = await AIPreferences.findOne({ userId }).select("memoryEnabled").lean();
  if (preferences?.memoryEnabled === false) throw new ApiError(StatusCodes.FORBIDDEN, "Turn on AI memory before saving a preference.", "AI_MEMORY_DISABLED");
  const memory = await AiMemory.findOneAndUpdate({ userId, key: parsed.data.key }, { $set: { value: parsed.data.value, source: "user" } }, { upsert: true, new: true, setDefaultsOnInsert: true });
  return new ApiResponse(StatusCodes.CREATED, memory, "AI memory item saved").send(res);
});

export const deleteMemoryItem = asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) throw ApiError.badRequest("Invalid memory item ID.");
  const deleted = await AiMemory.findOneAndDelete({ _id: req.params.id, userId: getAuthUserId(req) });
  if (!deleted) throw ApiError.notFound("Memory item not found.");
  return new ApiResponse(StatusCodes.OK, { deleted: true }, "AI memory item deleted").send(res);
});

export const exportAiData = asyncHandler(async (req, res) => {
  const userId = getAuthUserId(req);
  const [preferences, conversations, memories, tasks, reminders, usageLedger] = await Promise.all([
    AIPreferences.findOne({ userId }).lean(),
    AIConversation.find({ userId }).lean(), AiMemory.find({ userId }).lean(),
    AITask.find({ userId }).lean(), Reminder.find({ userId }).lean(),
    AiUsageLedger.find({ userId }).select("feature endpoint model inputTokens outputTokens totalTokens estimated status createdAt").sort({ createdAt: -1 }).lean(),
  ]);
  return new ApiResponse(StatusCodes.OK, { exportedAt: new Date().toISOString(), preferences, conversations, memories, tasks, reminders, usageLedger }, "AI data exported").send(res);
});

export const purgeAiMemory = asyncHandler(async (req, res) => {
  const parsed = z.object({
    confirmation: z.literal("DELETE"),
    history: z.boolean().default(true), memory: z.boolean().default(true), embeddings: z.boolean().default(true),
    tasksReminders: z.boolean().default(false),
  }).safeParse(req.body);
  if (!parsed.success) throw ApiError.badRequest("Type DELETE and select the data categories to purge.");
  const uid = getAuthUserId(req);
  const counts = { conversations: 0, memoryItems: 0, embeddings: 0, tasks: 0, reminders: 0 };
  if (parsed.data.history) {
    counts.conversations = (await AIConversation.deleteMany({ userId: uid })).deletedCount || 0;
  }
  if (parsed.data.memory) {
    counts.memoryItems = (await AiMemory.deleteMany({ userId: uid })).deletedCount || 0;
    await AIPreferences.updateOne({ userId: uid }, { $set: { preferredStyle: "friendly", defaultLanguage: "en", customPersona: "", optOutPersonalization: false } });
  }
  // Search is local-only and no server embeddings/cache collection exists.
  if (parsed.data.tasksReminders) {
    const [tasks, reminders] = await Promise.all([AITask.deleteMany({ userId: uid }), Reminder.deleteMany({ userId: uid })]);
    counts.tasks = tasks.deletedCount || 0;
    counts.reminders = reminders.deletedCount || 0;
  }
  await AiPurgeAudit.create({ userId: uid, action: "purge", counts });
  const remaining = {
    conversations: await AIConversation.countDocuments({ userId: uid }),
    memoryItems: await AiMemory.countDocuments({ userId: uid }),
    tasks: await AITask.countDocuments({ userId: uid }),
    reminders: await Reminder.countDocuments({ userId: uid }),
  };
  return new ApiResponse(StatusCodes.OK, { deleted: counts, remaining, usageLedgerRetained: true }, "Selected AI data permanently deleted").send(res);
});

/* -------------------------------------------------------------
 * 3. AI Voice Studio
 * ------------------------------------------------------------- */

export const transcribeAudio = asyncHandler(async (req, res) => {
  if (!req.file) throw ApiError.badRequest("Upload an audio file in the 'audio' field.");
  try {
    const data = await executeAiAction(
      req,
      {
        featureKey: "voice_studio",
        telemetryFeature: "voice.transcribe",
        provider: "gemini",
        category: "voice",
        usageType: "voice",
      },
      async (uid) => aiVoiceService.transcribeAudio({
        audioBuffer: await readFile(req.file.path),
        mimeType: req.file.mimetype,
        userId: uid,
      }),
    );
    return new ApiResponse(StatusCodes.OK, data, "Audio transcribed").send(res);
  } finally {
    cleanupMulterFiles(req);
  }
});

export const synthesizeSpeech = asyncHandler(async (req, res) => {
  const data = await executeAiAction(
    req,
    {
      featureKey: "voice_studio",
      telemetryFeature: "voice.tts",
      provider: "gemini",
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
      provider: "gemini",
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
      provider: "gemini",
      category: "analysis",
      usageType: "analysis",
    },
    (uid) =>
      aiProductivityService.extractTasks({
        text: req.body.text,
        timezone: req.body.timezone,
        currentDateTime: req.body.currentDateTime,
        userId: uid,
      }),
  );
  return new ApiResponse(StatusCodes.OK, data, "Tasks extracted").send(res);
});

export const detectReminders = asyncHandler(async (req, res) => {
  const data = await executeAiAction(req, { featureKey: "productivity", telemetryFeature: "productivity.reminders.detect", provider: "gemini", category: "analysis", usageType: "analysis" }, (uid) => reminderService.detectReminders({ text: req.body.text, timezone: req.body.timezone || process.env.REMINDER_DEFAULT_TIMEZONE || "Asia/Calcutta", currentDateTime: req.body.currentDateTime || new Date().toISOString(), sourceChatId: req.body.sourceChatId, userId: uid }));
  return new ApiResponse(StatusCodes.OK, data, "Reminders detected").send(res);
});

export const getUserReminders = asyncHandler(async (req, res) => new ApiResponse(StatusCodes.OK, await reminderService.listReminders(getAuthUserId(req), req.query), "Reminders retrieved").send(res));
export const createUserReminder = asyncHandler(async (req, res) => new ApiResponse(StatusCodes.CREATED, await reminderService.createReminder(getAuthUserId(req), req.body), "Reminder created").send(res));
export const updateUserReminder = asyncHandler(async (req, res) => { const row = await reminderService.updateReminder(req.params.id, getAuthUserId(req), req.body); return new ApiResponse(row ? StatusCodes.OK : StatusCodes.NOT_FOUND, row, row ? "Reminder updated" : "Reminder not found").send(res); });
export const deleteUserReminder = asyncHandler(async (req, res) => { const row = await reminderService.deleteReminder(req.params.id, getAuthUserId(req)); return new ApiResponse(row ? StatusCodes.OK : StatusCodes.NOT_FOUND, row ? { deleted: true } : null, row ? "Reminder deleted" : "Reminder not found").send(res); });
export const snoozeUserReminder = asyncHandler(async (req, res) => { const row = await reminderService.snoozeReminder(req.params.id, getAuthUserId(req), req.body); return new ApiResponse(row ? StatusCodes.OK : StatusCodes.NOT_FOUND, row, row ? "Reminder snoozed" : "Reminder not found").send(res); });
export const completeUserReminder = asyncHandler(async (req, res) => { const row = await reminderService.completeReminder(req.params.id, getAuthUserId(req)); return new ApiResponse(row ? StatusCodes.OK : StatusCodes.NOT_FOUND, row, row ? "Reminder completed" : "Reminder not found").send(res); });
export const getReminderPushKey = asyncHandler(async (_req, res) => new ApiResponse(StatusCodes.OK, { publicKey: getVapidPublicKey() }, "Web push configuration retrieved").send(res));

export const getUserTasks = asyncHandler(async (req, res) => {
  const uid = getAuthUserId(req);
  const data = await aiProductivityService.getUserTasks(uid);
  return new ApiResponse(StatusCodes.OK, data, "Tasks retrieved").send(res);
});

export const createUserTask = asyncHandler(async (req, res) => {
  const uid = getAuthUserId(req);
  const task = await aiProductivityService.createTask(uid, req.body);
  return new ApiResponse(StatusCodes.CREATED, task, "Task created").send(res);
});

export const updateUserTask = asyncHandler(async (req, res) => {
  const uid = getAuthUserId(req);
  const task = await aiProductivityService.updateTask(req.params.id, uid, req.body);
  if (!task) return new ApiResponse(StatusCodes.NOT_FOUND, null, "Task not found").send(res);
  return new ApiResponse(StatusCodes.OK, task, "Task updated").send(res);
});

export const deleteUserTask = asyncHandler(async (req, res) => {
  const uid = getAuthUserId(req);
  const task = await aiProductivityService.deleteTask(req.params.id, uid);
  if (!task) return new ApiResponse(StatusCodes.NOT_FOUND, null, "Task not found").send(res);
  return new ApiResponse(StatusCodes.OK, task, "Task deleted").send(res);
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
      provider: "gemini",
      category: "analysis",
      usageType: "analysis",
    },
    (uid) =>
      aiProductivityService.suggestReminders({
        text: req.body.text,
        chatId: req.body.chatId,
        userId: uid,
        timezone: req.body.timezone,
        currentDateTime: req.body.currentDateTime,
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
      provider: "gemini",
      category: "analysis",
      usageType: "analysis",
    },
    (uid) => aiSummaryService.generateDailyDigest({ userId: uid }),
  );
  return new ApiResponse(StatusCodes.OK, data, "Daily digest retrieved").send(res);
});

export const getDailyBrief = asyncHandler(async (req, res) => {
  const data = await executeAiAction(
    req,
    { featureKey: "productivity", telemetryFeature: "productivity.daily_brief", provider: "gemini", category: "analysis", usageType: "analysis" },
    (uid) => dailyBriefService.generateDailyBrief(uid),
  );
  return new ApiResponse(StatusCodes.OK, data, "Daily brief generated").send(res);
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
      provider: "gemini",
      category: "calling",
      usageType: "analysis",
    },
    (uid) => aiCallService.generateCallCaption({ ...req.body, userId: uid }),
  );
  return new ApiResponse(StatusCodes.OK, data, "Call caption processed").send(res);
});

export const summarizeCall = asyncHandler(async (req, res) => {
  const data = await executeAiAction(
    req,
    {
      featureKey: "calling_ai",
      telemetryFeature: "calling.summary",
      provider: "gemini",
      category: "calling",
      usageType: "analysis",
    },
    (uid) => aiCallService.summarizeCall({ ...req.body, userId: uid }),
  );
  return new ApiResponse(StatusCodes.OK, data, "Call summarized").send(res);
});

export const meetingMinutes = asyncHandler(async (req, res) => {
  const data = await executeAiAction(
    req,
    {
      featureKey: "calling_ai",
      telemetryFeature: "calling.minutes",
      provider: "gemini",
      category: "calling",
      usageType: "analysis",
    },
    (uid) => aiCallService.extractMeetingMinutes({ ...req.body, userId: uid }),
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
  const data = await getTokenUsage(uid, req.user);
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
  summarizeThreadDigest,
  transcribeAudio,
  synthesizeSpeech,
  summarizeVoiceNote,
  extractTasks,
  detectReminders,
  getUserReminders,
  createUserReminder,
  updateUserReminder,
  deleteUserReminder,
  snoozeUserReminder,
  completeUserReminder,
  getReminderPushKey,
  getUserTasks,
  createUserTask,
  updateUserTask,
  deleteUserTask,
  updateTaskStatus,
  suggestReminders,
  getDailyDigest,
  getDailyBrief,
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
  getUsageLedger,
  getMemoryData,
  updateMemorySettings,
  createMemoryItem,
  deleteMemoryItem,
  exportAiData,
  purgeAiMemory,
};

export default aiController;
