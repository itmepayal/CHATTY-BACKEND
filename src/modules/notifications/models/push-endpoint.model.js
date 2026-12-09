import mongoose from "mongoose";

export const PUSH_PROVIDERS = Object.freeze({
  FCM: "fcm",
  EXPO: "expo",
  WEB_PUSH: "web_push",
});

export const PUSH_PLATFORMS = Object.freeze({
  ANDROID: "android",
  IOS: "ios",
  WEB: "web",
  MOBILE_BROWSER: "mobile_browser",
});

const pushEndpointSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    deviceId: {
      type: String,
      trim: true,
      maxlength: 128,
      default: null,
      index: true,
    },
    provider: {
      type: String,
      enum: Object.values(PUSH_PROVIDERS),
      required: true,
      index: true,
    },
    platform: {
      type: String,
      enum: Object.values(PUSH_PLATFORMS),
      default: PUSH_PLATFORMS.WEB,
      index: true,
    },
    endpointHash: {
      type: String,
      required: true,
      trim: true,
    },
    token: {
      type: String,
      trim: true,
      default: null,
    },
    subscription: {
      endpoint: { type: String, trim: true, default: null },
      keys: {
        p256dh: { type: String, trim: true, default: null },
        auth: { type: String, trim: true, default: null },
      },
    },
    deviceName: {
      type: String,
      trim: true,
      maxlength: 120,
      default: "",
    },
    userAgent: {
      type: String,
      trim: true,
      maxlength: 512,
      default: "",
    },
    appVersion: {
      type: String,
      trim: true,
      maxlength: 40,
      default: "",
    },
    isActive: {
      type: Boolean,
      default: true,
      index: true,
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
      trim: true,
      maxlength: 120,
      default: null,
    },
    failureCount: {
      type: Number,
      default: 0,
      min: 0,
    },
    lastFailureReason: {
      type: String,
      trim: true,
      maxlength: 300,
      default: null,
    },
    lastSeenAt: {
      type: Date,
      default: Date.now,
    },
    lastSuccessAt: {
      type: Date,
      default: null,
    },
  },
  { timestamps: true },
);

pushEndpointSchema.index({ userId: 1, endpointHash: 1 }, { unique: true });
pushEndpointSchema.index({ userId: 1, deviceId: 1 });
pushEndpointSchema.index({ userId: 1, isActive: 1, isRevoked: 1 });

export const PushEndpoint =
  mongoose.models.PushEndpoint ||
  mongoose.model("PushEndpoint", pushEndpointSchema);

export default PushEndpoint;
