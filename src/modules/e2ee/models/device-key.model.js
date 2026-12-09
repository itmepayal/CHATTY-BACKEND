import mongoose from "mongoose";

const DeviceKeySchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    deviceId: {
      type: String,
      required: true,
      trim: true,
      maxlength: 128,
    },
    publicKey: {
      type: mongoose.Schema.Types.Mixed,
      required: true,
    },
    deviceName: {
      type: String,
      trim: true,
      default: "Web Browser",
      maxlength: 100,
    },
    keyVersion: {
      type: Number,
      default: 1,
      min: 1,
    },
    platform: {
      type: String,
      enum: ["web", "android", "ios", "desktop", "unknown"],
      default: "unknown",
    },
    keyAlgorithm: {
      type: String,
      trim: true,
      default: "ECDH-P256",
      maxlength: 64,
    },
    signedPreKey: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    oneTimePreKeys: {
      type: [mongoose.Schema.Types.Mixed],
      default: [],
    },
    supportedProtocols: {
      type: [String],
      default: ["legacy-v2"],
    },
    mlsSignatureKey: {
      type: String,
      default: null,
      maxlength: 4096,
    },
    mlsCredentialType: {
      type: String,
      enum: ["basic", "x509", null],
      default: null,
    },
    mlsCiphersuite: {
      type: Number,
      min: 1,
      default: null,
    },
    isRevoked: {
      type: Boolean,
      default: false,
    },
    trusted: {
      type: Boolean,
      default: true,
      index: true,
    },
    sessionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Session",
      default: null,
      index: true,
    },
    userAgent: {
      type: String,
      trim: true,
      default: "",
      maxlength: 512,
    },
    revokedAt: {
      type: Date,
      default: null,
    },
    lastActiveAt: {
      type: Date,
      default: Date.now,
    },
  },
  {
    timestamps: true,
  },
);

DeviceKeySchema.index({ userId: 1, deviceId: 1 }, { unique: true });
DeviceKeySchema.index({ userId: 1, isRevoked: 1 });
DeviceKeySchema.index({ userId: 1, isRevoked: 1, trusted: 1 });

const DeviceKey = mongoose.model("DeviceKey", DeviceKeySchema);

export default DeviceKey;
