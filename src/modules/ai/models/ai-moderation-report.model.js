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
    },
    category: {
      type: String,
      enum: ["spam", "phishing", "scam", "toxicity", "privacy", "harassment"],
      required: true,
    },
    confidenceScore: {
      type: Number,
      min: 0,
      max: 1,
      default: 0.85,
    },
    details: {
      type: String,
      default: "",
    },
    status: {
      type: String,
      enum: ["flagged", "reviewed", "dismissed", "action_taken"],
      default: "flagged",
    },
  },
  { timestamps: true },
);

export const AIModerationReport =
  mongoose.models.AIModerationReport ||
  mongoose.model("AIModerationReport", aiModerationReportSchema);

export default AIModerationReport;
