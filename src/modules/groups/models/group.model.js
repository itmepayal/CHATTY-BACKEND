import mongoose from "mongoose";

const MemberSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    role: { type: String, enum: ["admin", "member"], default: "member" },
    joinedAt: { type: Date, default: Date.now },
  },
  { _id: false },
);

const GroupSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
      minlength: 2,
      maxlength: 50,
    },
    description: {
      type: String,
      trim: true,
      maxlength: 500,
      default: "",
    },
    avatar: {
      public_id: { type: String },
      url: { type: String },
    },
    owner: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    members: { type: [MemberSchema], default: [] },
    groupType: {
      type: String,
      enum: ["private", "public"],
      default: "private",
      index: true,
    },
    visibility: {
      type: String,
      enum: ["private", "public", "hidden"],
      default: "private",
    },
    lastMessageAt: { type: Date },

    disappearAfter: { type: Number, default: 0 },

    whoCanPin: {
      type: String,
      enum: ["all", "admins"],
      default: "all",
    },

    mentionAllPermission: {
      type: String,
      enum: ["everyone", "admins_only", "disabled"],
      default: "everyone",
    },

    keyRotationPending: { type: Boolean, default: false },
    keyVersion: { type: Number, default: 0 },

    status: {
      type: String,
      enum: ["active", "suspended", "restricted", "archived", "deleted"],
      default: "active",
      index: true,
    },
    suspendedReason: { type: String, default: null, maxlength: 500 },
    suspendedAt: { type: Date, default: null },
    suspendedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    restrictions: {
      disableInvites: { type: Boolean, default: false },
      disableMemberAdd: { type: Boolean, default: false },
      restrictMetadataEdit: { type: Boolean, default: false },
      restrictRoleChanges: { type: Boolean, default: false },
      restrictMessaging: { type: Boolean, default: false },
      reason: { type: String, default: null, maxlength: 500 },
      appliedAt: { type: Date, default: null },
      appliedBy: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
        default: null,
      },
    },
    permissions: {
      whoCanAddMembers: {
        type: String,
        enum: ["all", "admins", "owner"],
        default: "admins",
      },
      whoCanEditInfo: {
        type: String,
        enum: ["all", "admins", "owner"],
        default: "admins",
      },
      whoCanSendMessages: {
        type: String,
        enum: ["all", "admins"],
        default: "all",
      },
      whoCanInvite: {
        type: String,
        enum: ["all", "admins", "owner"],
        default: "admins",
      },
    },
    moderationStatus: {
      type: String,
      enum: [
        "clear",
        "pending",
        "under_review",
        "action_required",
        "resolved",
        "dismissed",
      ],
      default: "clear",
      index: true,
    },
    securityStatus: {
      type: String,
      enum: ["normal", "elevated", "critical"],
      default: "normal",
    },
    suspendedMembers: [
      {
        _id: false,
        userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
        reason: { type: String, default: "", maxlength: 500 },
        suspendedAt: { type: Date, default: Date.now },
        suspendedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
      },
    ],
    archivedAt: { type: Date, default: null },
    archivedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    restoredAt: { type: Date, default: null },
    restoredBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    restorationReason: { type: String, default: null, maxlength: 500 },
    deletedAt: { type: Date, default: null },
    deletedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    deletionReason: { type: String, default: null, maxlength: 500 },
  },
  { timestamps: true },
);

GroupSchema.index({ "members.userId": 1, lastMessageAt: -1 });
GroupSchema.index({ status: 1, createdAt: -1 });
GroupSchema.index({ status: 1, groupType: 1, createdAt: -1 });
GroupSchema.index({ owner: 1, createdAt: -1 });
GroupSchema.index({ moderationStatus: 1, updatedAt: -1 });
GroupSchema.index({ lastMessageAt: -1 });

const Group = mongoose.model("Group", GroupSchema);

export default Group;
