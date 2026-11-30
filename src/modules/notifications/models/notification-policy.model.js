import mongoose from "mongoose";

const notificationPolicySchema = new mongoose.Schema(
  {
    key: {
      type: String,
      required: true,
      unique: true,
      default: "global",
    },
    maxBatchRecipients: {
      type: Number,
      min: 50,
      max: 10000,
      default: 2000,
    },
    maxRetryAttempts: {
      type: Number,
      min: 1,
      max: 10,
      default: 3,
    },
    allowScheduledBroadcasts: {
      type: Boolean,
      default: true,
    },
    criticalBypassQuietHours: {
      type: Boolean,
      default: true,
    },
    requireConfirmAboveRecipients: {
      type: Number,
      min: 1,
      max: 5000,
      default: 10,
    },
    updatedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
  },
  { timestamps: true },
);

export const NotificationPolicy =
  mongoose.models.NotificationPolicy ||
  mongoose.model("NotificationPolicy", notificationPolicySchema);

export default NotificationPolicy;
