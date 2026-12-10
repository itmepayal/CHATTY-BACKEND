import mongoose from "mongoose";

const CoinCampaignSchema = new mongoose.Schema({
  slug: { type: String, required: true, unique: true, lowercase: true, trim: true, maxlength: 80 },
  title: { type: String, required: true, trim: true, maxlength: 100 },
  description: { type: String, required: true, trim: true, maxlength: 500 },
  rewardAmount: { type: Number, required: true, min: 1, max: 100000 },
  startsAt: { type: Date, required: true },
  endsAt: { type: Date, required: true },
  maxClaims: { type: Number, default: 0, min: 0 },
  claimedCount: { type: Number, default: 0, min: 0 },
  minAccountAgeDays: { type: Number, default: 0, min: 0, max: 3650 },
  enabled: { type: Boolean, default: true },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
}, { timestamps: true });

CoinCampaignSchema.index({ enabled: 1, startsAt: 1, endsAt: 1 });
const CoinCampaign = mongoose.models.CoinCampaign || mongoose.model("CoinCampaign", CoinCampaignSchema);
export default CoinCampaign;
