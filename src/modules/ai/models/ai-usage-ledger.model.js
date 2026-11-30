import mongoose from "mongoose";

const aiUsageLedgerSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  feature: { type: String, enum: ["text", "image", "voice", "analysis", "search", "memory"], required: true },
  endpoint: { type: String, required: true, maxlength: 180 },
  model: { type: String, default: "unknown", maxlength: 100 },
  inputTokens: { type: Number, min: 0, default: 0 },
  outputTokens: { type: Number, min: 0, default: 0 },
  totalTokens: { type: Number, min: 0, default: 0 },
  estimated: { type: Boolean, default: true },
  costEstimate: { type: Number, min: 0, default: null },
  status: { type: String, enum: ["success", "error", "rejected"], default: "success" },
}, { timestamps: { createdAt: true, updatedAt: false } });
aiUsageLedgerSchema.index({ userId: 1, createdAt: -1 });

const aiUsageCounterSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  month: { type: String, required: true },
  used: { type: Number, default: 0 },
  limit: { type: Number, required: true },
}, { timestamps: true });
aiUsageCounterSchema.index({ userId: 1, month: 1 }, { unique: true });

export const AiUsageLedger = mongoose.models.AiUsageLedger || mongoose.model("AiUsageLedger", aiUsageLedgerSchema);
export const AiUsageCounter = mongoose.models.AiUsageCounter || mongoose.model("AiUsageCounter", aiUsageCounterSchema);
