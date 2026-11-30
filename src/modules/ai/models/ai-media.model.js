import mongoose from "mongoose";

const aiMediaSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    type: {
      type: String,
      enum: ["image", "avatar", "sticker", "audio"],
      required: true,
    },
    prompt: {
      type: String,
      default: "",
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
    fingerprint: {
      type: String,
      default: null,
      index: true,
    },
    provider: {
      type: String,
      default: "aihorde",
    },
    model: {
      type: String,
      default: null,
    },
    metrics: {
      totalGenerationTimeMs: { type: Number, default: null },
      queueWaitTimeMs: { type: Number, default: null },
      inferenceTimeMs: { type: Number, default: null },
      downloadTimeMs: { type: Number, default: null },
      cloudinaryUploadTimeMs: { type: Number, default: null },
    },
    url: {
      type: String,
      required: true,
    },
    publicId: {
      type: String,
      default: "",
    },
    dimensions: {
      width: Number,
      height: Number,
    },
    format: {
      type: String,
      default: "png",
    },
    mimeType: {
      type: String,
      default: "image/png",
    },
  },
  { timestamps: true },
);

aiMediaSchema.index({ userId: 1, type: 1, createdAt: -1 });

export const AIMedia =
  mongoose.models.AIMedia || mongoose.model("AIMedia", aiMediaSchema);

export default AIMedia;
