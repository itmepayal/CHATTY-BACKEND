import mongoose from "mongoose";
import { ADMIN_ROLES } from "../rbac/roles.registry.js";

const AdminInvitationSchema = new mongoose.Schema(
  {
    email: {
      type: String,
      required: true,
      lowercase: true,
      trim: true,
      index: true,
    },
    tokenHash: {
      type: String,
      required: true,
      unique: true,
    },
    roles: {
      type: [String],
      enum: ADMIN_ROLES,
      required: true,
    },
    permissions: {
      type: [String],
      default: [],
    },
    invitedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    status: {
      type: String,
      enum: [
        "pending",
        "pending_delivery",
        "accepted",
        "revoked",
        "expired",
        "delivery_failed",
      ],
      default: "pending",
      index: true,
    },
    deliveryStatus: {
      type: String,
      enum: ["sent", "pending_delivery", "failed", "pending"],
      default: "pending_delivery",
    },
    deliveryErrorCode: {
      type: String,
      default: null,
    },
    deliveryError: {
      type: String,
      default: null,
    },
    deliveryAttempts: {
      type: Number,
      default: 0,
    },
    expiresAt: {
      type: Date,
      required: true,
      index: true,
    },
    acceptedAt: {
      type: Date,
      default: null,
    },
    acceptedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    revokedAt: {
      type: Date,
      default: null,
    },
    revokedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
  },
  { timestamps: true },
);

// Prevent duplicate concurrent pending invitations for the same email
AdminInvitationSchema.index(
  { email: 1, status: 1 },
  { unique: true, partialFilterExpression: { status: "pending" } },
);

const AdminInvitation =
  mongoose.models.AdminInvitation ||
  mongoose.model("AdminInvitation", AdminInvitationSchema);

export default AdminInvitation;
