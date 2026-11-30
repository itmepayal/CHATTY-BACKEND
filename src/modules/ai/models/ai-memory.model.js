import mongoose from "mongoose";

const aiMemorySchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
  key: { type: String, required: true, trim: true, maxlength: 100 },
  value: { type: String, required: true, trim: true, maxlength: 500 },
  source: { type: String, enum: ["user", "ai"], default: "user" },
}, { timestamps: true });
aiMemorySchema.index({ userId: 1, key: 1 }, { unique: true });
export const AiMemory = mongoose.models.AiMemory || mongoose.model("AiMemory", aiMemorySchema);

const aiPurgeAuditSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  action: { type: String, enum: ["purge"], required: true },
  counts: { type: mongoose.Schema.Types.Mixed, default: {} },
}, { timestamps: { createdAt: true, updatedAt: false } });
export const AiPurgeAudit = mongoose.models.AiPurgeAudit || mongoose.model("AiPurgeAudit", aiPurgeAuditSchema);
