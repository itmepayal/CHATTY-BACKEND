import { z } from "zod";
import { StatusCodes } from "http-status-codes";
import asyncHandler from "../../../middlewares/asyncHandler.middleware.js";
import ApiResponse from "../../../shared/responses/api-response.js";
import ApiError from "../../../shared/errors/api-error.js";
import AIUsage from "../../ai/models/ai-usage.model.js";
import { AIModerationReport } from "../../ai/models/ai-moderation-report.model.js";
import {
  getPlatformSettings,
  updatePlatformSettings,
} from "../settings/settings.service.js";
import { geminiApiKey } from "../../../shared/constants/app.constants.js";
import { recordAuditLog } from "../audit/services/admin-audit.service.js";
import { isValidObjectId } from "../../../shared/utils/object-id.util.js";
import { emitAdminEvent } from "../socket/admin.socket.js";

export const updateAiQuotaSchema = z.object({
  month: z.string().regex(/^\d{4}-\d{2}$/).optional(),
  text: z.number().int().min(0).max(100000).optional(),
  images: z.number().int().min(0).max(50000).optional(),
  voiceMinutes: z.number().int().min(0).max(50000).optional(),
  analysis: z.number().int().min(0).max(100000).optional(),
  reason: z.string().trim().max(500).optional(),
});

export const updateAiFeatureSchema = z.object({
  aiAssistantEnabled: z.boolean(),
  reason: z.string().trim().max(500).optional(),
});

export const getAiOverview = asyncHandler(async (req, res) => {
  const month = (req.query.month && /^\d{4}-\d{2}$/.test(String(req.query.month)))
    ? String(req.query.month)
    : new Date().toISOString().slice(0, 7);

  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));

  const [agg, usageRows, totalRows, modSummary, globalSettings] = await Promise.all([
    AIUsage.aggregate([
      { $match: { month } },
      {
        $group: {
          _id: null,
          textRequests: { $sum: "$textRequests" },
          imageGenerations: { $sum: "$imageGenerations" },
          voiceMinutes: { $sum: "$voiceMinutes" },
          analysisRequests: { $sum: "$analysisRequests" },
          usersCount: { $sum: 1 },
        },
      },
    ]),
    AIUsage.find({ month })
      .sort({ textRequests: -1, imageGenerations: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .populate("userId", "fullName email username status")
      .lean(),
    AIUsage.countDocuments({ month }),
    AIModerationReport.aggregate([
      { $group: { _id: "$status", count: { $sum: 1 } } },
    ]),
    getPlatformSettings({ fresh: true }),
  ]);

  const geminiConfigured = Boolean(geminiApiKey);
  const geminiHealth = {
    configured: geminiConfigured,
    primaryModel: process.env.GEMINI_MODEL || "gemini-3.8-flash",
    fallbackModels: (process.env.GEMINI_FALLBACK_MODELS || "gemini-3.5-flash-lite")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
  };

  const totals = agg[0] || {
    textRequests: 0,
    imageGenerations: 0,
    voiceMinutes: 0,
    analysisRequests: 0,
    usersCount: 0,
  };

  return new ApiResponse(
    StatusCodes.OK,
    {
      month,
      summary: {
        ...totals,
        aiAssistantEnabled: globalSettings?.aiAssistantEnabled ?? true,
        defaultAiMonthlyQuota: globalSettings?.defaultAiMonthlyQuota || null,
        geminiConfigured,
        geminiStatus: geminiHealth,
        moderationByStatus: Object.fromEntries(modSummary.map((m) => [m._id, m.count])),
        // Explicit nulls: token counts & cost are not recorded by Chatty's AIUsage model
        tokensUsed: null,
        estimatedCostUsd: null,
        averageLatencyMs: null,
      },
      dataAvailability: {
        tokensTracked: false,
        costTracked: false,
        latencyTracked: false,
        note: "Chatty records monthly request counters (text, images, voiceMinutes, analysis) per user.",
      },
      usage: {
        items: usageRows.map((u) => ({ ...u, id: String(u._id) })),
        pagination: {
          page,
          limit,
          total: totalRows,
          totalPages: Math.max(1, Math.ceil(totalRows / limit)),
        },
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

  const updated = await AIUsage.findOneAndUpdate(
    { userId, month },
    { $set: quotaUpdate },
    { new: true, upsert: true, setDefaultsOnInsert: true },
  )
    .populate("userId", "fullName email")
    .lean();

  await recordAuditLog({
    req,
    action: "ai.quota_update",
    targetType: "ai_usage",
    targetId: String(userId),
    reason: req.body.reason || "Monthly AI quota adjusted",
    metadata: { month, quotaUpdate },
  });

  emitAdminEvent("admin:global", "admin:ai:usage", {
    userId: String(userId),
    month,
    quotaLimits: updated.quotaLimits,
  });

  return new ApiResponse(StatusCodes.OK, { usage: updated }, "AI quota updated.").send(res);
});

export const updateAiFeatureAvailability = asyncHandler(async (req, res) => {
  const { aiAssistantEnabled, reason = "AI feature availability updated" } = req.body;

  const settings = await updatePlatformSettings({
    req,
    patch: { aiAssistantEnabled: Boolean(aiAssistantEnabled) },
    reason,
  });

  emitAdminEvent("admin:global", "admin:ai:usage", {
    aiAssistantEnabled: Boolean(settings.aiAssistantEnabled),
  });

  return new ApiResponse(
    StatusCodes.OK,
    { aiAssistantEnabled: settings.aiAssistantEnabled },
    "AI feature availability updated.",
  ).send(res);
});
