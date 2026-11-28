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
      enum: ["pending", "in_progress", "completed", "cancelled"],
      default: "pending",
      index: true,
    },
    chatId: {
      type: String,
      default: null,
    },
    sourceText: {
      type: String,
      default: "",
    },
  },
  { timestamps: true },
);

aiTaskSchema.index({ userId: 1, status: 1, dueDate: 1 });

export const AITask =
  mongoose.models.AITask || mongoose.model("AITask", aiTaskSchema);

export default AITask;
