import mongoose from "mongoose";

const CheckInRewardSchema = new mongoose.Schema({
  day: { type: Number, required: true, min: 1, max: 365 },
  amount: { type: Number, required: true, min: 0, max: 100000 },
}, { _id: false });

const CoinEconomyConfigSchema = new mongoose.Schema({
  key: { type: String, default: "global", unique: true, immutable: true },
  enabled: { type: Boolean, default: true },
  starterReward: { type: Number, default: 500, min: 0, max: 100000 },
  dailyLogin: { enabled: { type: Boolean, default: true }, amount: { type: Number, default: 50, min: 0, max: 100000 } },
  dailyCheckIn: {
    enabled: { type: Boolean, default: true },
    baseAmount: { type: Number, default: 25, min: 0, max: 100000 },
    streakRewards: { type: [CheckInRewardSchema], default: [{ day: 3, amount: 50 }, { day: 7, amount: 100 }, { day: 30, amount: 250 }] },
  },
  referral: {
    enabled: { type: Boolean, default: true },
    inviterAmount: { type: Number, default: 200, min: 0, max: 100000 },
    inviteeAmount: { type: Number, default: 100, min: 0, max: 100000 },
    minAccountAgeDays: { type: Number, default: 7, min: 0, max: 365 },
    minMessages: { type: Number, default: 5, min: 0, max: 100000 },
  },
  policies: {
    coinExpiryDays: { type: Number, default: 0, min: 0, max: 36500 },
    transfersEnabled: { type: Boolean, default: false },
    maxRewardPerDay: { type: Number, default: 1000, min: 0, max: 1000000 },
    maxRewardPerUser: { type: Number, default: 10000, min: 0, max: 10000000 },
  },
  updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
}, { timestamps: true, minimize: false });

const CoinEconomyConfig = mongoose.models.CoinEconomyConfig || mongoose.model("CoinEconomyConfig", CoinEconomyConfigSchema);
export default CoinEconomyConfig;
