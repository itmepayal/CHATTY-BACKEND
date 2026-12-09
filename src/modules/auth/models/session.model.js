import mongoose from "mongoose";

const SessionSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    device: {
      browser: { type: String, default: "Unknown browser" },
      os: { type: String, default: "Unknown OS" },
      osVersion: { type: String, default: "" },
      label: { type: String, default: "Unknown device" },
      deviceName: { type: String, default: "" },
      manufacturer: { type: String, default: "" },
      model: { type: String, default: "" },
      platform: { type: String, default: "" },
      appVersion: { type: String, default: "" },
      type: { type: String, default: "desktop" },
      metadataAvailable: { type: Boolean, default: undefined },
    },
    ip: { type: String, default: "Unknown" },
    location: { type: String, default: "Location unavailable" },
    locationMetadata: {
      latitude: { type: Number, min: -90, max: 90 },
      longitude: { type: Number, min: -180, max: 180 },
      accuracy: { type: Number, min: 0 },
      source: { type: String, enum: ["gps", "browser"] },
      capturedAt: { type: Date },
      permissionStatus: { type: String, enum: ["granted"] },
      resolvedLocation: { type: String, maxlength: 160 },
    },
    lastActivity: { type: Date, default: Date.now },
    deviceId: { type: String, trim: true, maxlength: 128, default: null, index: true },
    deviceTrustStatus: {
      type: String,
      enum: ["pending_verification", "verified", "revoked", "expired"],
      default: null,
      index: true,
    },
    revoked: { type: Boolean, default: false, index: true },
    revokedAt: { type: Date, default: null, index: true },
    adminAuthorizationVersion: { type: Number, default: null },
    mfaVerifiedAt: { type: Date, default: null },
    expiresAt: {
      type: Date,
      default: () => new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      index: { expireAfterSeconds: 0 },
    },
  },
  { timestamps: true },
);

SessionSchema.index({ userId: 1, revoked: 1, expiresAt: 1 });

const Session = mongoose.model("Session", SessionSchema);

export default Session;
