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
      maxLength: 1000,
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
  },
  { timestamps: true },
);

aiMediaSchema.index({ userId: 1, type: 1, createdAt: -1 });

export const AIMedia =
  mongoose.models.AIMedia || mongoose.model("AIMedia", aiMediaSchema);

export default AIMedia;
