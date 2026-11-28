import { AIUsage } from "../models/ai-usage.model.js";
import { emitAdminEvent } from "../../admin/socket/admin.socket.js";

const getCurrentMonthKey = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
};

export const trackUsage = async ({ userId, type = "text", count = 1 }) => {
  if (!userId) return null;
  const month = getCurrentMonthKey();

  const updateField =
    type === "image"
      ? { $inc: { imageGenerations: count } }
      : type === "voice"
        ? { $inc: { voiceMinutes: count } }
        : type === "analysis"
          ? { $inc: { analysisRequests: count } }
          : { $inc: { textRequests: count } };

  const doc = await AIUsage.findOneAndUpdate(
    { userId, month },
    updateField,
    { upsert: true, new: true, setDefaultsOnInsert: true },
  );
  emitAdminEvent("admin:global", "admin:ai:usage", {
    userId: String(userId),
    type,
    month,
  });
  return doc;
};

export const getUserUsage = async (userId) => {
  const month = getCurrentMonthKey();
  if (!userId) {
    return {
      month,
      textRequests: 0,
      imageGenerations: 0,
      voiceMinutes: 0,
      analysisRequests: 0,
      quotaLimits: { text: 500, images: 50, voiceMinutes: 60, analysis: 200 },
    };
  }
  let usage = await AIUsage.findOne({ userId, month });
  if (!usage) {
    usage = await AIUsage.create({ userId, month });
  }
  return usage;
};
