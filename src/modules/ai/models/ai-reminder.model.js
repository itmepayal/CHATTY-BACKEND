import mongoose from "mongoose";

const aiReminderSchema = new mongoose.Schema(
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
    triggerAt: {
      type: Date,
      required: true,
      index: true,
    },
    status: {
      type: String,
      enum: ["scheduled", "fired", "cancelled"],
      default: "scheduled",
    },
    chatId: {
      type: String,
      default: null,
    },
  },
  { timestamps: true },
);

aiReminderSchema.index({ userId: 1, status: 1 });

export const AIReminder =
  mongoose.models.AIReminder || mongoose.model("AIReminder", aiReminderSchema);

export default AIReminder;
