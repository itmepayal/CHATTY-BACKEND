import mongoose from "mongoose";

const CoinRewardBudgetSchema = new mongoose.Schema({
  bucketKey: { type: String, required: true, unique: true, maxlength: 180 },
  userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
  period: { type: String, required: true, enum: ["daily", "lifetime"] },
  amount: { type: Number, required: true, default: 0, min: 0 },
}, { timestamps: true });

const CoinRewardBudget = mongoose.models.CoinRewardBudget || mongoose.model("CoinRewardBudget", CoinRewardBudgetSchema);
export default CoinRewardBudget;
