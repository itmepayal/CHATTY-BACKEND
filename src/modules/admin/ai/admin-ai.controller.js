import { z } from "zod";
import { StatusCodes } from "http-status-codes";
import { isValidObjectId } from "mongoose";
import asyncHandler from "../../../middlewares/asyncHandler.middleware.js";
import ApiError from "../../../shared/errors/api-error.js";
import ApiResponse from "../../../shared/responses/api-response.js";
import { AIUsage } from "../../ai/models/ai-usage.model.js";
import { AIModerationReport } from "../../ai/models/ai-moderation-report.model.js";
import { updatePlatformSettings } from "../settings/settings.service.js";
import { recordAuditLog } from "../audit/services/admin-audit.service.js";
import { emitAdminEvent } from "../socket/admin.socket.js";
import * as adminAiService from "./admin-ai.service.js";

export const updateAiQuotaSchema = z.object({
  text: z.coerce.number().int().min(0).max(1000000).optional(),
  images: z.coerce.number().int().min(0).max(100000).optional(),
  voiceMinutes: z.coerce.number().int().min(0).max(100000).optional(),
  analysis: z.coerce.number().int().min(0).max(1000000).optional(),
  month: z.string().regex(/^\d{4}-\d{2}$/).optional(),
  reason: z.string().trim().min(2).max(300).optional(),
});

export const updateAiFeatureSchema = z.object({
  aiAssistantEnabled: z.boolean(),
  reason: z.string().trim().min(2).max(300).optional(),
});

export const updateProviderConfigSchema = z.object({
  geminiEnabled: z.boolean().optional(),
  primaryModel: z.string().trim().max(100).optional(),
  fallbackModels: z.array(z.string().trim().max(100)).max(5).optional(),
  reason: z.string().trim().min(2).max(300).optional(),
});

export const updateFeaturePolicySchema = z.object({
  enabled: z.boolean().optional(),
  dailyUserLimit: z.union([z.coerce.number().int().min(1).max(100000), z.null()]).optional(),
  allowedRoles: z.array(z.string().trim().max(50)).max(10).optional(),
  disabledReason: z.string().trim().max(300).optional(),
  reason: z.string().trim().min(2).max(300).optional(),
});

export const updateQuotaPolicySchema = z.object({
  defaultAiMonthlyQuota: z
    .object({
      text: z.coerce.number().int().min(0).max(1000000).optional(),
      images: z.coerce.number().int().min(0).max(100000).optional(),
      voiceMinutes: z.coerce.number().int().min(0).max(100000).optional(),
      analysis: z.coerce.number().int().min(0).max(1000000).optional(),
    })
    .optional(),
  enforceUserQuotas: z.boolean().optional(),
  quotaWarningThresholds: z.array(z.coerce.number().int().min(10).max(100)).max(6).optional(),
  reason: z.string().trim().min(2).max(300).optional(),
});

export const updateUserRestrictionSchema = z.object({
  aiDisabled: z.boolean().optional(),
  blockedFeatures: z.array(z.string().trim().max(60)).max(20).optional(),
  customDailyCap: z.union([z.coerce.number().int().min(1).max(100000), z.null()]).optional(),
  reason: z.string().trim().min(2).max(300).optional(),
});

export const abortActiveAiSchema = z.object({
  disableGemini: z.boolean().optional(),
  reason: z.string().trim().min(2).max(300).optional(),
});

export const getAiOverview = asyncHandler(async (req, res) => {
  const [overview, modSummary] = await Promise.all([
    adminAiService.getAiControlOverview(req.query),
    AIModerationReport.aggregate([
      { $group: { _id: "$status", count: { $sum: 1 } } },
    ]),
  ]);

  const legacySummary = {
    textRequests: overview.metrics.totalTextRequests,
    imageGenerations: overview.metrics.totalImageGenerations,
    voiceMinutes: overview.metrics.totalVoiceMinutes,
    analysisRequests: overview.metrics.totalAnalysisRequests,
    usersCount: overview.metrics.activeUsers,
    aiAssistantEnabled: overview.aiAssistantEnabled,
    defaultAiMonthlyQuota: overview.defaultQuotas,
    geminiConfigured: overview.provider.geminiConfigured,
    geminiStatus: {
      configured: overview.provider.geminiConfigured,
      enabled: overview.provider.geminiEnabled,
      primaryModel: overview.provider.primaryModel,
      fallbackModels: overview.provider.fallbackModels,
      health: overview.provider.health,
    },
    moderationByStatus: Object.fromEntries(modSummary.map((m) => [m._id, m.count])),
    tokensUsed: overview.metrics.tokensUsed,
    estimatedCostUsd: overview.metrics.estimatedCostUsd,
    averageLatencyMs: overview.metrics.averageLatencyMs,
  };

  return new ApiResponse(
    StatusCodes.OK,
    {
      month: overview.month,
      range: overview.range,
      summary: legacySummary,
      dataAvailability: {
        tokensTracked: overview.metrics.tokens.trackingSupported,
        costTracked: overview.metrics.costEstimation.available,
        latencyTracked: overview.metrics.averageLatencyMs !== null,
        note: overview.metrics.tokens.trackingSupported
          ? "Token metadata is recorded from provider responses when supplied."
          : "Chatty records request telemetry, latency, and monthly counters; Gemini SDK token metadata populates when live Gemini responses include usageMetadata.",
      },
      aiAssistantEnabled: overview.aiAssistantEnabled,
      geminiEnabled: overview.geminiEnabled,
      enforceUserQuotas: overview.enforceUserQuotas,
      quotaWarningThresholds: overview.quotaWarningThresholds,
      defaultQuotas: overview.defaultQuotas,
      provider: overview.provider,
      metrics: overview.metrics,
      trends: overview.trends,
      features: overview.features,
      failureSummary: overview.failureSummary,
      providerSummary: overview.providerSummary,
      moderationReportsCount: overview.moderationReportsCount,
      openModerationReportsCount: overview.openModerationReportsCount,
      usage: {
        items: overview.usage.map((u) => ({ ...u, id: String(u._id) })),
        pagination: overview.pagination,
      },
    },
    "AI operations overview fetched.",
  ).send(res);
});

export const updateAiUserQuota = asyncHandler(async (req, res) => {
  const { userId } = req.params;
  if (!isValidObjectId(userId)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid user ID.");
  }

  const month = req.body.month || new Date().toISOString().slice(0, 7);
  const quotaUpdate = {};
  if (req.body.text !== undefined) quotaUpdate["quotaLimits.text"] = req.body.text;
  if (req.body.images !== undefined) quotaUpdate["quotaLimits.images"] = req.body.images;
  if (req.body.voiceMinutes !== undefined) quotaUpdate["quotaLimits.voiceMinutes"] = req.body.voiceMinutes;
  if (req.body.analysis !== undefined) quotaUpdate["quotaLimits.analysis"] = req.body.analysis;

  if (Object.keys(quotaUpdate).length === 0) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "At least one quota field must be provided.");
  }

  const existing = await AIUsage.findOne({ userId, month }).lean();
  const updated = await AIUsage.findOneAndUpdate(
    { userId, month },
    { $set: quotaUpdate },
    { new: true, upsert: true, setDefaultsOnInsert: true },
  )
    .populate("userId", "fullName username email avatar")
    .lean();

  await recordAuditLog({
    req,
    action: "ai.quota_update",
    targetType: "ai_quota",
    targetId: String(userId),
    reason: req.body.reason || "Monthly AI quota adjusted",
    previousState: existing?.quotaLimits || null,
    newState: updated?.quotaLimits || quotaUpdate,
    metadata: { month, quotaUpdate },
  });

  const evt = {
    userId: String(userId),
    month,
    quotaLimits: updated.quotaLimits,
  };
  emitAdminEvent("admin:global", "admin:ai:usage", evt);
  emitAdminEvent("admin:ai", "admin:ai:usage", evt);

  return new ApiResponse(StatusCodes.OK, { usage: updated }, "AI quota updated.").send(res);
});

export const updateAiFeatureAvailability = asyncHandler(async (req, res) => {
  const { aiAssistantEnabled, reason = "AI feature availability updated" } = req.body;

  const settings = await updatePlatformSettings({
    req,
    patch: { aiAssistantEnabled: Boolean(aiAssistantEnabled) },
    reason,
  });

  const evt = {
    aiAssistantEnabled: Boolean(settings.aiAssistantEnabled),
  };
  emitAdminEvent("admin:global", "admin:ai:usage", evt);
  emitAdminEvent("admin:ai", "admin:ai:config", evt);

  return new ApiResponse(
    StatusCodes.OK,
    { aiAssistantEnabled: settings.aiAssistantEnabled },
    "AI feature availability updated.",
  ).send(res);
});

export const testGeminiProvider = asyncHandler(async (req, res) => {
  const result = await adminAiService.runGeminiProviderHealthCheck({
    actor: req.user,
    req,
  });
  return new ApiResponse(
    StatusCodes.OK,
    result,
    result.ok
      ? "Gemini provider connectivity check passed."
      : `Gemini provider check status: ${result.status}.`,
  ).send(res);
});

export const updateProviderConfig = asyncHandler(async (req, res) => {
  const updated = await adminAiService.updateGeminiProviderConfig({
    ...req.body,
    actor: req.user,
    req,
  });
  return new ApiResponse(
    StatusCodes.OK,
    { provider: updated },
    "AI provider configuration updated.",
  ).send(res);
});

export const updateFeaturePolicy = asyncHandler(async (req, res) => {
  const { featureKey } = req.params;
  const result = await adminAiService.updateAiFeatureGovernance({
    featureKey,
    ...req.body,
    actor: req.user,
    req,
  });
  return new ApiResponse(
    StatusCodes.OK,
    result,
    "AI feature governance policy updated.",
  ).send(res);
});

export const updateQuotaPolicy = asyncHandler(async (req, res) => {
  const result = await adminAiService.updateAiQuotaPolicy({
    ...req.body,
    actor: req.user,
    req,
  });
  return new ApiResponse(
    StatusCodes.OK,
    result,
    "Global AI quota defaults & enforcement policy updated.",
  ).send(res);
});

export const listUsersUsage = asyncHandler(async (req, res) => {
  const result = await adminAiService.listAiRestrictedAndQuotaUsers(req.query);
  return new ApiResponse(
    StatusCodes.OK,
    result,
    "User AI usage and quota governance records fetched.",
  ).send(res);
});

export const getUserDetail = asyncHandler(async (req, res) => {
  const { userId } = req.params;
  if (!isValidObjectId(userId)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid user ID.");
  }
  const result = await adminAiService.getAiUserDetail({
    userId,
    month: req.query.month,
  });
  return new ApiResponse(
    StatusCodes.OK,
    result,
    "User AI detail fetched.",
  ).send(res);
});

export const updateUserRestriction = asyncHandler(async (req, res) => {
  const { userId } = req.params;
  if (!isValidObjectId(userId)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid user ID.");
  }
  const result = await adminAiService.updateAiUserRestriction({
    userId,
    ...req.body,
    actor: req.user,
    req,
  });
  return new ApiResponse(
    StatusCodes.OK,
    result,
    "User AI restriction updated.",
  ).send(res);
});

export const listRequestLogs = asyncHandler(async (req, res) => {
  const result = await adminAiService.listAiRequestLogs(req.query);
  return new ApiResponse(
    StatusCodes.OK,
    result,
    "AI request telemetry logs fetched.",
  ).send(res);
});

export const listAuditLogs = asyncHandler(async (req, res) => {
  const result = await adminAiService.listAiAuditLogs(req.query);
  return new ApiResponse(
    StatusCodes.OK,
    result,
    "AI governance audit logs fetched.",
  ).send(res);
});

export const abortActiveAi = asyncHandler(async (req, res) => {
  const result = await adminAiService.abortInFlightAiRequests({
    ...req.body,
    actor: req.user,
    req,
  });
  return new ApiResponse(
    StatusCodes.OK,
    result,
    "Active in-flight AI requests aborted.",
  ).send(res);
});
