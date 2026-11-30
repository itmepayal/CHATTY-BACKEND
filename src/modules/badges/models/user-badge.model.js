import mongoose from "mongoose";

const AwardHistoryEntrySchema = new mongoose.Schema(
  {
    action: {
      type: String,
      enum: ["awarded", "revoked", "restored"],
      required: true,
    },
    source: {
      type: String,
      enum: ["automatic", "manual"],
      default: "automatic",
    },
    actorId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    reason: {
      type: String,
      default: "",
      maxlength: 500,
    },
    note: {
      type: String,
      default: "",
      maxlength: 1000,
    },
    at: {
      type: Date,
      default: Date.now,
    },
  },
  { _id: false },
);

const UserBadgeSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    badgeId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Badge",
      required: true,
      index: true,
    },
    badgeSlug: {
      type: String,
      required: true,
      index: true,
    },
    unlockedAt: {
      type: Date,
      default: Date.now,
      index: true,
    },
    awardSource: {
      type: String,
      enum: ["automatic", "manual"],
      default: "automatic",
      index: true,
    },
    awardedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    awardReason: {
      type: String,
      default: "",
      maxlength: 500,
    },
    adminNote: {
      type: String,
      default: "",
      maxlength: 1000,
    },
    isFeatured: {
      type: Boolean,
      default: false,
      index: true,
    },
    displayOrder: {
      type: Number,
      default: 0,
    },
    isRevoked: {
      type: Boolean,
      default: false,
      index: true,
    },
    revokedAt: {
      type: Date,
      default: null,
    },
    revokedReason: {
      type: String,
      default: null,
      maxlength: 500,
    },
    revokedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    restoredAt: {
      type: Date,
      default: null,
    },
    restoredBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    restoredReason: {
      type: String,
      default: null,
      maxlength: 500,
    },
    revocationCount: {
      type: Number,
      default: 0,
      min: 0,
    },
    history: {
      type: [AwardHistoryEntrySchema],
      default: [],
    },
    expiresAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
  },
);

UserBadgeSchema.index({ userId: 1, badgeSlug: 1 }, { unique: true });
UserBadgeSchema.index({ userId: 1, isFeatured: 1, isRevoked: 1 });
UserBadgeSchema.index({ badgeId: 1, isRevoked: 1, unlockedAt: -1 });
UserBadgeSchema.index({ badgeSlug: 1, isRevoked: 1 });
UserBadgeSchema.index({ userId: 1, isRevoked: 1, unlockedAt: -1 });
UserBadgeSchema.index({ awardSource: 1, isRevoked: 1, unlockedAt: -1 });

const UserBadge =
  mongoose.models.UserBadge || mongoose.model("UserBadge", UserBadgeSchema);
export { UserBadge };
export default UserBadge;
