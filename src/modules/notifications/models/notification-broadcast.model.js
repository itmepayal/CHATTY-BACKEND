import mongoose from "mongoose";

export const BROADCAST_TYPES = Object.freeze([
  "system_announcement",
  "system_maintenance",
  "system_alert",
  "security_alert",
  "feature_announcement",
  "platform_update",
]);

export const BROADCAST_PRIORITIES = Object.freeze([
  "low",
  "normal",
  "high",
  "critical",
]);

export const BROADCAST_SCOPES = Object.freeze([
  "all_active",
  "all_registered",
  "online_users",
  "offline_users",
  "admins_only",
  "specific_users",
  "specific_groups",
]);

export const BROADCAST_STATUSES = Object.freeze([
  "queued",
  "scheduled",
  "processing",
  "completed",
  "partial_failure",
  "failed",
  "cancelled",
]);

const notificationBroadcastSchema = new mongoose.Schema(
  {
    title: {
      type: String,
      required: true,
      trim: true,
      maxlength: 120,
    },
    body: {
      type: String,
      required: true,
      trim: true,
      maxlength: 600,
    },
    type: {
      type: String,
      enum: BROADCAST_TYPES,
      default: "system_announcement",
    },
    priority: {
      type: String,
      enum: BROADCAST_PRIORITIES,
      default: "high",
    },
    targetScope: {
      type: String,
      enum: BROADCAST_SCOPES,
      default: "all_active",
    },
    targetUserIds: {
      type: [{ type: mongoose.Schema.Types.ObjectId, ref: "User" }],
      default: [],
    },
    targetGroupIds: {
      type: [{ type: mongoose.Schema.Types.ObjectId, ref: "Group" }],
      default: [],
    },
    status: {
      type: String,
      enum: BROADCAST_STATUSES,
      default: "queued",
      index: true,
    },
    scheduledFor: {
      type: Date,
      default: null,
      index: true,
    },
    timezone: {
      type: String,
      trim: true,
      maxlength: 80,
      default: "UTC",
    },
    dispatchedAt: {
      type: Date,
      default: null,
    },
    completedAt: {
      type: Date,
      default: null,
    },
    cancelledAt: {
      type: Date,
      default: null,
    },
    cancelledBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    cancelReason: {
      type: String,
      trim: true,
      maxlength: 300,
      default: null,
    },
    idempotencyKey: {
      type: String,
      trim: true,
      maxlength: 128,
      default: undefined,
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    actorEmail: {
      type: String,
      trim: true,
      default: null,
    },
    metrics: {
      targetCount: { type: Number, default: 0 },
      sentCount: { type: Number, default: 0 },
      socketDeliveredCount: { type: Number, default: 0 },
      suppressedCount: { type: Number, default: 0 },
      failedCount: { type: Number, default: 0 },
      retriedCount: { type: Number, default: 0 },
    },
    lastError: {
      type: String,
      trim: true,
      maxlength: 400,
      default: null,
    },
  },
  { timestamps: true },
);

notificationBroadcastSchema.index({ createdAt: -1 });
notificationBroadcastSchema.index({ status: 1, scheduledFor: 1 });
notificationBroadcastSchema.index({ type: 1, status: 1, createdAt: -1 });
notificationBroadcastSchema.index(
  { idempotencyKey: 1 },
  { unique: true, sparse: true },
);

export const NotificationBroadcast =
  mongoose.models.NotificationBroadcast ||
  mongoose.model("NotificationBroadcast", notificationBroadcastSchema);

export default NotificationBroadcast;
