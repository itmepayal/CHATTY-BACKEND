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
      enum: ["active", "suspended"],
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
  },
  { timestamps: true },
);

GroupSchema.index({ "members.userId": 1, lastMessageAt: -1 });
GroupSchema.index({ status: 1, createdAt: -1 });

const Group = mongoose.model("Group", GroupSchema);

export default Group;
