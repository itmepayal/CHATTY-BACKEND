import mongoose from "mongoose";

const CoinReferralSchema = new mongoose.Schema({
  inviterId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
  inviteeId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, unique: true },
  code: { type: String, required: true, lowercase: true, trim: true, index: true },
  status: { type: String, enum: ["pending", "eligible", "rewarded", "rejected"], default: "pending", index: true },
  messageCount: { type: Number, default: 0, min: 0 },
  eligibleAt: { type: Date, default: null },
  rewardedAt: { type: Date, default: null },
  reason: { type: String, trim: true, maxlength: 300, default: "" },
}, { timestamps: true });

CoinReferralSchema.index({ inviterId: 1, createdAt: -1 });
const CoinReferral = mongoose.models.CoinReferral || mongoose.model("CoinReferral", CoinReferralSchema);
export default CoinReferral;
