import mongoose from "mongoose";
import {
  SECURITY_CATEGORIES,
  SECURITY_EVENT_TYPES,
  SECURITY_SEVERITIES,
} from "../security-event.registry.js";

const ttlDaysRaw = Number(process.env.SECURITY_EVENT_TTL_DAYS ?? 90);
const ttlSeconds =
  Number.isFinite(ttlDaysRaw) && ttlDaysRaw > 0
    ? Math.floor(ttlDaysRaw * 24 * 60 * 60)
    : null;

const SecurityEventSchema = new mongoose.Schema(
  {
    type: {
      type: String,
      enum: SECURITY_EVENT_TYPES,
      required: true,
      index: true,
    },
    label: {
      type: String,
      trim: true,
      default: null,
    },
    category: {
      type: String,
      enum: SECURITY_CATEGORIES,
      default: "auth",
      index: true,
    },
    severity: {
      type: String,
      enum: SECURITY_SEVERITIES,
      default: "medium",
      index: true,
    },
    actorType: {
      type: String,
      enum: ["admin", "user", "anonymous", "system"],
      default: "anonymous",
    },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
      index: true,
    },
    email: {
      type: String,
      trim: true,
      default: null,
    },
    ip: {
      type: String,
      default: null,
    },
    userAgent: {
      type: String,
      default: null,
    },
    userAgentSummary: {
      type: String,
      default: null,
    },
    path: {
      type: String,
      default: null,
    },
    method: {
      type: String,
      default: null,
    },
    targetId: {
      type: String,
      default: null,
    },
    targetType: {
      type: String,
      default: null,
    },
    dedupeKey: {
      type: String,
      default: null,
    },
    count: {
      type: Number,
      default: 1,
      min: 1,
    },
    firstSeen: {
      type: Date,
      default: Date.now,
    },
    lastSeen: {
      type: Date,
      default: Date.now,
    },
    details: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
  },
  {
    timestamps: { createdAt: true, updatedAt: false },
  },
);

SecurityEventSchema.index({ createdAt: -1 });
SecurityEventSchema.index({ lastSeen: -1 });
SecurityEventSchema.index({ type: 1, createdAt: -1 });
SecurityEventSchema.index({ severity: 1, createdAt: -1 });
SecurityEventSchema.index({ category: 1, createdAt: -1 });
SecurityEventSchema.index({ userId: 1, createdAt: -1 });
SecurityEventSchema.index({ ip: 1, createdAt: -1 });
SecurityEventSchema.index({ dedupeKey: 1, lastSeen: -1 });

if (ttlSeconds) {
  SecurityEventSchema.index({ createdAt: 1 }, { expireAfterSeconds: ttlSeconds });
}

const SecurityEvent = mongoose.model("SecurityEvent", SecurityEventSchema);

export default SecurityEvent;
