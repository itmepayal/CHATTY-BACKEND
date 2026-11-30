import mongoose from "mongoose";

const aiModerationReportSchema = new mongoose.Schema(
  {
    flaggedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    targetUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    category: {
      type: String,
      enum: ["spam", "phishing", "scam", "toxicity", "privacy", "harassment"],
      required: true,
    },
    severity: {
      type: String,
      enum: ["low", "medium", "high", "critical"],
      default: "medium",
    },
    confidenceScore: {
      type: Number,
      min: 0,
      max: 1,
      default: 0.85,
    },
    source: {
      type: String,
      trim: true,
      maxlength: 60,
      default: "ai_security_guard",
    },
    provider: {
      type: String,
      trim: true,
      maxlength: 40,
      default: "internal",
    },
    model: {
      type: String,
      trim: true,
      maxlength: 80,
      default: "rule-engine",
    },
    matchedSignals: {
      type: [String],
      default: [],
    },
    details: {
      type: String,
      maxlength: 500,
      default: "",
    },
    status: {
      type: String,
      enum: ["flagged", "reviewed", "dismissed", "action_taken"],
      default: "flagged",
    },
    reviewedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    reviewedAt: {
      type: Date,
      default: null,
    },
    resolutionNote: {
      type: String,
      maxlength: 500,
      default: null,
    },
    actionTaken: {
      type: String,
      enum: [null, "none", "warning", "suspend", "ban"],
      default: null,
    },
    escalated: {
      type: Boolean,
      default: false,
    },
    escalatedAt: {
      type: Date,
      default: null,
    },
    escalatedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    escalationReason: {
      type: String,
      maxlength: 500,
      default: null,
    },
  },
  { timestamps: true },
);

aiModerationReportSchema.index({ status: 1, createdAt: -1 });
aiModerationReportSchema.index({ category: 1, status: 1, createdAt: -1 });
aiModerationReportSchema.index({ targetUserId: 1, createdAt: -1 });
aiModerationReportSchema.index({ flaggedBy: 1, createdAt: -1 });
aiModerationReportSchema.index({ escalated: 1, status: 1, createdAt: -1 });

export const AIModerationReport =
  mongoose.models.AIModerationReport ||
  mongoose.model("AIModerationReport", aiModerationReportSchema);

export default AIModerationReport;
