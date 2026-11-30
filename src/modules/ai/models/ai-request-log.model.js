import mongoose from "mongoose";

const AI_REQUEST_CATEGORIES = [
  "text",
  "image",
  "voice",
  "analysis",
  "calling",
  "moderation",
  "admin",
];

const AI_PROVIDERS = ["gemini", "local", "cloudinary", "internal", "aihorde"];

const AI_REQUEST_STATUSES = [
  "success",
  "fallback",
  "error",
  "blocked",
  "rate_limited",
];

const AI_FAILURE_CATEGORIES = [
  "unconfigured",
  "quota_exceeded",
  "rate_limited",
  "timeout",
  "auth_error",
  "model_error",
  "network_error",
  "feature_disabled",
  "provider_disabled",
  "user_quota_exceeded",
  "user_blocked",
  "bad_gateway",
  "unknown",
];

const aiRequestLogSchema = new mongoose.Schema(
  {
    requestId: {
      type: String,
      trim: true,
      maxlength: 128,
      index: true,
      default: null,
    },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      index: true,
      default: null,
    },
    feature: {
      type: String,
      required: true,
      trim: true,
      maxlength: 80,
      index: true,
    },
    category: {
      type: String,
      enum: AI_REQUEST_CATEGORIES,
      default: "text",
      index: true,
    },
    provider: {
      type: String,
      enum: AI_PROVIDERS,
      default: "gemini",
      index: true,
    },
    model: {
      type: String,
      trim: true,
      maxlength: 100,
      default: null,
    },
    status: {
      type: String,
      enum: AI_REQUEST_STATUSES,
      required: true,
      index: true,
    },
    failureCategory: {
      type: String,
      enum: [...AI_FAILURE_CATEGORIES, null],
      default: null,
      index: true,
    },
    latencyMs: {
      type: Number,
      min: 0,
      default: null,
    },
    inputTokens: {
      type: Number,
      min: 0,
      default: null,
    },
    outputTokens: {
      type: Number,
      min: 0,
      default: null,
    },
    totalTokens: {
      type: Number,
      min: 0,
      default: null,
    },
    httpStatus: {
      type: Number,
      default: null,
    },
    errorMessage: {
      type: String,
      trim: true,
      maxlength: 300,
      default: null,
    },
  },
  { timestamps: true },
);

aiRequestLogSchema.index({ createdAt: -1 });
aiRequestLogSchema.index({ feature: 1, createdAt: -1 });
aiRequestLogSchema.index({ status: 1, createdAt: -1 });
aiRequestLogSchema.index({ userId: 1, createdAt: -1 });
// Retain operational AI telemetry logs for 90 days automatically
aiRequestLogSchema.index({ createdAt: 1 }, { expireAfterSeconds: 90 * 24 * 60 * 60 });

export const AIRequestLog =
  mongoose.models.AIRequestLog ||
  mongoose.model("AIRequestLog", aiRequestLogSchema);

export default AIRequestLog;
