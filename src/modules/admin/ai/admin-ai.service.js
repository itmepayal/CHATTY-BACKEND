import mongoose from "mongoose";
import { GoogleGenAI } from "@google/genai";
import { StatusCodes } from "http-status-codes";
import ApiError from "../../../shared/errors/api-error.js";
import { geminiApiKey } from "../../../shared/constants/app.constants.js";
import User from "../../users/models/users.model.js";
import { AIUsage } from "../../ai/models/ai-usage.model.js";
import { AIModerationReport } from "../../ai/models/ai-moderation-report.model.js";
import { AIRequestLog } from "../../ai/models/ai-request-log.model.js";
import { AIGovernanceConfig } from "../../ai/models/ai-governance-config.model.js";
import { abortActiveAiRequests } from "../../ai/providers/gemini.provider.js";
import {
  AI_FEATURE_CATALOG,
  SUPPORTED_GEMINI_MODELS,
  classifyAiFailure,
  extractUsageMetadataTokens,
  getAiGovernanceConfig,
  getCurrentMonth,
  invalidateAiGovernanceCache,
  recordAiRequestTelemetry,
  resolveEffectiveGeminiConfig,
  sanitizeProviderErrorMessage,
  updateProviderHealthSnapshot,
} from "../../ai/services/aiGovernance.service.js";
import { recordAuditLog } from "../audit/services/admin-audit.service.js";
import AdminAuditLog from "../audit/models/admin-audit-log.model.js";
import {
  getPlatformSettings,
  updatePlatformSettings,
} from "../settings/settings.service.js";
import { SETTINGS_DEFAULTS } from "../settings/settings.constants.js";
import { emitAdminEvent } from "../socket/admin.socket.js";

const RANGE_WINDOWS_MS = Object.freeze({
  "24h": 24 * 60 * 60 * 1000,
  "7d": 7 * 24 * 60 * 60 * 1000,
  "30d": 30 * 24 * 60 * 60 * 1000,
});

const AI_AUDIT_TARGET_TYPES = Object.freeze([
  "ai_feature",
  "ai_quota",
  "ai_usage",
  "ai_provider",
  "ai_user_restriction",
  "system_setting",
]);

const resolveRangeBounds = ({ range = "7d", month = getCurrentMonth() } = {}) => {
  const now = new Date();
  if (range === "month") {
    const [y, m] = String(month).split("-").map(Number);
    const year = Number.isFinite(y) ? y : now.getUTCFullYear();
    const mon = Number.isFinite(m) && m >= 1 && m <= 12 ? m - 1 : now.getUTCMonth();
    const start = new Date(Date.UTC(year, mon, 1, 0, 0, 0, 0));
    const end = new Date(Date.UTC(year, mon + 1, 1, 0, 0, 0, 0));
    return { start, end: end < now ? end : now, rangeKey: "month" };
  }
  const ms = RANGE_WINDOWS_MS[range] || RANGE_WINDOWS_MS["7d"];
  const start = new Date(now.getTime() - ms);
  return { start, end: now, rangeKey: RANGE_WINDOWS_MS[range] ? range : "7d" };
};

const buildTrendBuckets = async ({ start, end, rangeKey, extraMatch = {} }) => {
  const isHourly = rangeKey === "24h";
  const format = isHourly ? "%Y-%m-%d %H:00" : "%Y-%m-%d";

  const rows = await AIRequestLog.aggregate([
    {
      $match: {
        createdAt: { $gte: start, $lte: end },
        ...extraMatch,
      },
    },
    {
      $group: {
        _id: { $dateToString: { format, date: "$createdAt" } },
        requests: { $sum: 1 },
        errors: {
          $sum: {
            $cond: [{ $in: ["$status", ["error", "blocked", "rate_limited"]] }, 1, 0],
          },
        },
        fallbacks: {
          $sum: { $cond: [{ $eq: ["$status", "fallback"] }, 1, 0] },
        },
        avgLatencyMs: { $avg: "$latencyMs" },
      },
    },
    { $sort: { _id: 1 } },
  ]);

  const rowMap = new Map(rows.map((r) => [r._id, r]));
  const points = [];
  const stepMs = isHourly ? 60 * 60 * 1000 : 24 * 60 * 60 * 1000;
  const cursor = new Date(start);
  if (isHourly) {
    cursor.setUTCMinutes(0, 0, 0);
  } else {
    cursor.setUTCHours(0, 0, 0, 0);
  }

  let guard = 0;
  while (cursor <= end && guard < 60) {
    guard += 1;
    const key = isHourly
      ? `${cursor.toISOString().slice(0, 13).replace("T", " ")}:00`
      : cursor.toISOString().slice(0, 10);
    const label = isHourly ? key.slice(11) : key.slice(5);
    const hit = rowMap.get(key);
    points.push({
      key,
      label,
      value: hit?.requests || 0,
      secondaryValue: (hit?.errors || 0) + (hit?.fallbacks || 0),
      errors: hit?.errors || 0,
      fallbacks: hit?.fallbacks || 0,
      avgLatencyMs: hit?.avgLatencyMs ? Math.round(hit.avgLatencyMs) : null,
    });
    cursor.setTime(cursor.getTime() + stepMs);
  }

  return points;
};

const computeQuotaStatus = (usageDoc, defaultQuotas) => {
  const limits = {
    text: Number(usageDoc?.quotaLimits?.text ?? defaultQuotas.text ?? 500),
    images: Number(usageDoc?.quotaLimits?.images ?? defaultQuotas.images ?? 50),
    voiceMinutes: Number(
      usageDoc?.quotaLimits?.voiceMinutes ?? defaultQuotas.voiceMinutes ?? 60,
    ),
    analysis: Number(
      usageDoc?.quotaLimits?.analysis ?? defaultQuotas.analysis ?? 200,
    ),
  };
  const used = {
    text: Number(usageDoc?.textRequests || 0),
    images: Number(usageDoc?.imageGenerations || 0),
    voiceMinutes: Number(usageDoc?.voiceMinutes || 0),
    analysis: Number(usageDoc?.analysisRequests || 0),
  };

  const pct = (u, l) => (l > 0 ? Math.round((u / l) * 100) : 0);
  const percentages = {
    text: pct(used.text, limits.text),
    images: pct(used.images, limits.images),
    voiceMinutes: pct(used.voiceMinutes, limits.voiceMinutes),
    analysis: pct(used.analysis, limits.analysis),
  };
  const maxPct = Math.max(
    percentages.text,
    percentages.images,
    percentages.voiceMinutes,
    percentages.analysis,
  );
  const tier =
    maxPct >= 100
      ? "exceeded"
      : maxPct >= 90
        ? "critical"
        : maxPct >= 75
          ? "warning"
          : maxPct >= 50
            ? "elevated"
            : "healthy";

  const hasCustomQuota =
    limits.text !== Number(defaultQuotas.text ?? 500) ||
    limits.images !== Number(defaultQuotas.images ?? 50) ||
    limits.voiceMinutes !== Number(defaultQuotas.voiceMinutes ?? 60) ||
    limits.analysis !== Number(defaultQuotas.analysis ?? 200);

  return { limits, used, percentages, maxPct, tier, hasCustomQuota };
};

export const getAiControlOverview = async (query = {}) => {
  const month = String(query.month || getCurrentMonth());
  const range = String(query.range || "7d");
  const page = Math.max(1, Number(query.page || 1));
  const limit = Math.min(100, Math.max(1, Number(query.limit || 20)));
  const search = String(query.search || "").trim();

  const { start, end, rangeKey } = resolveRangeBounds({ range, month });

  const [settings, governance, effectiveGemini, moderationReportsCount, openModerationReportsCount] =
    await Promise.all([
      getPlatformSettings({ fresh: true }),
      getAiGovernanceConfig({ fresh: true }),
      resolveEffectiveGeminiConfig({ fresh: true }),
      AIModerationReport.countDocuments(),
      AIModerationReport.countDocuments({ status: "flagged" }),
    ]);

  const defaultQuotas = {
    text: Number(
      settings?.defaultAiMonthlyQuota?.text ?? SETTINGS_DEFAULTS.defaultAiMonthlyQuota.text,
    ),
    images: Number(
      settings?.defaultAiMonthlyQuota?.images ?? SETTINGS_DEFAULTS.defaultAiMonthlyQuota.images,
    ),
    voiceMinutes: Number(
      settings?.defaultAiMonthlyQuota?.voiceMinutes ??
        SETTINGS_DEFAULTS.defaultAiMonthlyQuota.voiceMinutes,
    ),
    analysis: Number(
      settings?.defaultAiMonthlyQuota?.analysis ??
        SETTINGS_DEFAULTS.defaultAiMonthlyQuota.analysis,
    ),
  };

  let matchedUserIds = null;
  if (search) {
    const safeRegex = new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
    const users = await User.find({
      $or: [{ fullName: safeRegex }, { email: safeRegex }, { username: safeRegex }],
    })
      .select("_id")
      .limit(200)
      .lean();
    matchedUserIds = users.map((u) => u._id);
  }

  const usageFilter = { month };
  if (matchedUserIds) {
    usageFilter.userId = { $in: matchedUserIds };
  } else if (query.userId && mongoose.isValidObjectId(query.userId)) {
    usageFilter.userId = new mongoose.Types.ObjectId(String(query.userId));
  }

  const [usageDocs, totalUsageDocs, allMonthUsageDocs] = await Promise.all([
    AIUsage.find(usageFilter)
      .populate("userId", "fullName username email avatar role status")
      .sort({ textRequests: -1, imageGenerations: -1, updatedAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    AIUsage.countDocuments(usageFilter),
    AIUsage.find({ month }).lean(),
  ]);

  let totalTextRequests = 0;
  let totalImageGenerations = 0;
  let totalVoiceMinutes = 0;
  let totalAnalysisRequests = 0;
  let usersNearLimit = 0;
  let usersExceededLimit = 0;
  let usersWithCustomQuotas = 0;

  for (const row of allMonthUsageDocs) {
    totalTextRequests += Number(row.textRequests || 0);
    totalImageGenerations += Number(row.imageGenerations || 0);
    totalVoiceMinutes += Number(row.voiceMinutes || 0);
    totalAnalysisRequests += Number(row.analysisRequests || 0);
    const qs = computeQuotaStatus(row, defaultQuotas);
    if (qs.tier === "exceeded") usersExceededLimit += 1;
    else if (qs.tier === "warning" || qs.tier === "critical") usersNearLimit += 1;
    if (qs.hasCustomQuota) usersWithCustomQuotas += 1;
  }

  const restrictionByUserId = new Map(
    (governance.userRestrictions || []).map((r) => [String(r.userId), r]),
  );

  const enrichedUsage = usageDocs.map((row) => {
    const uid = row.userId?._id ? String(row.userId._id) : String(row.userId || "");
    const qs = computeQuotaStatus(row, defaultQuotas);
    const restriction = restrictionByUserId.get(uid) || null;
    return {
      ...row,
      quotaStatus: qs,
      restriction: restriction
        ? {
            aiDisabled: Boolean(restriction.aiDisabled),
            blockedFeatures: restriction.blockedFeatures || [],
            customDailyCap: restriction.customDailyCap ?? null,
            reason: restriction.reason || "",
          }
        : null,
    };
  });

  const logMatch = { createdAt: { $gte: start, $lte: end } };
  if (query.feature) logMatch.feature = String(query.feature);
  if (query.provider) logMatch.provider = String(query.provider);
  if (query.status) logMatch.status = String(query.status);

  const [
    statusCounts,
    latencyAgg,
    tokenAgg,
    providerCounts,
    featureCounts,
    failureCounts,
    trends,
    latencyValuesForP95,
  ] = await Promise.all([
    AIRequestLog.aggregate([
      { $match: logMatch },
      { $group: { _id: "$status", count: { $sum: 1 } } },
    ]),
    AIRequestLog.aggregate([
      { $match: { ...logMatch, latencyMs: { $ne: null } } },
      {
        $group: {
          _id: null,
          avgLatencyMs: { $avg: "$latencyMs" },
          minLatencyMs: { $min: "$latencyMs" },
          maxLatencyMs: { $max: "$latencyMs" },
          count: { $sum: 1 },
        },
      },
    ]),
    AIRequestLog.aggregate([
      { $match: { ...logMatch, totalTokens: { $ne: null } } },
      {
        $group: {
          _id: null,
          inputTokens: { $sum: { $ifNull: ["$inputTokens", 0] } },
          outputTokens: { $sum: { $ifNull: ["$outputTokens", 0] } },
          totalTokens: { $sum: { $ifNull: ["$totalTokens", 0] } },
          trackedRequests: { $sum: 1 },
        },
      },
    ]),
    AIRequestLog.aggregate([
      { $match: logMatch },
      {
        $group: {
          _id: "$provider",
          requests: { $sum: 1 },
          errors: {
            $sum: { $cond: [{ $in: ["$status", ["error", "blocked", "rate_limited"]] }, 1, 0] },
          },
          fallbacks: {
            $sum: { $cond: [{ $eq: ["$status", "fallback"] }, 1, 0] },
          },
          avgLatencyMs: { $avg: "$latencyMs" },
        },
      },
    ]),
    AIRequestLog.aggregate([
      { $match: logMatch },
      {
        $group: {
          _id: "$feature",
          requests: { $sum: 1 },
          errors: {
            $sum: { $cond: [{ $in: ["$status", ["error", "blocked", "rate_limited"]] }, 1, 0] },
          },
          fallbacks: {
            $sum: { $cond: [{ $eq: ["$status", "fallback"] }, 1, 0] },
          },
          avgLatencyMs: { $avg: "$latencyMs" },
          lastRequestAt: { $max: "$createdAt" },
        },
      },
    ]),
    AIRequestLog.aggregate([
      { $match: { ...logMatch, failureCategory: { $ne: null } } },
      { $group: { _id: "$failureCategory", count: { $sum: 1 } } },
      { $sort: { count: -1 } },
    ]),
    buildTrendBuckets({ start, end, rangeKey, extraMatch: query.feature ? { feature: String(query.feature) } : {} }),
    AIRequestLog.find({ ...logMatch, latencyMs: { $ne: null } })
      .sort({ latencyMs: 1 })
      .select("latencyMs")
      .limit(2000)
      .lean(),
  ]);

  const statusMap = Object.fromEntries(statusCounts.map((s) => [s._id, s.count]));
  const totalLoggedRequests = Object.values(statusMap).reduce((a, b) => a + b, 0);
  const successfulRequests = statusMap.success || 0;
  const fallbackRequests = statusMap.fallback || 0;
  const failedRequests = statusMap.error || 0;
  const blockedRequests = (statusMap.blocked || 0) + (statusMap.rate_limited || 0);

  const errorRate =
    totalLoggedRequests > 0
      ? Number(((failedRequests / totalLoggedRequests) * 100).toFixed(1))
      : 0;
  const fallbackRate =
    totalLoggedRequests > 0
      ? Number(((fallbackRequests / totalLoggedRequests) * 100).toFixed(1))
      : 0;

  let p95LatencyMs = null;
  if (latencyValuesForP95.length > 0) {
    const idx = Math.min(
      latencyValuesForP95.length - 1,
      Math.floor(latencyValuesForP95.length * 0.95),
    );
    p95LatencyMs = Math.round(latencyValuesForP95[idx].latencyMs);
  }
  const averageLatencyMs = latencyAgg[0]?.avgLatencyMs
    ? Math.round(latencyAgg[0].avgLatencyMs)
    : null;

  const tokenStats = tokenAgg[0] || null;
  const tokensTracked = Boolean(tokenStats && tokenStats.trackedRequests > 0);
  const totalTokensVal = tokensTracked ? tokenStats.totalTokens : null;

  const featureMetricMap = new Map(featureCounts.map((f) => [f._id, f]));
  const features = AI_FEATURE_CATALOG.map((item) => {
    const rule = governance.featureFlags?.[item.key] || null;
    let requests = 0;
    let errors = 0;
    let fallbacks = 0;
    let latencySum = 0;
    let latencyCount = 0;
    let lastRequestAt = null;

    for (const tf of item.telemetryFeatures) {
      const m = featureMetricMap.get(tf);
      if (!m) continue;
      requests += m.requests || 0;
      errors += m.errors || 0;
      fallbacks += m.fallbacks || 0;
      if (typeof m.avgLatencyMs === "number") {
        latencySum += m.avgLatencyMs * (m.requests || 1);
        latencyCount += m.requests || 1;
      }
      if (m.lastRequestAt && (!lastRequestAt || new Date(m.lastRequestAt) > new Date(lastRequestAt))) {
        lastRequestAt = m.lastRequestAt;
      }
    }

    const enabledByPolicy = rule ? rule.enabled !== false : true;
    const effectivelyEnabled = settings?.aiAssistantEnabled !== false && enabledByPolicy;

    return {
      key: item.key,
      label: item.label,
      description: item.description,
      provider: item.provider,
      quotaCategory: item.quotaCategory,
      routes: item.routes,
      enabled: enabledByPolicy,
      effectivelyEnabled,
      dailyUserLimit: rule?.dailyUserLimit ?? null,
      allowedRoles: rule?.allowedRoles || [],
      blockedUsersCount: Array.isArray(rule?.blockedUserIds)
        ? rule.blockedUserIds.length
        : 0,
      disabledReason: rule?.disabledReason || "",
      metrics: {
        requests,
        errors,
        fallbacks,
        avgLatencyMs: latencyCount > 0 ? Math.round(latencySum / latencyCount) : null,
        lastRequestAt,
      },
    };
  });

  const providerSummary = {
    textProvider: effectiveGemini.geminiConfigured
      ? "Google Gemini + Local Fallback"
      : "Local Linguistic Fallback (GEMINI_API_KEY missing)",
    imageProvider: "Local Procedural SVG & DiceBear + Cloudinary BgRemoval",
    voiceProvider: "Internal Placeholder Voice Engine",
    callingCaptionProvider: effectiveGemini.geminiConfigured
      ? "Google Gemini + Dictionary Fallback"
      : "Dictionary Fallback",
    breakdown: providerCounts.map((p) => ({
      provider: p._id,
      requests: p.requests,
      errors: p.errors,
      fallbacks: p.fallbacks,
      avgLatencyMs: p.avgLatencyMs ? Math.round(p.avgLatencyMs) : null,
    })),
  };

  return {
    month,
    range: rangeKey,
    aiAssistantEnabled: settings?.aiAssistantEnabled !== false,
    geminiEnabled: effectiveGemini.geminiEnabled,
    enforceUserQuotas: Boolean(governance.enforceUserQuotas),
    quotaWarningThresholds: governance.quotaWarningThresholds || [50, 75, 90, 100],
    defaultQuotas,
    provider: {
      geminiConfigured: effectiveGemini.geminiConfigured,
      geminiEnabled: effectiveGemini.geminiEnabled,
      primaryModel: effectiveGemini.primaryModel,
      fallbackModels: effectiveGemini.fallbackModels,
      modelsSource: effectiveGemini.source,
      supportedModels: SUPPORTED_GEMINI_MODELS,
      callingCaptionModel: effectiveGemini.primaryModel,
      health: governance.providerHealth,
    },
    metrics: {
      activeUsers: allMonthUsageDocs.length,
      totalTextRequests,
      totalImageGenerations,
      totalVoiceMinutes,
      totalAnalysisRequests,
      tokensUsed: totalTokensVal,
      estimatedCostUsd: null,
      averageLatencyMs,
      p95LatencyMs,
      totalLoggedRequests,
      successfulRequests,
      fallbackRequests,
      failedRequests,
      blockedRequests,
      errorRate,
      fallbackRate,
      tokens: {
        input: tokensTracked ? tokenStats.inputTokens : null,
        output: tokensTracked ? tokenStats.outputTokens : null,
        total: totalTokensVal,
        trackedRequests: tokenStats?.trackedRequests || 0,
        trackingSupported: tokensTracked,
        note: tokensTracked
          ? null
          : "No Gemini token metadata recorded yet in this window.",
      },
      costEstimation: {
        available: false,
        estimatedCostUsd: null,
        note: "Provider billing rate table is not configured; exact USD cost is unavailable.",
      },
      usersNearLimit,
      usersExceededLimit,
      usersWithCustomQuotas,
      restrictedUsersCount: (governance.userRestrictions || []).filter(
        (r) => r.aiDisabled || (r.blockedFeatures && r.blockedFeatures.length > 0),
      ).length,
    },
    trends,
    features,
    failureSummary: failureCounts.map((f) => ({
      category: f._id,
      count: f.count,
    })),
    usage: enrichedUsage,
    pagination: {
      page,
      limit,
      total: totalUsageDocs,
      totalPages: Math.max(1, Math.ceil(totalUsageDocs / limit)),
    },
    moderationReportsCount,
    openModerationReportsCount,
    providerSummary,
  };
};

export const runGeminiProviderHealthCheck = async ({ actor = null, req = null } = {}) => {
  const effectiveGemini = await resolveEffectiveGeminiConfig({ fresh: true });
  const modelTested = effectiveGemini.primaryModel;
  const actorId = actor?._id || actor?.id || null;

  if (!geminiApiKey) {
    const health = await updateProviderHealthSnapshot({
      status: "unconfigured",
      modelTested,
      latencyMs: null,
      errorMessage: "GEMINI_API_KEY is not configured in server environment.",
      checkedBy: actorId,
    });
    await recordAuditLog({
      req,
      actor,
      action: "ai.provider.tested",
      targetType: "ai_provider",
      targetId: "gemini",
      status: "failure",
      failureCode: "UNCONFIGURED",
      description: "Gemini connectivity test skipped: GEMINI_API_KEY missing.",
    });
    emitAdminEvent("admin:ai", "admin:ai:provider_tested", {
      ok: false,
      status: "unconfigured",
      modelTested,
    });
    return {
      ok: false,
      status: "unconfigured",
      modelTested,
      latencyMs: null,
      errorMessage: "GEMINI_API_KEY is not configured in server environment.",
      health: health?.providerHealth,
    };
  }

  if (!effectiveGemini.geminiEnabled) {
    const health = await updateProviderHealthSnapshot({
      status: "disabled",
      modelTested,
      latencyMs: null,
      errorMessage: "Gemini provider is paused in AI Governance configuration.",
      checkedBy: actorId,
    });
    return {
      ok: false,
      status: "disabled",
      modelTested,
      latencyMs: null,
      errorMessage: "Gemini provider is currently disabled by AI Governance policy.",
      health: health?.providerHealth,
    };
  }

  const startedAt = Date.now();
  try {
    const client = new GoogleGenAI({ apiKey: geminiApiKey });
    const response = await client.models.generateContent({
      model: modelTested,
      contents: "Respond with OK.",
      config: {
        maxOutputTokens: 16,
        temperature: 0,
        httpOptions: { timeout: 10000 },
      },
    });
    const latencyMs = Date.now() - startedAt;
    const tokens = extractUsageMetadataTokens(response);

    const health = await updateProviderHealthSnapshot({
      status: "healthy",
      modelTested,
      latencyMs,
      checkedBy: actorId,
    });

    await recordAiRequestTelemetry({
      userId: actorId,
      feature: "admin.provider_test",
      category: "admin",
      provider: "gemini",
      model: modelTested,
      status: "success",
      latencyMs,
      ...tokens,
      httpStatus: 200,
    });

    await recordAuditLog({
      req,
      actor,
      action: "ai.provider.tested",
      targetType: "ai_provider",
      targetId: "gemini",
      description: `Gemini connectivity test succeeded on ${modelTested} (${latencyMs}ms).`,
      metadata: { modelTested, latencyMs, ...tokens },
    });

    emitAdminEvent("admin:ai", "admin:ai:provider_tested", {
      ok: true,
      status: "healthy",
      modelTested,
      latencyMs,
    });

    return {
      ok: true,
      status: "healthy",
      modelTested,
      latencyMs,
      tokens,
      health: health?.providerHealth,
    };
  } catch (err) {
    const latencyMs = Date.now() - startedAt;
    const errStatus =
      typeof err?.status === "number"
        ? err.status
        : typeof err?.statusCode === "number"
          ? err.statusCode
          : 502;
    const failureCategory = classifyAiFailure(err, errStatus);
    const cleanErr = sanitizeProviderErrorMessage(
      err?.message || "Gemini connectivity check failed.",
    );

    const health = await updateProviderHealthSnapshot({
      status: "error",
      modelTested,
      latencyMs,
      errorMessage: cleanErr,
      checkedBy: actorId,
    });

    await recordAiRequestTelemetry({
      userId: actorId,
      feature: "admin.provider_test",
      category: "admin",
      provider: "gemini",
      model: modelTested,
      status: "error",
      failureCategory,
      latencyMs,
      httpStatus: errStatus,
      errorMessage: cleanErr,
    });

    await recordAuditLog({
      req,
      actor,
      action: "ai.provider.tested",
      targetType: "ai_provider",
      targetId: "gemini",
      status: "failure",
      failureCode: failureCategory,
      description: `Gemini connectivity test failed on ${modelTested}: ${cleanErr}`,
      metadata: { modelTested, latencyMs, failureCategory },
    });

    emitAdminEvent("admin:ai", "admin:ai:provider_tested", {
      ok: false,
      status: "error",
      modelTested,
      latencyMs,
      failureCategory,
    });

    return {
      ok: false,
      status: "error",
      modelTested,
      latencyMs,
      failureCategory,
      errorMessage: cleanErr,
      health: health?.providerHealth,
    };
  }
};

export const updateGeminiProviderConfig = async ({
  geminiEnabled,
  primaryModel,
  fallbackModels,
  reason = "Gemini provider configuration updated",
  actor = null,
  req = null,
}) => {
  const prev = await getAiGovernanceConfig({ fresh: true });
  const setObj = {
    updatedBy: actor?._id || actor?.id || null,
  };

  if (typeof geminiEnabled === "boolean") {
    setObj.geminiEnabled = geminiEnabled;
  }
  if (typeof primaryModel === "string") {
    const trimmed = primaryModel.trim();
    if (trimmed && !SUPPORTED_GEMINI_MODELS.includes(trimmed)) {
      throw new ApiError(
        StatusCodes.BAD_REQUEST,
        `Unsupported primary Gemini model: ${trimmed}`,
      );
    }
    setObj.primaryModel = trimmed;
  }
  if (Array.isArray(fallbackModels)) {
    const cleanList = fallbackModels.map((m) => String(m).trim()).filter(Boolean);
    for (const m of cleanList) {
      if (!SUPPORTED_GEMINI_MODELS.includes(m)) {
        throw new ApiError(
          StatusCodes.BAD_REQUEST,
          `Unsupported fallback Gemini model: ${m}`,
        );
      }
    }
    setObj.fallbackModels = Array.from(new Set(cleanList));
  }

  const updated = await AIGovernanceConfig.findOneAndUpdate(
    { key: "global" },
    {
      $set: setObj,
      $inc: { configVersion: 1 },
      $setOnInsert: { key: "global" },
    },
    { upsert: true, new: true },
  ).lean();

  invalidateAiGovernanceCache();

  await recordAuditLog({
    req,
    actor,
    action: "ai.provider.config_updated",
    targetType: "ai_provider",
    targetId: "gemini",
    reason,
    previousState: {
      geminiEnabled: prev.geminiEnabled,
      primaryModel: prev.primaryModel || "(env default)",
      fallbackModels: prev.fallbackModels,
    },
    newState: {
      geminiEnabled: updated.geminiEnabled,
      primaryModel: updated.primaryModel || "(env default)",
      fallbackModels: updated.fallbackModels,
    },
  });

  emitAdminEvent("admin:ai", "admin:ai:config", {
    geminiEnabled: updated.geminiEnabled,
    primaryModel: updated.primaryModel,
    configVersion: updated.configVersion,
  });

  return resolveEffectiveGeminiConfig({ fresh: true });
};

export const updateAiFeatureGovernance = async ({
  featureKey,
  enabled,
  dailyUserLimit,
  allowedRoles,
  disabledReason,
  reason = "AI feature policy updated",
  actor = null,
  req = null,
}) => {
  const catalog = AI_FEATURE_CATALOG.find((f) => f.key === featureKey);
  if (!catalog) {
    throw new ApiError(StatusCodes.BAD_REQUEST, `Unknown AI feature key: ${featureKey}`);
  }

  const prev = await getAiGovernanceConfig({ fresh: true });
  const prevRule = prev.featureFlags?.[featureKey] || {
    enabled: true,
    dailyUserLimit: null,
    allowedRoles: [],
    disabledReason: "",
  };

  const nextRule = {
    enabled: typeof enabled === "boolean" ? enabled : prevRule.enabled !== false,
    dailyUserLimit:
      dailyUserLimit === null || dailyUserLimit === undefined
        ? dailyUserLimit === null
          ? null
          : prevRule.dailyUserLimit ?? null
        : Number(dailyUserLimit),
    allowedRoles: Array.isArray(allowedRoles)
      ? allowedRoles
      : prevRule.allowedRoles || [],
    blockedUserIds: prevRule.blockedUserIds || [],
    disabledReason:
      typeof disabledReason === "string"
        ? disabledReason.trim().slice(0, 300)
        : prevRule.disabledReason || "",
    updatedAt: new Date(),
    updatedBy: actor?._id || actor?.id || null,
  };

  const updated = await AIGovernanceConfig.findOneAndUpdate(
    { key: "global" },
    {
      $set: {
        [`featureFlags.${featureKey}`]: nextRule,
        updatedBy: actor?._id || actor?.id || null,
      },
      $inc: { configVersion: 1 },
      $setOnInsert: { key: "global" },
    },
    { upsert: true, new: true },
  ).lean();

  invalidateAiGovernanceCache();

  await recordAuditLog({
    req,
    actor,
    action: "ai.feature.policy_updated",
    targetType: "ai_feature",
    targetId: featureKey,
    reason,
    previousState: {
      enabled: prevRule.enabled,
      dailyUserLimit: prevRule.dailyUserLimit,
      allowedRoles: prevRule.allowedRoles,
    },
    newState: {
      enabled: nextRule.enabled,
      dailyUserLimit: nextRule.dailyUserLimit,
      allowedRoles: nextRule.allowedRoles,
      disabledReason: nextRule.disabledReason,
    },
  });

  emitAdminEvent("admin:ai", "admin:ai:config", {
    featureKey,
    enabled: nextRule.enabled,
    configVersion: updated.configVersion,
  });

  return { featureKey, rule: nextRule };
};

export const updateAiQuotaPolicy = async ({
  defaultAiMonthlyQuota,
  enforceUserQuotas,
  quotaWarningThresholds,
  reason = "Global AI quota defaults & policy updated",
  actor = null,
  req = null,
}) => {
  const prevGov = await getAiGovernanceConfig({ fresh: true });
  let updatedSettings = null;

  if (defaultAiMonthlyQuota && typeof defaultAiMonthlyQuota === "object") {
    updatedSettings = await updatePlatformSettings({
      req,
      actor,
      patch: { defaultAiMonthlyQuota },
      reason,
    });
  }

  const setObj = { updatedBy: actor?._id || actor?.id || null };
  if (typeof enforceUserQuotas === "boolean") {
    setObj.enforceUserQuotas = enforceUserQuotas;
  }
  if (Array.isArray(quotaWarningThresholds) && quotaWarningThresholds.length > 0) {
    setObj.quotaWarningThresholds = Array.from(
      new Set(
        quotaWarningThresholds
          .map((n) => Number(n))
          .filter((n) => Number.isFinite(n) && n >= 10 && n <= 100),
      ),
    ).sort((a, b) => a - b);
  }

  const updatedGov = await AIGovernanceConfig.findOneAndUpdate(
    { key: "global" },
    {
      $set: setObj,
      $inc: { configVersion: 1 },
      $setOnInsert: { key: "global" },
    },
    { upsert: true, new: true },
  ).lean();

  invalidateAiGovernanceCache();

  await recordAuditLog({
    req,
    actor,
    action: "ai.quota.defaults_updated",
    targetType: "ai_quota",
    targetId: "global",
    reason,
    previousState: {
      enforceUserQuotas: prevGov.enforceUserQuotas,
      quotaWarningThresholds: prevGov.quotaWarningThresholds,
    },
    newState: {
      enforceUserQuotas: updatedGov.enforceUserQuotas,
      quotaWarningThresholds: updatedGov.quotaWarningThresholds,
      defaultAiMonthlyQuota:
        updatedSettings?.defaultAiMonthlyQuota || undefined,
    },
  });

  emitAdminEvent("admin:ai", "admin:ai:config", {
    enforceUserQuotas: updatedGov.enforceUserQuotas,
    configVersion: updatedGov.configVersion,
  });

  const latestSettings = await getPlatformSettings({ fresh: true });
  return {
    defaultQuotas: latestSettings.defaultAiMonthlyQuota,
    enforceUserQuotas: updatedGov.enforceUserQuotas,
    quotaWarningThresholds: updatedGov.quotaWarningThresholds,
  };
};

export const updateAiUserRestriction = async ({
  userId,
  aiDisabled,
  blockedFeatures = [],
  customDailyCap = null,
  reason = "Updated user AI restriction",
  actor = null,
  req = null,
}) => {
  const user = await User.findById(userId).select("_id fullName username email");
  if (!user) {
    throw new ApiError(StatusCodes.NOT_FOUND, "Target user not found.");
  }

  const validFeatureKeys = new Set(AI_FEATURE_CATALOG.map((f) => f.key));
  const cleanBlockedFeatures = Array.from(
    new Set(blockedFeatures.filter((k) => validFeatureKeys.has(k))),
  );

  const gov = await getAiGovernanceConfig({ fresh: true });
  const prevRestriction =
    (gov.userRestrictions || []).find((r) => String(r.userId) === String(userId)) ||
    null;

  await AIGovernanceConfig.findOneAndUpdate(
    { key: "global" },
    {
      $pull: { userRestrictions: { userId: user._id } },
      $setOnInsert: { key: "global" },
    },
    { upsert: true },
  );

  const shouldPersist =
    Boolean(aiDisabled) ||
    cleanBlockedFeatures.length > 0 ||
    (customDailyCap !== null && customDailyCap !== undefined);

  const nextEntry = shouldPersist
    ? {
        userId: user._id,
        aiDisabled: Boolean(aiDisabled),
        blockedFeatures: cleanBlockedFeatures,
        customDailyCap:
          customDailyCap !== null && customDailyCap !== undefined
            ? Number(customDailyCap)
            : null,
        reason: String(reason || "").slice(0, 300),
        updatedAt: new Date(),
        updatedBy: actor?._id || actor?.id || null,
      }
    : null;

  if (nextEntry) {
    await AIGovernanceConfig.findOneAndUpdate(
      { key: "global" },
      {
        $push: { userRestrictions: nextEntry },
        $inc: { configVersion: 1 },
        $set: { updatedBy: actor?._id || actor?.id || null },
      },
    );
  } else {
    await AIGovernanceConfig.findOneAndUpdate(
      { key: "global" },
      { $inc: { configVersion: 1 }, $set: { updatedBy: actor?._id || actor?.id || null } },
    );
  }

  invalidateAiGovernanceCache();

  await recordAuditLog({
    req,
    actor,
    action: "ai.user.restriction_updated",
    targetType: "ai_user_restriction",
    targetId: String(userId),
    reason,
    previousState: prevRestriction
      ? {
          aiDisabled: prevRestriction.aiDisabled,
          blockedFeatures: prevRestriction.blockedFeatures,
          customDailyCap: prevRestriction.customDailyCap,
        }
      : { aiDisabled: false, blockedFeatures: [], customDailyCap: null },
    newState: nextEntry || { aiDisabled: false, blockedFeatures: [], customDailyCap: null },
  });

  emitAdminEvent("admin:ai", "admin:ai:config", {
    userId: String(userId),
    restriction: nextEntry,
  });

  return {
    user: {
      _id: user._id,
      fullName: user.fullName,
      username: user.username,
      email: user.email,
    },
    restriction: nextEntry,
  };
};

export const getAiUserDetail = async ({ userId, month = getCurrentMonth() }) => {
  const user = await User.findById(userId)
    .select("_id fullName username email avatar role status createdAt")
    .lean();
  if (!user) {
    throw new ApiError(StatusCodes.NOT_FOUND, "Target user not found.");
  }

  const [settings, governance, usage, recentLogs, moderationCount] = await Promise.all([
    getPlatformSettings({ fresh: true }),
    getAiGovernanceConfig({ fresh: true }),
    AIUsage.findOne({ userId: user._id, month }).lean(),
    AIRequestLog.find({ userId: user._id })
      .sort({ createdAt: -1 })
      .limit(25)
      .lean(),
    AIModerationReport.countDocuments({ flaggedBy: user._id }),
  ]);

  const defaultQuotas =
    settings?.defaultAiMonthlyQuota || SETTINGS_DEFAULTS.defaultAiMonthlyQuota;
  const effectiveUsage = usage || {
    userId: user._id,
    month,
    textRequests: 0,
    imageGenerations: 0,
    voiceMinutes: 0,
    analysisRequests: 0,
    quotaLimits: defaultQuotas,
  };
  const quotaStatus = computeQuotaStatus(effectiveUsage, defaultQuotas);
  const restriction =
    (governance.userRestrictions || []).find(
      (r) => String(r.userId) === String(user._id),
    ) || null;

  return {
    user,
    month,
    usage: effectiveUsage,
    quotaStatus,
    restriction,
    recentLogs,
    moderationCount,
  };
};

export const listAiRequestLogs = async (query = {}) => {
  const page = Math.max(1, Number(query.page || 1));
  const limit = Math.min(100, Math.max(1, Number(query.limit || 25)));
  const range = String(query.range || "7d");
  const month = String(query.month || getCurrentMonth());
  const { start, end } = resolveRangeBounds({ range, month });

  const filter = { createdAt: { $gte: start, $lte: end } };
  if (query.status && query.status !== "all") filter.status = String(query.status);
  if (query.provider && query.provider !== "all") filter.provider = String(query.provider);
  if (query.feature && query.feature !== "all") filter.feature = String(query.feature);
  if (query.failureCategory && query.failureCategory !== "all") {
    filter.failureCategory = String(query.failureCategory);
  }
  if (query.userId && mongoose.isValidObjectId(query.userId)) {
    filter.userId = new mongoose.Types.ObjectId(String(query.userId));
  }
  if (query.search) {
    const safeRegex = new RegExp(
      String(query.search).trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
      "i",
    );
    filter.$or = [
      { feature: safeRegex },
      { model: safeRegex },
      { requestId: safeRegex },
      { errorMessage: safeRegex },
    ];
  }

  const [logs, total, diagnostics] = await Promise.all([
    AIRequestLog.find(filter)
      .populate("userId", "fullName username email avatar")
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    AIRequestLog.countDocuments(filter),
    AIRequestLog.aggregate([
      { $match: { createdAt: { $gte: start, $lte: end }, failureCategory: { $ne: null } } },
      {
        $group: {
          _id: "$failureCategory",
          count: { $sum: 1 },
          lastOccurredAt: { $max: "$createdAt" },
          sampleMessage: { $first: "$errorMessage" },
        },
      },
      { $sort: { count: -1 } },
    ]),
  ]);

  return {
    logs,
    diagnostics: diagnostics.map((d) => ({
      failureCategory: d._id,
      count: d.count,
      lastOccurredAt: d.lastOccurredAt,
      sampleMessage: d.sampleMessage,
    })),
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    },
  };
};

export const listAiAuditLogs = async (query = {}) => {
  const page = Math.max(1, Number(query.page || 1));
  const limit = Math.min(100, Math.max(1, Number(query.limit || 25)));
  const filter = {
    $or: [
      { targetType: { $in: AI_AUDIT_TARGET_TYPES } },
      { action: { $regex: /^ai\./i } },
    ],
  };

  if (query.search) {
    const safeRegex = new RegExp(
      String(query.search).trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
      "i",
    );
    filter.$and = [
      {
        $or: [
          { action: safeRegex },
          { actorEmail: safeRegex },
          { targetId: safeRegex },
          { description: safeRegex },
          { reason: safeRegex },
        ],
      },
    ];
  }

  const [logs, total] = await Promise.all([
    AdminAuditLog.find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    AdminAuditLog.countDocuments(filter),
  ]);

  return {
    logs,
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    },
  };
};

export const listAiRestrictedAndQuotaUsers = async (query = {}) => {
  const month = String(query.month || getCurrentMonth());
  const page = Math.max(1, Number(query.page || 1));
  const limit = Math.min(100, Math.max(1, Number(query.limit || 20)));
  const search = String(query.search || "").trim();
  const statusFilter = String(query.quotaFilter || "all");

  const [settings, governance] = await Promise.all([
    getPlatformSettings({ fresh: true }),
    getAiGovernanceConfig({ fresh: true }),
  ]);

  const defaultQuotas =
    settings?.defaultAiMonthlyQuota || SETTINGS_DEFAULTS.defaultAiMonthlyQuota;
  const restrictionMap = new Map(
    (governance.userRestrictions || []).map((r) => [String(r.userId), r]),
  );

  const userFilter = {};
  if (search) {
    const safeRegex = new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
    userFilter.$or = [
      { fullName: safeRegex },
      { username: safeRegex },
      { email: safeRegex },
    ];
  }

  const [usageDocs, restrictedUsers] = await Promise.all([
    AIUsage.find({ month })
      .populate("userId", "fullName username email avatar role status")
      .lean(),
    governance.userRestrictions?.length
      ? User.find({
          _id: { $in: governance.userRestrictions.map((r) => r.userId) },
        })
          .select("_id fullName username email avatar role status")
          .lean()
      : [],
  ]);

  const mergedMap = new Map();
  for (const row of usageDocs) {
    if (!row.userId) continue;
    const uid = String(row.userId._id || row.userId);
    const qs = computeQuotaStatus(row, defaultQuotas);
    const restriction = restrictionMap.get(uid) || null;
    mergedMap.set(uid, {
      userId: row.userId,
      month,
      textRequests: row.textRequests || 0,
      imageGenerations: row.imageGenerations || 0,
      voiceMinutes: row.voiceMinutes || 0,
      analysisRequests: row.analysisRequests || 0,
      quotaLimits: qs.limits,
      quotaStatus: qs,
      restriction,
    });
  }

  for (const u of restrictedUsers) {
    const uid = String(u._id);
    if (mergedMap.has(uid)) continue;
    const emptyUsage = {
      userId: u,
      month,
      textRequests: 0,
      imageGenerations: 0,
      voiceMinutes: 0,
      analysisRequests: 0,
      quotaLimits: defaultQuotas,
    };
    mergedMap.set(uid, {
      ...emptyUsage,
      quotaStatus: computeQuotaStatus(emptyUsage, defaultQuotas),
      restriction: restrictionMap.get(uid) || null,
    });
  }

  // If searching for a user who hasn't used AI yet, surface them so Super Admin can configure custom quotas/restrictions proactively
  if (search) {
    const matched = await User.find(userFilter)
      .select("_id fullName username email avatar role status")
      .limit(20)
      .lean();
    for (const u of matched) {
      const uid = String(u._id);
      if (mergedMap.has(uid)) continue;
      const emptyUsage = {
        userId: u,
        month,
        textRequests: 0,
        imageGenerations: 0,
        voiceMinutes: 0,
        analysisRequests: 0,
        quotaLimits: defaultQuotas,
      };
      mergedMap.set(uid, {
        ...emptyUsage,
        quotaStatus: computeQuotaStatus(emptyUsage, defaultQuotas),
        restriction: restrictionMap.get(uid) || null,
      });
    }
  }

  let items = Array.from(mergedMap.values());
  if (search) {
    const qLower = search.toLowerCase();
    items = items.filter((item) => {
      const u = item.userId || {};
      return (
        String(u.fullName || "").toLowerCase().includes(qLower) ||
        String(u.username || "").toLowerCase().includes(qLower) ||
        String(u.email || "").toLowerCase().includes(qLower)
      );
    });
  }

  if (statusFilter === "near_limit") {
    items = items.filter(
      (i) => i.quotaStatus.tier === "warning" || i.quotaStatus.tier === "critical",
    );
  } else if (statusFilter === "exceeded") {
    items = items.filter((i) => i.quotaStatus.tier === "exceeded");
  } else if (statusFilter === "restricted") {
    items = items.filter(
      (i) =>
        i.restriction &&
        (i.restriction.aiDisabled || (i.restriction.blockedFeatures?.length || 0) > 0),
    );
  } else if (statusFilter === "custom_quota") {
    items = items.filter((i) => i.quotaStatus.hasCustomQuota);
  }

  items.sort((a, b) => {
    const reqA =
      a.textRequests + a.imageGenerations + a.voiceMinutes + a.analysisRequests;
    const reqB =
      b.textRequests + b.imageGenerations + b.voiceMinutes + b.analysisRequests;
    return reqB - reqA;
  });

  const total = items.length;
  const paged = items.slice((page - 1) * limit, page * limit);

  return {
    items: paged,
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    },
  };
};

export const abortInFlightAiRequests = async ({
  disableGemini = false,
  reason = "Emergency AI request abort triggered by Super Admin",
  actor = null,
  req = null,
}) => {
  const abortedCount = abortActiveAiRequests();

  if (disableGemini) {
    await AIGovernanceConfig.findOneAndUpdate(
      { key: "global" },
      {
        $set: {
          geminiEnabled: false,
          updatedBy: actor?._id || actor?.id || null,
        },
        $inc: { configVersion: 1 },
        $setOnInsert: { key: "global" },
      },
      { upsert: true },
    );
    invalidateAiGovernanceCache();
  }

  await recordAuditLog({
    req,
    actor,
    action: "ai.provider.aborted",
    targetType: "ai_provider",
    targetId: "gemini",
    reason,
    metadata: { abortedCount, disableGemini: Boolean(disableGemini) },
  });

  emitAdminEvent("admin:ai", "admin:ai:config", {
    abortedCount,
    geminiEnabled: disableGemini ? false : undefined,
  });

  return {
    abortedCount,
    geminiDisabled: Boolean(disableGemini),
  };
};
