import mongoose from "mongoose";

const retryHistoryEntrySchema = new mongoose.Schema(
  {
    attempt: { type: Number, required: true },
    status: { type: String, required: true },
    reason: { type: String, default: null },
    timestamp: { type: Date, default: Date.now },
  },
  { _id: false },
);

const notificationDeliveryLogSchema = new mongoose.Schema(
  {
    broadcastId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "NotificationBroadcast",
      default: null,
      index: true,
    },
    notificationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Notification",
      default: null,
    },
    recipientId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    type: {
      type: String,
      required: true,
      trim: true,
    },
    priority: {
      type: String,
      enum: ["low", "normal", "high", "critical", "urgent"],
      default: "normal",
    },
    channel: {
      type: String,
      enum: ["in_app_socket", "web_push", "fcm", "expo"],
      default: "in_app_socket",
    },
    endpointId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "PushEndpoint",
      default: null,
    },
    platform: {
      type: String,
      enum: ["android", "ios", "web", "mobile_browser", null],
      default: null,
    },
    providerMessageId: {
      type: String,
      trim: true,
      maxlength: 256,
      default: null,
    },
    openedAt: {
      type: Date,
      default: null,
    },
    status: {
      type: String,
      enum: [
        "queued",
        "processing",
        "sent",
        "delivered",
        "read",
        "suppressed",
        "failed",
        "retrying",
        "cancelled",
      ],
      default: "queued",
      index: true,
    },
    attemptCount: {
      type: Number,
      default: 1,
      min: 0,
    },
    maxAttempts: {
      type: Number,
      default: 3,
      min: 1,
    },
    lastAttemptAt: {
      type: Date,
      default: Date.now,
    },
    nextRetryAt: {
      type: Date,
      default: null,
      index: true,
    },
    failureReason: {
      type: String,
      trim: true,
      maxlength: 300,
      default: null,
    },
    permanentFailure: {
      type: Boolean,
      default: false,
    },
    suppressionReason: {
      type: String,
      trim: true,
      maxlength: 80,
      default: null,
    },
    retryHistory: {
      type: [retryHistoryEntrySchema],
      default: [],
    },
  },
  { timestamps: true },
);

notificationDeliveryLogSchema.index({ broadcastId: 1, status: 1, createdAt: -1 });
notificationDeliveryLogSchema.index({ status: 1, nextRetryAt: 1 });
notificationDeliveryLogSchema.index({ recipientId: 1, createdAt: -1 });
notificationDeliveryLogSchema.index(
  { createdAt: 1 },
  { expireAfterSeconds: 90 * 24 * 60 * 60 },
);

export const NotificationDeliveryLog =
  mongoose.models.NotificationDeliveryLog ||
  mongoose.model("NotificationDeliveryLog", notificationDeliveryLogSchema);

export default NotificationDeliveryLog;
