import mongoose from "mongoose";

const storyMetricEventSchema = new mongoose.Schema(
  {
    eventType: {
      type: String,
      enum: ["story_created", "story_view"],
      required: true,
      index: true,
    },
    storyId: {
      type: mongoose.Schema.Types.ObjectId,
      required: true,
      index: true,
    },
    ownerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    mediaType: {
      type: String,
      enum: ["image", "video", "text"],
      default: "text",
    },
    // Non-reversible cryptographic digest of viewer userId for unique viewer counts without exposing PII
    viewerHash: {
      type: String,
      default: null,
      index: true,
    },
    dedupKey: {
      type: String,
      default: undefined,
    },
  },
  { timestamps: true },
);

storyMetricEventSchema.index({ eventType: 1, createdAt: -1 });
storyMetricEventSchema.index(
  { dedupKey: 1 },
  { unique: true, sparse: true },
);
storyMetricEventSchema.index(
  { createdAt: 1 },
  { expireAfterSeconds: 90 * 24 * 60 * 60 },
);

export const StoryMetricEvent =
  mongoose.models.StoryMetricEvent ||
  mongoose.model("StoryMetricEvent", storyMetricEventSchema);

export default StoryMetricEvent;
