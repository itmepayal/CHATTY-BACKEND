import mongoose from "mongoose";

const aiTaskSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    title: {
      type: String,
      required: true,
      trim: true,
      maxLength: 250,
    },
    description: {
      type: String,
      trim: true,
      maxLength: 2000,
      default: "",
    },
    assignee: { type: String, trim: true, default: null, maxLength: 120 },
    dueAt: { type: Date, default: null, index: true },
    dueTextOriginal: { type: String, trim: true, default: null, maxLength: 250 },
    priority: {
      type: String,
      enum: ["low", "medium", "high", "critical"],
      default: "medium",
    },
    dueDate: {
      type: Date,
    },
    status: {
      type: String,
      enum: ["open", "done", "pending", "in_progress", "completed", "cancelled"],
      default: "open",
      index: true,
    },
    chatId: {
      type: String,
      default: null,
    },
    sourceChatId: { type: String, default: null },
    dedupeKey: { type: String, default: null },
    reminderSentAt: { type: Date, default: null },
    reminderOneHourSentAt: { type: Date, default: null },
    reminderDueSentAt: { type: Date, default: null },
    reminderOneHourClaimedAt: { type: Date, default: null },
    reminderDueClaimedAt: { type: Date, default: null },
    sourceText: {
      type: String,
      default: "",
    },
  },
  { timestamps: true },
);

aiTaskSchema.index({ userId: 1, status: 1, dueAt: 1 });
aiTaskSchema.index({ userId: 1, dedupeKey: 1 }, { unique: true, partialFilterExpression: { dedupeKey: { $type: "string" } } });

export const AITask =
  mongoose.models.AITask || mongoose.model("AITask", aiTaskSchema);

export default AITask;
