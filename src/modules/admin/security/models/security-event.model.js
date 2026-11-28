import mongoose from "mongoose";

const SecurityEventSchema = new mongoose.Schema(
  {
    type: {
      type: String,
      enum: [
        "admin_login_success",
        "admin_login_failed",
        "admin_2fa_failed",
        "user_login_failed",
        "unauthorized_admin_attempt",
        "privilege_escalation_attempt",
        "rate_limit_triggered",
        "session_anomaly",
      ],
      required: true,
      index: true,
    },
    severity: {
      type: String,
      enum: ["low", "medium", "high", "critical"],
      default: "medium",
      index: true,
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
    path: {
      type: String,
      default: null,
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
SecurityEventSchema.index({ type: 1, createdAt: -1 });
SecurityEventSchema.index({ severity: 1, createdAt: -1 });

const SecurityEvent = mongoose.model("SecurityEvent", SecurityEventSchema);

export default SecurityEvent;
