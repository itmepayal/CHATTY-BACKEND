import mongoose from "mongoose";

const aiUsageSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    month: {
      type: String, // e.g. "2026-11"
      required: true,
      index: true,
    },
    textRequests: {
      type: Number,
      default: 0,
    },
    imageGenerations: {
      type: Number,
      default: 0,
    },
    voiceMinutes: {
      type: Number,
      default: 0,
    },
    analysisRequests: {
      type: Number,
      default: 0,
    },
    quotaLimits: {
      text: { type: Number, default: 500 },
      images: { type: Number, default: 50 },
      voiceMinutes: { type: Number, default: 60 },
      analysis: { type: Number, default: 200 },
    },
  },
  { timestamps: true },
);

aiUsageSchema.index({ userId: 1, month: 1 }, { unique: true });

export const AIUsage =
  mongoose.models.AIUsage || mongoose.model("AIUsage", aiUsageSchema);

export default AIUsage;
