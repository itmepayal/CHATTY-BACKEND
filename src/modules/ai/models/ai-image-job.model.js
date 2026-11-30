import mongoose from "mongoose";

const aiImageJobSchema = new mongoose.Schema(
  {
    jobId: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    fingerprint: {
      type: String,
      required: true,
      index: true,
    },
    prompt: {
      type: String,
      required: true,
      maxLength: 2000,
    },
    style: {
      type: String,
      default: "digital-art",
    },
    aspectRatio: {
      type: String,
      default: "1:1",
    },
    quality: {
      type: String,
      enum: ["fast", "balanced", "high"],
      default: "balanced",
    },
    status: {
      type: String,
      enum: ["PENDING", "QUEUED", "PROCESSING", "UPLOADING", "COMPLETED", "FAILED", "CANCELLED"],
      default: "PENDING",
      index: true,
    },
    queuePosition: { type: Number, default: null },
    waitTimeSec: { type: Number, default: null },
    providerName: { type: String, default: "aihorde" },
    modelName: { type: String, default: null },
    mediaId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "AIMedia",
      default: null,
    },
    imageUrl: { type: String, default: null },
    failureReason: { type: String, default: null },
    metrics: {
      totalGenerationTimeMs: { type: Number, default: null },
      modelLookupTimeMs: { type: Number, default: null },
      queueWaitTimeMs: { type: Number, default: null },
      inferenceTimeMs: { type: Number, default: null },
      downloadTimeMs: { type: Number, default: null },
      cloudinaryUploadTimeMs: { type: Number, default: null },
      databaseSaveTimeMs: { type: Number, default: null },
    },
    expiresAt: {
      type: Date,
      default: () => new Date(Date.now() + 24 * 60 * 60 * 1000),
      index: { expireAfterSeconds: 0 },
    },
  },
  { timestamps: true },
);

aiImageJobSchema.index({ userId: 1, status: 1, createdAt: -1 });

export const AIImageJob =
  mongoose.models.AIImageJob || mongoose.model("AIImageJob", aiImageJobSchema);

export default AIImageJob;
