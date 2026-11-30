import mongoose from "mongoose";
import { AIUsage } from "../models/ai-usage.model.js";
import { emitAdminEvent } from "../../admin/socket/admin.socket.js";
import { getPlatformSettings } from "../../admin/settings/settings.service.js";
import { SETTINGS_DEFAULTS } from "../../admin/settings/settings.constants.js";

const getCurrentMonthKey = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
};

const resolveDefaultQuotas = async () => {
  try {
    if (mongoose.connection.readyState === 1) {
      const settings = await getPlatformSettings();
      if (settings?.defaultAiMonthlyQuota) {
        return {
          text: Number(settings.defaultAiMonthlyQuota.text ?? 500),
          images: Number(settings.defaultAiMonthlyQuota.images ?? 50),
          voiceMinutes: Number(settings.defaultAiMonthlyQuota.voiceMinutes ?? 60),
          analysis: Number(settings.defaultAiMonthlyQuota.analysis ?? 200),
        };
      }
    }
  } catch {
    // Fallback cleanly to defaults
  }
  return { ...SETTINGS_DEFAULTS.defaultAiMonthlyQuota };
};

export const trackUsage = async ({ userId, type = "text", count = 1 }) => {
  if (!userId || mongoose.connection.readyState !== 1) return null;
  const month = getCurrentMonthKey();
  const defaultQuotas = await resolveDefaultQuotas();

  const incField =
    type === "image"
      ? { imageGenerations: count }
      : type === "voice"
        ? { voiceMinutes: count }
        : type === "analysis"
          ? { analysisRequests: count }
          : { textRequests: count };

  const doc = await AIUsage.findOneAndUpdate(
    { userId, month },
    {
      $inc: incField,
      $setOnInsert: {
        userId,
        month,
        quotaLimits: defaultQuotas,
      },
    },
    { upsert: true, new: true },
  );
  const evt = {
    userId: String(userId),
    type,
    month,
  };
  emitAdminEvent("admin:global", "admin:ai:usage", evt);
  emitAdminEvent("admin:ai", "admin:ai:usage", evt);
  return doc;
};

export const getUserUsage = async (userId) => {
  const month = getCurrentMonthKey();
  const defaultQuotas = await resolveDefaultQuotas();
  if (!userId || mongoose.connection.readyState !== 1) {
    return {
      month,
      textRequests: 0,
      imageGenerations: 0,
      voiceMinutes: 0,
      analysisRequests: 0,
      quotaLimits: defaultQuotas,
    };
  }
  let usage = await AIUsage.findOne({ userId, month });
  if (!usage) {
    usage = await AIUsage.create({
      userId,
      month,
      quotaLimits: defaultQuotas,
    });
  }
  return usage;
};
