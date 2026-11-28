import mongoose from "mongoose";

const ReportSchema = new mongoose.Schema(
  {
    reporterId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    reportedUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    messageId: { type: mongoose.Schema.Types.ObjectId, ref: "Message" },
    reason: {
      type: String,
      enum: [
        "spam",
        "harassment",
        "fake_account",
        "inappropriate",
        "inappropriate_profile",
        "inappropriate_content",
        "impersonation",
        "hate_speech",
        "other",
      ],
      required: true,
    },
    details: { type: String, maxlength: 500 },
    status: {
      type: String,
      enum: ["pending", "under_review", "reviewed", "dismissed", "action_taken"],
      default: "pending",
    },
    assignedTo: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    resolvedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    resolvedAt: {
      type: Date,
      default: null,
    },
    resolutionNote: {
      type: String,
      maxlength: 1000,
      default: null,
    },
    actionTaken: {
      type: String,
      enum: [
        null,
        "none",
        "warning",
        "suspend",
        "ban",
        "group_suspend",
        "content_removed",
      ],
      default: null,
    },
  },
  { timestamps: true },
);

ReportSchema.index({ reporterId: 1, reportedUserId: 1, createdAt: -1 });
ReportSchema.index({ reportedUserId: 1, status: 1 });
ReportSchema.index({ status: 1, createdAt: -1 });

const Report = mongoose.model("Report", ReportSchema);
export default Report;
