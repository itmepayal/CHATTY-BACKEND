import { AsyncLocalStorage } from "async_hooks";
import crypto from "crypto";
import mongoose from "mongoose";
import { StatusCodes } from "http-status-codes";
import ApiError from "../../../shared/errors/api-error.js";
import { geminiApiKey } from "../../../shared/constants/app.constants.js";
import { AIGovernanceConfig } from "../models/ai-governance-config.model.js";
import { AIRequestLog } from "../models/ai-request-log.model.js";
import { AIUsage } from "../models/ai-usage.model.js";
import { getPlatformSettings } from "../../admin/settings/settings.service.js";
import { emitAdminEvent } from "../../admin/socket/admin.socket.js";

export const getCurrentMonth = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
};

const CACHE_TTL_MS = 1500;
let cachedConfig = null;
let cacheExpiresAt = 0;

const aiTelemetryStorage = new AsyncLocalStorage();

export const runWithAiContext = (context, fn) => {
  const ctx = {
    requestId: context?.requestId || crypto.randomUUID(),
    userId: context?.userId || null,
    feature: context?.feature || null,
    category: context?.category || null,
    geminiAttempted: false,
    geminiSucceeded: false,
  };
  return aiTelemetryStorage.run(ctx, fn);
};

export const getAiContext = () => aiTelemetryStorage.getStore() || null;

export const ENV_PRIMARY_MODEL =
  process.env.GEMINI_MODEL || "gemini-3.8-flash";

export const ENV_FALLBACK_MODELS = (
  process.env.GEMINI_FALLBACK_MODELS || "gemini-3.5-flash-lite"
)
  .split(",")
  .map((m) => m.trim())
  .filter(Boolean);

export const SUPPORTED_GEMINI_MODELS = Object.freeze(
  Array.from(
    new Set([
      ENV_PRIMARY_MODEL,
      ...ENV_FALLBACK_MODELS,
      "gemini-3.8-flash",
      "gemini-3.5-flash-lite",
      "gemini-2.5-flash",
      "gemini-2.5-flash-lite",
      "gemini-2.5-pro",
      "gemini-2.0-flash",
    ]),
  ),
);

export const AI_FEATURE_CATALOG = Object.freeze([
  {
    key: "assistant_chat",
    label: "AI Chat Assistant",
    description: "Authenticated conversational Chatty AI assistant with conversation memory",
    provider: "gemini",
    quotaCategory: "text",
    routes: ["/api/v1/ai/chat"],
    telemetryFeatures: ["assistant.chat"],
  },
  {
    key: "public_chatbot",
    label: "Public Landing Chatbot",
    description: "Public rate-limited landing-page Chatty assistant",
    provider: "gemini",
    quotaCategory: "text",
    routes: ["/api/v1/ai/chatbot"],
    telemetryFeatures: ["assistant.chatbot"],
  },
  {
    key: "writing_tools",
    label: "Writing & Grammar Studio",
    description: "Grammar correction, tone rewriting, message composer, and email writer",
    provider: "gemini",
    quotaCategory: "text",
    routes: [
      "/api/v1/ai/correct",
      "/api/v1/ai/rewrite",
      "/api/v1/ai/compose",
      "/api/v1/ai/email",
    ],
    telemetryFeatures: [
      "writing.correct",
      "writing.rewrite",
      "writing.compose",
      "writing.email",
    ],
  },
  {
    key: "smart_replies",
    label: "Smart Replies",
    description: "Context-aware quick reply suggestions in conversations",
    provider: "gemini",
    quotaCategory: "text",
    routes: ["/api/v1/ai/smart-reply"],
    telemetryFeatures: ["smart_reply"],
  },
  {
    key: "translation",
    label: "Translation & Linguistics",
    description: "Hinglish-to-English, multi-language translation, detection, and sentiment analysis",
    provider: "gemini",
    quotaCategory: "text",
    routes: [
      "/api/v1/ai/hinglish-to-english",
      "/api/v1/ai/translate",
      "/api/v1/ai/language/detect",
      "/api/v1/ai/sentiment",
    ],
    telemetryFeatures: [
      "translation.hinglish",
      "translation.translate",
      "translation.detect",
      "translation.sentiment",
    ],
  },
  {
    key: "summarization",
    label: "Message & Thread Summarization",
    description: "Single message key-points and full conversation executive summaries",
    provider: "gemini",
    quotaCategory: "analysis",
    routes: [
      "/api/v1/ai/summarize/message",
      "/api/v1/ai/summarize/conversation",
    ],
    telemetryFeatures: ["summary.message", "summary.conversation"],
  },
  {
    key: "group_ai",
    label: "Group & Community AI",
    description: "Group catch-up summaries, community Q&A assistant, announcements, and topic clustering",
    provider: "gemini",
    quotaCategory: "analysis",
    routes: [
      "/api/v1/ai/group/summarize",
      "/api/v1/ai/community/assistant",
      "/api/v1/ai/group/announcement",
      "/api/v1/ai/group/topics",
    ],
    telemetryFeatures: [
      "group.summarize",
      "group.community",
      "group.announcement",
      "group.topics",
    ],
  },
  {
    key: "image_studio",
    label: "AI Image Studio",
    description: "SVG/DiceBear visual generation, avatars, stickers, and Cloudinary background removal",
    provider: "local",
    quotaCategory: "image",
    routes: [
      "/api/v1/ai/image/generate",
      "/api/v1/ai/image/avatar",
      "/api/v1/ai/image/sticker",
      "/api/v1/ai/image/remove-background",
    ],
    telemetryFeatures: [
      "image.generate",
      "image.avatar",
      "image.sticker",
      "image.remove_bg",
    ],
  },
  {
    key: "voice_studio",
    label: "AI Voice Studio",
    description: "Audio transcription, speech synthesis, and voice note summarization",
    provider: "local",
    quotaCategory: "voice",
    routes: [
      "/api/v1/ai/voice/transcribe",
      "/api/v1/ai/voice/tts",
      "/api/v1/ai/voice/summary",
    ],
    telemetryFeatures: [
      "voice.transcribe",
      "voice.tts",
      "voice.summary",
    ],
  },
  {
    key: "productivity",
    label: "Productivity, Tasks & Digest",
    description: "Action-item extraction, smart reminders, calendar detection, and daily digest",
    provider: "local",
    quotaCategory: "analysis",
    routes: [
      "/api/v1/ai/productivity/extract-tasks",
      "/api/v1/ai/productivity/reminders",
      "/api/v1/ai/productivity/calendar",
      "/api/v1/ai/productivity/daily-digest",
    ],
    telemetryFeatures: [
      "productivity.tasks",
      "productivity.reminders",
      "productivity.calendar",
      "productivity.digest",
    ],
  },
  {
    key: "nl_search",
    label: "Natural Language Search",
    description: "Semantic chat search query parsing and keyword expansion",
    provider: "gemini",
    quotaCategory: "analysis",
    routes: ["/api/v1/ai/search/nl"],
    telemetryFeatures: ["search.nl"],
  },
  {
    key: "security_moderation",
    label: "AI Safety & Moderation Guard",
    description: "Spam detection, phishing links warning, secret/privacy leak scan, and content moderation",
    provider: "internal",
    quotaCategory: "analysis",
    routes: [
      "/api/v1/ai/security/spam",
      "/api/v1/ai/security/phishing",
      "/api/v1/ai/security/privacy",
      "/api/v1/ai/security/moderate",
    ],
    telemetryFeatures: [
      "security.spam",
      "security.phishing",
      "security.privacy",
      "security.moderation",
    ],
  },
  {
    key: "calling_ai",
    label: "Calling AI & Live Captions",
    description: "Call transcription, meeting minutes, call summaries, and live translated captions",
    provider: "gemini",
    quotaCategory: "calling",
    routes: [
      "/api/v1/ai/calling/caption",
      "/api/v1/ai/calling/summarize",
      "/api/v1/ai/calling/minutes",
    ],
    telemetryFeatures: [
      "calling.caption",
      "calling.summary",
      "calling.minutes",
      "calling.caption_translation",
    ],
  },
]);

const FEATURE_TELEMETRY_TO_KEY = new Map();
for (const entry of AI_FEATURE_CATALOG) {
  for (const tf of entry.telemetryFeatures) {
    FEATURE_TELEMETRY_TO_KEY.set(tf, entry);
  }
}

export const getFeatureCatalogEntry = (keyOrTelemetryFeature) => {
  if (!keyOrTelemetryFeature) return null;
  const direct = AI_FEATURE_CATALOG.find((f) => f.key === keyOrTelemetryFeature);
  if (direct) return direct;
  return FEATURE_TELEMETRY_TO_KEY.get(keyOrTelemetryFeature) || null;
};

const isDbConnected = () => mongoose.connection.readyState === 1;

export const invalidateAiGovernanceCache = () => {
  cachedConfig = null;
  cacheExpiresAt = 0;
};

const defaultConfigObject = () => ({
  key: "global",
  geminiEnabled: true,
  primaryModel: "",
  fallbackModels: [],
  enforceUserQuotas: false,
  quotaWarningThresholds: [50, 75, 90, 100],
  featureFlags: {},
  userRestrictions: [],
  providerHealth: {
    status: geminiApiKey ? "unknown" : "unconfigured",
    modelTested: null,
    latencyMs: null,
    errorMessage: null,
    lastCheckedAt: null,
    lastCheckedBy: null,
    lastSuccessAt: null,
    lastErrorAt: null,
  },
  configVersion: 1,
});

const normalizeConfigDoc = (doc) => {
  if (!doc) return defaultConfigObject();
  const obj = typeof doc.toObject === "function" ? doc.toObject() : { ...doc };
  let flags = {};
  if (obj.featureFlags instanceof Map) {
    flags = Object.fromEntries(obj.featureFlags.entries());
  } else if (obj.featureFlags && typeof obj.featureFlags === "object") {
    flags = { ...obj.featureFlags };
  }
  return {
    ...defaultConfigObject(),
    ...obj,
    featureFlags: flags,
    userRestrictions: Array.isArray(obj.userRestrictions) ? obj.userRestrictions : [],
    providerHealth: {
      ...defaultConfigObject().providerHealth,
      ...(obj.providerHealth || {}),
    },
  };
};

export const getAiGovernanceConfig = async ({ fresh = false } = {}) => {
  if (!isDbConnected()) {
    return defaultConfigObject();
  }
  const now = Date.now();
  if (!fresh && cachedConfig && now < cacheExpiresAt) {
    return cachedConfig;
  }

  let doc = await AIGovernanceConfig.findOne({ key: "global" }).lean();
  if (!doc) {
    doc = await AIGovernanceConfig.findOneAndUpdate(
      { key: "global" },
      { $setOnInsert: { key: "global" } },
      { upsert: true, new: true },
    ).lean();
  }

  const normalized = normalizeConfigDoc(doc);
  cachedConfig = normalized;
  cacheExpiresAt = now + CACHE_TTL_MS;
  return normalized;
};

export const resolveEffectiveGeminiConfig = async ({ fresh = false } = {}) => {
  const cfg = await getAiGovernanceConfig({ fresh });
  const primaryModel = (cfg.primaryModel || "").trim() || ENV_PRIMARY_MODEL;
  const fallbackList =
    Array.isArray(cfg.fallbackModels) && cfg.fallbackModels.length > 0
      ? cfg.fallbackModels.map((m) => String(m).trim()).filter(Boolean)
      : ENV_FALLBACK_MODELS;

  const models = [
    primaryModel,
    ...fallbackList.filter((m) => m !== primaryModel),
  ];

  return {
    geminiEnabled: cfg.geminiEnabled !== false,
    geminiConfigured: Boolean(geminiApiKey),
    primaryModel,
    fallbackModels: fallbackList,
    models,
    source: cfg.primaryModel ? "admin_override" : "environment_default",
    configVersion: cfg.configVersion || 1,
  };
};

export const sanitizeProviderErrorMessage = (message) => {
  if (!message) return null;
  let text = String(message);
  text = text
    .replace(/AIza[0-9A-Za-z_-]{10,}/g, "[REDACTED_KEY]")
    .replace(/sk-[0-9A-Za-z_-]{10,}/g, "[REDACTED_KEY]")
    .replace(/ghp_[0-9A-Za-z]{10,}/g, "[REDACTED_KEY]")
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer [REDACTED]")
    .replace(/mongodb(\+srv)?:\/\/\S+/gi, "[REDACTED_URI]");
  return text.slice(0, 300);
};

export const classifyAiFailure = (error, httpStatus = 0) => {
  if (!error) return null;
  if (error instanceof ApiError) {
    if (error.statusCode === 429) return "rate_limited";
    if (error.statusCode === 403) return "feature_disabled";
    if (error.statusCode === 503 && /not configured/i.test(error.message)) {
      return "unconfigured";
    }
    if (error.statusCode === 503 && /disabled/i.test(error.message)) {
      return "provider_disabled";
    }
  }
  const msg = String(error?.message || "");
  if (httpStatus === 429 || /quota|resource_exhausted/i.test(msg)) {
    return "quota_exceeded";
  }
  if (httpStatus === 401 || httpStatus === 403 || /api key|permission_denied|unauthenticated/i.test(msg)) {
    return "auth_error";
  }
  if (httpStatus === 400 || httpStatus === 404 || /not found|unsupported|invalid argument/i.test(msg)) {
    return "model_error";
  }
  if (error?.name === "AbortError" || /timeout|timed out|aborted/i.test(msg)) {
    return "timeout";
  }
  if (/econn|enotfound|fetch failed|network/i.test(msg)) {
    return "network_error";
  }
  if (httpStatus >= 500) {
    return "bad_gateway";
  }
  return "unknown";
};

export const extractUsageMetadataTokens = (response) => {
  const meta = response?.usageMetadata || response?.usage_metadata || null;
  if (!meta || typeof meta !== "object") {
    return { inputTokens: null, outputTokens: null, totalTokens: null };
  }
  const inputTokens =
    typeof meta.promptTokenCount === "number" ? meta.promptTokenCount : null;
  const outputTokens =
    typeof meta.candidatesTokenCount === "number"
      ? meta.candidatesTokenCount
      : null;
  const totalTokens =
    typeof meta.totalTokenCount === "number"
      ? meta.totalTokenCount
      : inputTokens !== null && outputTokens !== null
        ? inputTokens + outputTokens
        : null;
  return { inputTokens, outputTokens, totalTokens };
};

export const recordAiRequestTelemetry = async ({
  requestId = null,
  userId = null,
  feature,
  category = null,
  provider = "gemini",
  model = null,
  status = "success",
  failureCategory = null,
  latencyMs = null,
  inputTokens = null,
  outputTokens = null,
  totalTokens = null,
  httpStatus = null,
  errorMessage = null,
}) => {
  if (!isDbConnected() || !feature) return null;

  const entry = getFeatureCatalogEntry(feature);
  const resolvedCategory =
    category || entry?.quotaCategory || "text";

  try {
    const doc = await AIRequestLog.create({
      requestId: requestId || crypto.randomUUID(),
      userId: userId || null,
      feature: String(feature).slice(0, 80),
      category: resolvedCategory,
      provider,
      model: model ? String(model).slice(0, 100) : null,
      status,
      failureCategory: failureCategory || null,
      latencyMs:
        typeof latencyMs === "number" && Number.isFinite(latencyMs)
          ? Math.max(0, Math.round(latencyMs))
          : null,
      inputTokens:
        typeof inputTokens === "number" && Number.isFinite(inputTokens)
          ? Math.max(0, Math.round(inputTokens))
          : null,
      outputTokens:
        typeof outputTokens === "number" && Number.isFinite(outputTokens)
          ? Math.max(0, Math.round(outputTokens))
          : null,
      totalTokens:
        typeof totalTokens === "number" && Number.isFinite(totalTokens)
          ? Math.max(0, Math.round(totalTokens))
          : null,
      httpStatus: typeof httpStatus === "number" ? httpStatus : null,
      errorMessage: sanitizeProviderErrorMessage(errorMessage),
    });

    emitAdminEvent("admin:ai", "admin:ai:request", {
      id: String(doc._id),
      feature: doc.feature,
      category: doc.category,
      provider: doc.provider,
      model: doc.model,
      status: doc.status,
      failureCategory: doc.failureCategory,
      latencyMs: doc.latencyMs,
      totalTokens: doc.totalTokens,
      createdAt: doc.createdAt,
    });

    return doc;
  } catch {
    return null;
  }
};

export const updateProviderHealthSnapshot = async ({
  status,
  modelTested = null,
  latencyMs = null,
  errorMessage = null,
  checkedBy = null,
  isLiveTraffic = false,
}) => {
  if (!isDbConnected()) return null;
  const now = new Date();
  const update = {
    "providerHealth.status": status,
    "providerHealth.modelTested": modelTested || null,
    "providerHealth.latencyMs":
      typeof latencyMs === "number" ? Math.max(0, Math.round(latencyMs)) : null,
    "providerHealth.errorMessage": sanitizeProviderErrorMessage(errorMessage),
  };
  if (!isLiveTraffic) {
    update["providerHealth.lastCheckedAt"] = now;
    if (checkedBy) update["providerHealth.lastCheckedBy"] = checkedBy;
  }
  if (status === "healthy") {
    update["providerHealth.lastSuccessAt"] = now;
    update["providerHealth.errorMessage"] = null;
  } else if (status === "error" || status === "degraded") {
    update["providerHealth.lastErrorAt"] = now;
  }

  try {
    const doc = await AIGovernanceConfig.findOneAndUpdate(
      { key: "global" },
      { $set: update, $setOnInsert: { key: "global" } },
      { upsert: true, new: true },
    ).lean();
    invalidateAiGovernanceCache();
    return normalizeConfigDoc(doc);
  } catch {
    return null;
  }
};

const USAGE_FIELD_BY_CATEGORY = Object.freeze({
  text: { used: "textRequests", limit: "text" },
  image: { used: "imageGenerations", limit: "images" },
  voice: { used: "voiceMinutes", limit: "voiceMinutes" },
  analysis: { used: "analysisRequests", limit: "analysis" },
  calling: { used: "analysisRequests", limit: "analysis" },
  moderation: { used: "analysisRequests", limit: "analysis" },
});

export const assertAiAccess = async ({
  featureKey,
  telemetryFeature = null,
  userId = null,
  userRole = "user",
  quotaCategory = null,
  requestId = null,
}) => {
  if (!isDbConnected()) return;

  const settings = await getPlatformSettings();
  if (settings?.aiAssistantEnabled === false) {
    throw new ApiError(
      StatusCodes.SERVICE_UNAVAILABLE,
      "AI features are currently disabled by an administrator.",
    );
  }

  const cfg = await getAiGovernanceConfig();
  const catalogEntry = getFeatureCatalogEntry(featureKey);
  const resolvedCategory =
    quotaCategory || catalogEntry?.quotaCategory || "text";
  const resolvedFeature = telemetryFeature || featureKey;

  const rule = cfg.featureFlags?.[featureKey] || null;
  if (rule) {
    if (rule.enabled === false) {
      await recordAiRequestTelemetry({
        requestId,
        userId,
        feature: resolvedFeature,
        category: resolvedCategory,
        provider: catalogEntry?.provider || "internal",
        status: "blocked",
        failureCategory: "feature_disabled",
        httpStatus: StatusCodes.FORBIDDEN,
        errorMessage:
          rule.disabledReason ||
          `${catalogEntry?.label || featureKey} is disabled by administrator policy.`,
      });
      throw new ApiError(
        StatusCodes.FORBIDDEN,
        rule.disabledReason ||
          `${catalogEntry?.label || featureKey} is temporarily disabled.`,
      );
    }

    if (
      Array.isArray(rule.allowedRoles) &&
      rule.allowedRoles.length > 0 &&
      userId &&
      !rule.allowedRoles.includes(userRole)
    ) {
      await recordAiRequestTelemetry({
        requestId,
        userId,
        feature: resolvedFeature,
        category: resolvedCategory,
        provider: catalogEntry?.provider || "internal",
        status: "blocked",
        failureCategory: "feature_disabled",
        httpStatus: StatusCodes.FORBIDDEN,
        errorMessage: "Role restricted from accessing this AI capability.",
      });
      throw new ApiError(
        StatusCodes.FORBIDDEN,
        "Your account role does not have access to this AI feature.",
      );
    }

    if (
      userId &&
      Array.isArray(rule.blockedUserIds) &&
      rule.blockedUserIds.some((id) => String(id) === String(userId))
    ) {
      await recordAiRequestTelemetry({
        requestId,
        userId,
        feature: resolvedFeature,
        category: resolvedCategory,
        provider: catalogEntry?.provider || "internal",
        status: "blocked",
        failureCategory: "user_blocked",
        httpStatus: StatusCodes.FORBIDDEN,
        errorMessage: "User blocked from this AI feature.",
      });
      throw new ApiError(
        StatusCodes.FORBIDDEN,
        "Access to this AI feature has been restricted for your account.",
      );
    }

    if (userId && typeof rule.dailyUserLimit === "number" && rule.dailyUserLimit > 0) {
      const startOfDay = new Date();
      startOfDay.setUTCHours(0, 0, 0, 0);
      const featuresToCount = catalogEntry?.telemetryFeatures || [resolvedFeature];
      const countToday = await AIRequestLog.countDocuments({
        userId,
        feature: { $in: featuresToCount },
        status: { $in: ["success", "fallback"] },
        createdAt: { $gte: startOfDay },
      });
      if (countToday >= rule.dailyUserLimit) {
        await recordAiRequestTelemetry({
          requestId,
          userId,
          feature: resolvedFeature,
          category: resolvedCategory,
          provider: catalogEntry?.provider || "internal",
          status: "rate_limited",
          failureCategory: "user_quota_exceeded",
          httpStatus: StatusCodes.TOO_MANY_REQUESTS,
          errorMessage: `Daily feature limit (${rule.dailyUserLimit}) exceeded.`,
        });
        throw new ApiError(
          StatusCodes.TOO_MANY_REQUESTS,
          `Daily limit (${rule.dailyUserLimit}) reached for ${catalogEntry?.label || featureKey}.`,
        );
      }
    }
  }

  if (userId) {
    const restriction = cfg.userRestrictions.find(
      (r) => String(r.userId) === String(userId),
    );
    if (restriction) {
      if (
        restriction.aiDisabled ||
        (Array.isArray(restriction.blockedFeatures) &&
          restriction.blockedFeatures.includes(featureKey))
      ) {
        await recordAiRequestTelemetry({
          requestId,
          userId,
          feature: resolvedFeature,
          category: resolvedCategory,
          provider: catalogEntry?.provider || "internal",
          status: "blocked",
          failureCategory: "user_blocked",
          httpStatus: StatusCodes.FORBIDDEN,
          errorMessage: restriction.reason || "AI access restricted for user.",
        });
        throw new ApiError(
          StatusCodes.FORBIDDEN,
          restriction.reason ||
            "Your AI access has been restricted by an administrator.",
        );
      }

      if (
        typeof restriction.customDailyCap === "number" &&
        restriction.customDailyCap > 0
      ) {
        const startOfDay = new Date();
        startOfDay.setUTCHours(0, 0, 0, 0);
        const totalToday = await AIRequestLog.countDocuments({
          userId,
          status: { $in: ["success", "fallback"] },
          createdAt: { $gte: startOfDay },
        });
        if (totalToday >= restriction.customDailyCap) {
          await recordAiRequestTelemetry({
            requestId,
            userId,
            feature: resolvedFeature,
            category: resolvedCategory,
            provider: catalogEntry?.provider || "internal",
            status: "rate_limited",
            failureCategory: "user_quota_exceeded",
            httpStatus: StatusCodes.TOO_MANY_REQUESTS,
            errorMessage: `Daily user cap (${restriction.customDailyCap}) reached.`,
          });
          throw new ApiError(
            StatusCodes.TOO_MANY_REQUESTS,
            "Your daily AI usage cap has been reached.",
          );
        }
      }
    }

    if (cfg.enforceUserQuotas) {
      const mapping = USAGE_FIELD_BY_CATEGORY[resolvedCategory] || USAGE_FIELD_BY_CATEGORY.text;
      const month = getCurrentMonth();
      const usage = await AIUsage.findOne({ userId, month }).lean();
      if (usage) {
        const usedVal = Number(usage[mapping.used] || 0);
        const limitVal = Number(usage.quotaLimits?.[mapping.limit] ?? 0);
        if (limitVal > 0 && usedVal >= limitVal) {
          await recordAiRequestTelemetry({
            requestId,
            userId,
            feature: resolvedFeature,
            category: resolvedCategory,
            provider: catalogEntry?.provider || "internal",
            status: "blocked",
            failureCategory: "user_quota_exceeded",
            httpStatus: StatusCodes.TOO_MANY_REQUESTS,
            errorMessage: `Monthly ${mapping.limit} quota (${limitVal}) exceeded.`,
          });
          throw new ApiError(
            StatusCodes.TOO_MANY_REQUESTS,
            `Monthly AI ${mapping.limit} quota (${limitVal}) reached.`,
          );
        }
      }
    }
  }
};
