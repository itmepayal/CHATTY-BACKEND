import mongoose from "mongoose";

const ReportSchema = new mongoose.Schema(
  {
    reporterId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    targetType: {
      type: String,
      enum: ["user", "message", "group"],
      default: "user",
      index: true,
    },
    groupId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Group",
      default: null,
      index: true,
    },
    reportedUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: function () {
        return this.targetType !== "group";
      },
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
    reopenedCount: {
      type: Number,
      default: 0,
    },
  },
  { timestamps: true },
);

ReportSchema.index({ reporterId: 1, reportedUserId: 1, createdAt: -1 });
ReportSchema.index({ reportedUserId: 1, status: 1 });
ReportSchema.index({ status: 1, createdAt: -1 });
ReportSchema.index({ assignedTo: 1, status: 1, createdAt: -1 });
ReportSchema.index({ escalated: 1, status: 1, createdAt: -1 });

const Report = mongoose.models.Report || mongoose.model("Report", ReportSchema);
export default Report;
