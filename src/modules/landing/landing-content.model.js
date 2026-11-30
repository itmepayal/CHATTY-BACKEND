import mongoose from "mongoose";

const landingContentSchema = new mongoose.Schema({
  key: { type: String, unique: true, default: "main" },
  draft: { type: mongoose.Schema.Types.Mixed, required: true },
  published: { type: mongoose.Schema.Types.Mixed, default: null },
  publishedAt: { type: Date, default: null },
  updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
}, { timestamps: true, minimize: false });

export default mongoose.models.LandingContent || mongoose.model("LandingContent", landingContentSchema);
