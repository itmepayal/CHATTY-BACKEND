import mongoose from "mongoose";

const featureRuleSchema = new mongoose.Schema(
  {
    enabled: { type: Boolean, default: true },
    dailyUserLimit: { type: Number, min: 1, max: 100000, default: null },
    allowedRoles: { type: [String], default: [] },
    blockedUserIds: {
      type: [{ type: mongoose.Schema.Types.ObjectId, ref: "User" }],
      default: [],
    },
    disabledReason: { type: String, trim: true, maxlength: 300, default: "" },
    updatedAt: { type: Date, default: null },
    updatedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
  },
  { _id: false },
);

const userRestrictionSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    aiDisabled: { type: Boolean, default: false },
    blockedFeatures: { type: [String], default: [] },
    customDailyCap: { type: Number, min: 1, max: 100000, default: null },
    reason: { type: String, trim: true, maxlength: 300, default: "" },
    updatedAt: { type: Date, default: Date.now },
    updatedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
  },
  { _id: false },
);

const providerHealthSchema = new mongoose.Schema(
  {
    status: {
      type: String,
      enum: ["unknown", "healthy", "degraded", "unconfigured", "disabled", "error"],
      default: "unknown",
    },
    modelTested: { type: String, trim: true, maxlength: 100, default: null },
    latencyMs: { type: Number, min: 0, default: null },
    errorMessage: { type: String, trim: true, maxlength: 300, default: null },
    lastCheckedAt: { type: Date, default: null },
    lastCheckedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    lastSuccessAt: { type: Date, default: null },
    lastErrorAt: { type: Date, default: null },
  },
  { _id: false },
);

const aiGovernanceConfigSchema = new mongoose.Schema(
  {
    key: {
      type: String,
      required: true,
      unique: true,
      default: "global",
    },
    geminiEnabled: {
      type: Boolean,
      default: true,
    },
    primaryModel: {
      type: String,
      trim: true,
      maxlength: 100,
      default: "",
    },
    fallbackModels: {
      type: [String],
      default: [],
    },
    enforceUserQuotas: {
      type: Boolean,
      default: false,
    },
    quotaWarningThresholds: {
      type: [Number],
      default: [50, 75, 90, 100],
    },
    featureFlags: {
      type: Map,
      of: featureRuleSchema,
      default: {},
    },
    userRestrictions: {
      type: [userRestrictionSchema],
      default: [],
    },
    providerHealth: {
      type: providerHealthSchema,
      default: () => ({}),
    },
    configVersion: {
      type: Number,
      default: 1,
      min: 1,
    },
    updatedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
  },
  { timestamps: true },
);

export const AIGovernanceConfig =
  mongoose.models.AIGovernanceConfig ||
  mongoose.model("AIGovernanceConfig", aiGovernanceConfigSchema);

export default AIGovernanceConfig;
