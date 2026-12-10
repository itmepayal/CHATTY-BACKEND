import mongoose from "mongoose";

const CoinRewardClaimSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
  category: { type: String, required: true, enum: ["starter", "daily_login", "daily_checkin", "referral", "campaign", "achievement", "admin"] },
  claimKey: { type: String, required: true, unique: true, maxlength: 180 },
  amount: { type: Number, required: true, min: 0 },
  status: { type: String, enum: ["pending", "processing", "completed", "failed"], default: "pending", index: true },
  lockExpiresAt: { type: Date, default: null },
  transactionId: { type: mongoose.Schema.Types.ObjectId, ref: "Transaction", default: null },
  reason: { type: String, trim: true, maxlength: 500, default: "" },
  metadata: { type: mongoose.Schema.Types.Mixed, default: {} },
}, { timestamps: true });

CoinRewardClaimSchema.index({ userId: 1, category: 1, createdAt: -1 });
const CoinRewardClaim = mongoose.models.CoinRewardClaim || mongoose.model("CoinRewardClaim", CoinRewardClaimSchema);
export default CoinRewardClaim;
