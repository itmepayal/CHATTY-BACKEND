import mongoose from "mongoose";

export const BADGE_AUDIT_ACTIONS = Object.freeze([
  "manual_award",
  "manual_revoke",
  "restore_award",
  "create_badge",
  "update_badge",
  "activate_badge",
  "disable_badge",
  "archive_badge",
  "restore_badge",
  "delete_badge",
  "eligibility_updated",
  "automation_updated",
  "bulk_action",
]);

const BadgeAuditLogSchema = new mongoose.Schema(
  {
    badgeId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Badge",
      default: null,
      index: true,
    },
    badgeSlug: {
      type: String,
      default: null,
      index: true,
    },
    badgeName: {
      type: String,
      default: null,
    },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: false,
      default: null,
      index: true,
    },
    adminId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    adminRole: {
      type: String,
      default: null,
    },
    action: {
      type: String,
      enum: BADGE_AUDIT_ACTIONS,
      required: true,
      index: true,
    },
    reason: {
      type: String,
      default: "",
      maxlength: 500,
    },
    previousState: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    newState: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    requestId: {
      type: String,
      default: null,
    },
    ip: {
      type: String,
      default: null,
    },
    metadata: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
  },
  {
    timestamps: { createdAt: true, updatedAt: false },
  },
);

BadgeAuditLogSchema.index({ createdAt: -1 });
BadgeAuditLogSchema.index({ userId: 1, action: 1, createdAt: -1 });
BadgeAuditLogSchema.index({ adminId: 1, createdAt: -1 });
BadgeAuditLogSchema.index({ badgeId: 1, createdAt: -1 });
BadgeAuditLogSchema.index({ action: 1, createdAt: -1 });

// Immutable append-only audit protection
BadgeAuditLogSchema.pre(
  [
    "updateOne",
    "updateMany",
    "findOneAndUpdate",
    "deleteOne",
    "deleteMany",
    "findOneAndDelete",
  ],
  function () {
    throw new Error(
      "BadgeAuditLog is append-only and cannot be modified or deleted.",
    );
  },
);

const BadgeAuditLog =
  mongoose.models.BadgeAuditLog ||
  mongoose.model("BadgeAuditLog", BadgeAuditLogSchema);
export { BadgeAuditLog };
export default BadgeAuditLog;
