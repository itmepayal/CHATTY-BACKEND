import mongoose from "mongoose";

export const OUTBOX_STATUSES = Object.freeze({
  PENDING: "pending",
  PROCESSING: "processing",
  SENT: "sent",
  FAILED: "failed",
  DEAD_LETTER: "dead_letter",
  CANCELLED: "cancelled",
});

const notificationOutboxSchema = new mongoose.Schema(
  {
    notificationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Notification",
      default: null,
      index: true,
    },
    recipientId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    senderId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    endpointId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "PushEndpoint",
      required: true,
      index: true,
    },
    deliveryLogId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "NotificationDeliveryLog",
      default: null,
    },
    provider: {
      type: String,
      enum: ["fcm", "expo", "web_push"],
      required: true,
      index: true,
    },
    platform: {
      type: String,
      enum: ["android", "ios", "web", "mobile_browser"],
      default: "web",
    },
    category: {
      type: String,
      trim: true,
      default: "system",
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
    title: {
      type: String,
      trim: true,
      maxlength: 160,
      default: "Chatty",
    },
    body: {
      type: String,
      trim: true,
      maxlength: 1000,
      default: "",
    },
    data: {
      type: mongoose.Schema.Types.Mixed,
      default: () => ({}),
    },
    collapseKey: {
      type: String,
      trim: true,
      maxlength: 128,
      default: null,
    },
    androidChannelId: {
      type: String,
      trim: true,
      maxlength: 80,
      default: "chatty_messages_normal",
    },
    ttlSeconds: {
      type: Number,
      default: 86400,
      min: 0,
      max: 2419200,
    },
    status: {
      type: String,
      enum: Object.values(OUTBOX_STATUSES),
      default: OUTBOX_STATUSES.PENDING,
      index: true,
    },
    attemptCount: {
      type: Number,
      default: 0,
      min: 0,
    },
    maxAttempts: {
      type: Number,
      default: 4,
      min: 1,
      max: 10,
    },
    nextAttemptAt: {
      type: Date,
      default: Date.now,
      index: true,
    },
    lockedAt: {
      type: Date,
      default: null,
    },
    lockedBy: {
      type: String,
      default: null,
    },
    lastError: {
      type: String,
      trim: true,
      maxlength: 300,
      default: null,
    },
    providerMessageId: {
      type: String,
      trim: true,
      maxlength: 256,
      default: null,
    },
    idempotencyKey: {
      type: String,
      trim: true,
      default: null,
    },
    sentAt: {
      type: Date,
      default: null,
    },
    expiresAt: {
      type: Date,
      default: () => new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    },
  },
  { timestamps: true },
);

notificationOutboxSchema.index({ status: 1, nextAttemptAt: 1 });
notificationOutboxSchema.index({ idempotencyKey: 1 }, { unique: true, sparse: true });
notificationOutboxSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const NotificationOutbox =
  mongoose.models.NotificationOutbox ||
  mongoose.model("NotificationOutbox", notificationOutboxSchema);

export default NotificationOutbox;
