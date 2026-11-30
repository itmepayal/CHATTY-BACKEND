import mongoose from "mongoose";

const AdminAuditLogSchema = new mongoose.Schema(
  {
    actorId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: false,
      default: null,
      index: true,
    },
    requestId: {
      type: String,
      trim: true,
      default: null,
    },
    idempotencyKey: {
      type: String,
      trim: true,
      default: undefined,
    },
    previousState: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    newState: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    failureCode: {
      type: String,
      trim: true,
      default: null,
    },
    actorEmail: {
      type: String,
      trim: true,
      default: null,
    },
    actorRole: {
      type: String,
      trim: true,
      default: null,
    },
    action: {
      type: String,
      required: true,
      trim: true,
      index: true,
    },
    targetType: {
      type: String,
      required: true,
      trim: true,
      index: true,
    },
    targetId: {
      type: String,
      trim: true,
      default: null,
      index: true,
    },
    reason: {
      type: String,
      maxlength: 500,
      default: null,
    },
    description: {
      type: String,
      maxlength: 500,
      default: null,
    },
    metadata: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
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
    status: {
      type: String,
      enum: ["success", "failure", "denied"],
      default: "success",
      index: true,
    },
  },
  {
    timestamps: { createdAt: true, updatedAt: false },
    strict: true,
  },
);

AdminAuditLogSchema.index({ createdAt: -1, _id: -1 });
AdminAuditLogSchema.index({ actorId: 1, createdAt: -1, _id: -1 });
AdminAuditLogSchema.index({ actorEmail: 1, createdAt: -1 });
AdminAuditLogSchema.index({ action: 1, createdAt: -1, _id: -1 });
AdminAuditLogSchema.index({ targetType: 1, targetId: 1, createdAt: -1, _id: -1 });
AdminAuditLogSchema.index({ status: 1, createdAt: -1, _id: -1 });
AdminAuditLogSchema.index(
  { idempotencyKey: 1 },
  {
    unique: true,
    partialFilterExpression: { idempotencyKey: { $type: "string" } },
  },
);

AdminAuditLogSchema.pre(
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
      "AdminAuditLog is append-only and cannot be modified or deleted.",
    );
  },
);

const AdminAuditLog = mongoose.model("AdminAuditLog", AdminAuditLogSchema);

export default AdminAuditLog;
