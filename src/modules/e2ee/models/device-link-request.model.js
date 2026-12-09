import mongoose from "mongoose";

const DeviceLinkRequestSchema = new mongoose.Schema(
  {
    requestId: {
      type: String,
      required: true,
      unique: true,
      index: true,
      trim: true,
      maxlength: 128,
    },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    deviceId: {
      type: String,
      required: true,
      trim: true,
      maxlength: 128,
    },
    sessionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Session",
      default: null,
    },
    deviceName: {
      type: String,
      trim: true,
      default: "New Device",
      maxlength: 100,
    },
    platform: {
      type: String,
      enum: ["web", "android", "ios", "desktop", "unknown"],
      default: "unknown",
    },
    userAgent: {
      type: String,
      trim: true,
      default: "",
      maxlength: 512,
    },
    ip: {
      type: String,
      trim: true,
      default: "Unknown",
      maxlength: 128,
    },
    location: {
      type: String,
      trim: true,
      default: "Location unavailable",
      maxlength: 128,
    },
    newDevicePublicKey: {
      type: mongoose.Schema.Types.Mixed,
      required: true,
    },
    status: {
      type: String,
      enum: ["pending", "approved", "denied", "expired"],
      default: "pending",
      index: true,
    },
    encryptedPayload: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    approverDeviceId: {
      type: String,
      default: null,
      trim: true,
      maxlength: 128,
    },
    challengeNonce: {
      type: String,
      default: null,
      trim: true,
      maxlength: 256,
    },
    completedAt: {
      type: Date,
      default: null,
    },
    consumedAt: {
      type: Date,
      default: null,
    },
    expiresAt: {
      type: Date,
      required: true,
      index: { expires: 3600 },
    },
  },
  {
    timestamps: true,
    collection: "device_link_requests",
  },
);

DeviceLinkRequestSchema.index({ userId: 1, deviceId: 1, status: 1 });
DeviceLinkRequestSchema.index({ userId: 1, status: 1, expiresAt: 1 });

const DeviceLinkRequest =
  mongoose.models.DeviceLinkRequest ||
  mongoose.model("DeviceLinkRequest", DeviceLinkRequestSchema);

export default DeviceLinkRequest;
