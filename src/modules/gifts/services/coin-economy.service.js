import crypto from "node:crypto";
import { StatusCodes } from "http-status-codes";
import ApiError from "../../../shared/errors/api-error.js";
import User from "../../users/models/users.model.js";
import Wallet from "../models/wallet.model.js";
import Transaction from "../models/transaction.model.js";
import CoinEconomyConfig from "../models/coin-economy-config.model.js";
import CoinRewardClaim from "../models/coin-reward-claim.model.js";
import CoinCampaign from "../models/coin-campaign.model.js";
import CoinReferral from "../models/coin-referral.model.js";
import CoinRewardBudget from "../models/coin-reward-budget.model.js";
import * as walletService from "./wallet.service.js";

export const getConfig = async () => {
  let config = await CoinEconomyConfig.findOne({ key: "global" }).lean();
  if (!config) {
    try { config = await CoinEconomyConfig.create({ key: "global" }); }
    catch (error) { if (error?.code !== 11000) throw error; config = await CoinEconomyConfig.findOne({ key: "global" }).lean(); }
  }
  return config;
};

const dayKey = (date = new Date()) => new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate())).toISOString().slice(0, 10);
const safeAmount = (n) => Math.max(0, Math.floor(Number(n) || 0));

const reserveBudget = async (userId, bucketKey, period, amount, limit) => {
  if (limit <= 0 || amount > limit) throw new ApiError(StatusCodes.TOO_MANY_REQUESTS, "Coin reward limit reached.");
  const reserveExisting = () => CoinRewardBudget.findOneAndUpdate(
    { bucketKey, $expr: { $lte: [{ $add: [{ $ifNull: ["$amount", 0] }, amount] }, limit] } },
    { $inc: { amount } },
    { new: true },
  );
  let current = await CoinRewardBudget.findOne({ bucketKey }).lean();
  if (current) {
    const updated = await reserveExisting();
    if (!updated) throw new ApiError(StatusCodes.TOO_MANY_REQUESTS, "Coin reward limit reached.");
    return;
  }
  try { await CoinRewardBudget.create({ bucketKey, userId, period, amount }); }
  catch (error) {
    if (error?.code !== 11000) throw error;
    const updated = await reserveExisting();
    if (!updated) throw new ApiError(StatusCodes.TOO_MANY_REQUESTS, "Coin reward limit reached.");
  }
};

export const issueReward = async ({ userId, category, type, amount, key, reason, metadata = {}, enforceBudget = category !== "admin" }) => {
  let rewardAmount = safeAmount(amount);
  if (!rewardAmount) return null;
  let claim;
  try {
    claim = await CoinRewardClaim.create({ userId, category, claimKey: key, amount: rewardAmount, reason, metadata });
  } catch (err) {
    if (err?.code !== 11000) throw err;
    claim = await CoinRewardClaim.findOne({ claimKey: key });
    if (!claim || claim.status === "completed") return null;
  }
  const now = new Date();
  const acquired = await CoinRewardClaim.findOneAndUpdate(
    { _id: claim._id, $or: [{ status: { $in: ["pending", "failed"] } }, { status: "processing", lockExpiresAt: { $lte: now } }] },
    { $set: { status: "processing", lockExpiresAt: new Date(now.getTime() + 120000) } },
    { new: true },
  );
  if (!acquired) return null;
  rewardAmount = safeAmount(acquired.amount);
  let dailyBudgetKey = null;
  let lifetimeBudgetKey = null;
  let budgetWasReserved = false;
  try {
    if (!acquired.metadata?.budgetReserved) {
      const config = await getConfig();
      if (!config.enabled && category !== "admin") throw new ApiError(StatusCodes.FORBIDDEN, "Coin rewards are disabled.");
      if (enforceBudget) {
        dailyBudgetKey = `${String(userId)}:daily:${dayKey()}`;
        lifetimeBudgetKey = `${String(userId)}:lifetime`;
        await reserveBudget(userId, dailyBudgetKey, "daily", rewardAmount, Number(config.policies?.maxRewardPerDay ?? 1000));
        try { await reserveBudget(userId, lifetimeBudgetKey, "lifetime", rewardAmount, Number(config.policies?.maxRewardPerUser ?? 10000)); }
        catch (error) { await CoinRewardBudget.updateOne({ bucketKey: dailyBudgetKey, amount: { $gte: rewardAmount } }, { $inc: { amount: -rewardAmount } }).catch(() => {}); throw error; }
        budgetWasReserved = true;
      }
      await CoinRewardClaim.updateOne({ _id: acquired._id }, { $set: { "metadata.budgetReserved": true } });
    }
    const achievementEngine = await import("../../badges/services/achievement-engine.service.js");
    const wallet = await achievementEngine.runWithOptionalTransaction((session) => walletService.creditCoins({ userId, amount: rewardAmount, type, idempotencyKey: key, metadata: { reason, rewardCategory: category, ...metadata }, emitRealtime: false, session }));
    const tx = await Transaction.findOne({ userId, idempotencyKey: key });
    walletService.emitWalletSync(userId, wallet, tx);
    await CoinRewardClaim.updateOne({ _id: acquired._id, status: "processing" }, { $set: { status: "completed", transactionId: tx?._id || null }, $unset: { lockExpiresAt: 1 } });
    return { amount: rewardAmount, balance: wallet?.balance, transaction: tx ? walletService.formatTransaction(tx) : null };
  } catch (error) {
    const existingTransaction = await Transaction.findOne({ userId, idempotencyKey: key }).catch(() => null);
    if (budgetWasReserved && !existingTransaction) {
      await Promise.all([
        CoinRewardBudget.updateOne({ bucketKey: dailyBudgetKey, amount: { $gte: rewardAmount } }, { $inc: { amount: -rewardAmount } }).catch(() => {}),
        CoinRewardBudget.updateOne({ bucketKey: lifetimeBudgetKey, amount: { $gte: rewardAmount } }, { $inc: { amount: -rewardAmount } }).catch(() => {}),
      ]);
    }
    await CoinRewardClaim.updateOne({ _id: acquired._id, status: "processing" }, { $set: { status: "failed" }, $unset: { lockExpiresAt: 1 } }).catch(() => {});
    throw error;
  }
};

export const awardDailyLogin = async (userId) => {
  const config = await getConfig();
  if (!config.enabled || !config.dailyLogin?.enabled) return null;
  const key = `daily_login:${String(userId)}:${dayKey()}`;
  return issueReward({ userId, category: "daily_login", type: "daily_login", amount: config.dailyLogin.amount, key, reason: "First eligible login of the day", metadata: { day: dayKey() } });
};

export const ensureReferralCode = async (userId) => {
  const user = await User.findById(userId).select("referralCode");
  if (!user) return null;
  if (user.referralCode) return user.referralCode;
  for (let i = 0; i < 4; i++) {
    const code = crypto.randomBytes(5).toString("hex").toUpperCase();
    try {
      const updated = await User.findOneAndUpdate({ _id: userId, $or: [{ referralCode: null }, { referralCode: { $exists: false } }] }, { $set: { referralCode: code } }, { new: true });
      if (updated?.referralCode) return updated.referralCode;
      const current = await User.findById(userId).select("referralCode").lean();
      if (current?.referralCode) return current.referralCode;
    } catch (err) { if (err?.code !== 11000) throw err; }
  }
  throw new Error("Could not allocate a referral code.");
};

export const attachReferral = async ({ inviterCode, inviteeId }) => {
  const code = String(inviterCode || "").trim().toUpperCase();
  if (!code) return null;
  const config = await getConfig();
  if (!config.enabled || !config.referral?.enabled) return null;
  const inviter = await User.findOne({ referralCode: code.toLowerCase() }).select("_id status").lean();
  if (!inviter || String(inviter._id) === String(inviteeId) || inviter.status !== "active") return null;
  try {
    return await CoinReferral.create({ inviterId: inviter._id, inviteeId, code, status: "pending" });
  } catch (err) {
    if (err?.code === 11000) return null;
    throw err;
  }
};

export const recordVerifiedMessageActivity = async (userId) => {
  const referral = await CoinReferral.findOneAndUpdate({ inviteeId: userId, status: "pending" }, { $inc: { messageCount: 1 } }, { new: true })
    || await CoinReferral.findOne({ inviteeId: userId, status: "eligible" });
  if (!referral) return null;
  const [config, invitee] = await Promise.all([getConfig(), User.findById(userId).select("createdAt status").lean()]);
  if (!config.enabled || !config.referral?.enabled || !invitee || invitee.status !== "active") return null;
  const ageDays = (Date.now() - new Date(invitee.createdAt).getTime()) / 86400000;
  if (ageDays < Number(config.referral.minAccountAgeDays || 0) || referral.messageCount < Number(config.referral.minMessages || 0)) return null;
  const eligible = referral.status === "eligible" ? referral : await CoinReferral.findOneAndUpdate({ _id: referral._id, status: "pending" }, { $set: { status: "eligible", eligibleAt: new Date() } }, { new: true });
  if (!eligible) return null;
  const inviterReward = issueReward({ userId: referral.inviterId, category: "referral", type: "referral_reward", amount: config.referral.inviterAmount, key: `referral:${referral._id}:inviter`, reason: "Verified referral eligibility", metadata: { referralId: String(referral._id), referredUserId: String(userId) } });
  const inviteeReward = issueReward({ userId, category: "referral", type: "referral_reward", amount: config.referral.inviteeAmount, key: `referral:${referral._id}:invitee`, reason: "Verified referral eligibility", metadata: { referralId: String(referral._id), inviterId: String(referral.inviterId) } });
  await Promise.all([inviterReward, inviteeReward]);
  await CoinReferral.updateOne({ _id: referral._id, status: "eligible" }, { $set: { status: "rewarded", rewardedAt: new Date() } });
  return { referralId: String(referral._id), status: "rewarded" };
};

export const getUserRewards = async (userId) => {
  const [config, wallet, code, campaigns, recentClaims, user, campaignClaims] = await Promise.all([
    getConfig(), walletService.getOrCreateWallet(userId), ensureReferralCode(userId),
    CoinCampaign.find({ enabled: true, startsAt: { $lte: new Date() }, endsAt: { $gt: new Date() } }).sort({ endsAt: 1 }).limit(20).lean(),
    CoinRewardClaim.find({ userId }).sort({ createdAt: -1 }).limit(50).lean(),
    User.findById(userId).select("createdAt").lean(),
    CoinRewardClaim.find({ userId, category: "campaign", status: "completed" }).select("claimKey").lean(),
  ]);
  const today = dayKey();
  const loginClaimed = recentClaims.some((claim) => claim.category === "daily_login" && claim.metadata?.day === today && claim.status === "completed");
  const checkinClaimed = dayKey(wallet.lastDailyCheckInAt || new Date(0)) === today;
  const achievementEngine = await import("../../badges/services/achievement-engine.service.js");
  const achievementData = await achievementEngine.getUserAchievements(userId);
  return {
    config: {
      enabled: config.enabled,
      dailyLogin: config.dailyLogin,
      dailyCheckIn: config.dailyCheckIn,
      referral: { enabled: config.referral?.enabled, inviterAmount: config.referral?.inviterAmount, inviteeAmount: config.referral?.inviteeAmount },
      policies: config.policies,
    },
    wallet: { ...wallet, dailyLoginClaimed: loginClaimed, dailyCheckInStreak: wallet.dailyCheckInStreak || 0, canClaimDailyCheckIn: Boolean(config.enabled && config.dailyCheckIn?.enabled && !checkinClaimed) },
    referral: { code, inviteUrl: `https://chatty.app/join?ref=${encodeURIComponent(code || "")}`, pending: await CoinReferral.countDocuments({ inviterId: userId, status: { $in: ["pending", "eligible"] } }), rewarded: await CoinReferral.countDocuments({ inviterId: userId, status: "rewarded" }) },
    campaigns: campaigns.map((campaign) => {
      const claimed = campaignClaims.some((claim) => claim.claimKey === `campaign:${String(campaign._id)}:${String(userId)}`);
      const ageEligible = user && Date.now() - new Date(user.createdAt).getTime() >= Number(campaign.minAccountAgeDays || 0) * 86400000;
      const capacity = !campaign.maxClaims || campaign.claimedCount < campaign.maxClaims;
      return { id: String(campaign._id), slug: campaign.slug, title: campaign.title, description: campaign.description, rewardAmount: campaign.rewardAmount, endsAt: campaign.endsAt, maxClaims: campaign.maxClaims, claimedCount: campaign.claimedCount, claimed, eligible: Boolean(ageEligible && capacity && !claimed), minAccountAgeDays: campaign.minAccountAgeDays };
    }),
    achievements: (achievementData.achievements || []).filter((item) => Number(item.rewards?.coins ?? item.reward) > 0).map((item) => ({ slug: item.slug, name: item.name, description: item.description, rewardCoins: Number(item.rewards?.coins ?? item.reward), isUnlocked: Boolean(item.isUnlocked), currentProgress: Number(item.currentProgress || 0), targetProgress: Number(item.targetProgress || 0) })),
    claims: recentClaims,
  };
};

export const claimCampaign = async (userId, campaignId) => {
  const config = await getConfig();
  if (!config.enabled) throw new ApiError(StatusCodes.FORBIDDEN, "Coin rewards are disabled.");
  const campaign = await CoinCampaign.findOne({ _id: campaignId, enabled: true, startsAt: { $lte: new Date() }, endsAt: { $gt: new Date() } });
  if (!campaign) throw new ApiError(StatusCodes.NOT_FOUND, "This reward campaign is not available.");
  const user = await User.findById(userId).select("createdAt status").lean();
  if (!user || user.status !== "active" || Date.now() - new Date(user.createdAt).getTime() < Number(campaign.minAccountAgeDays || 0) * 86400000) throw new ApiError(StatusCodes.FORBIDDEN, "You are not eligible for this campaign.");
  const key = `campaign:${String(campaign._id)}:${String(userId)}`;
  let claim;
  try { claim = await CoinRewardClaim.create({ userId, category: "campaign", claimKey: key, amount: campaign.rewardAmount, reason: campaign.title, metadata: { campaignId: String(campaign._id) } }); }
  catch (err) {
    if (err?.code !== 11000) throw err;
    claim = await CoinRewardClaim.findOne({ claimKey: key });
    if (!claim || claim.status === "completed") throw new ApiError(StatusCodes.CONFLICT, "Campaign reward already claimed.");
  }
  let reservedNow = false;
  if (!claim.metadata?.campaignCapacityReserved) {
    if (campaign.maxClaims > 0) {
      const reserved = await CoinCampaign.findOneAndUpdate({ _id: campaign._id, enabled: true, endsAt: { $gt: new Date() }, claimedCount: { $lt: campaign.maxClaims } }, { $inc: { claimedCount: 1 } }, { new: true });
      if (!reserved) { await CoinRewardClaim.updateOne({ _id: claim._id, status: { $ne: "completed" } }, { $set: { status: "failed" } }); throw new ApiError(StatusCodes.CONFLICT, "This campaign has reached its claim limit."); }
    } else await CoinCampaign.updateOne({ _id: campaign._id }, { $inc: { claimedCount: 1 } });
    reservedNow = true;
    await CoinRewardClaim.updateOne({ _id: claim._id }, { $set: { "metadata.campaignCapacityReserved": true } });
  }
  try {
    const reward = await issueReward({ userId, category: "campaign", type: "campaign_reward", amount: campaign.rewardAmount, key, reason: campaign.title, metadata: { campaignId: String(campaign._id) } });
    if (!reward) return { processing: true, amount: 0, campaign: campaign.title };
    return { ...reward, campaign: campaign.title };
  } catch (err) {
    if (reservedNow) await CoinCampaign.updateOne({ _id: campaign._id, claimedCount: { $gt: 0 } }, { $inc: { claimedCount: -1 } });
    await CoinRewardClaim.updateOne({ _id: claim._id }, { $set: { status: "failed" }, $unset: { "metadata.campaignCapacityReserved": 1 } });
    throw err;
  }
};

export const updateConfig = async (patch, adminId) => {
  const allowed = ["enabled", "starterReward", "dailyLogin", "dailyCheckIn", "referral", "policies"];
  const clean = Object.fromEntries(Object.entries(patch || {}).filter(([key]) => allowed.includes(key)));
  const fields = {};
  for (const [key, value] of Object.entries(clean)) {
    if (value && typeof value === "object" && !Array.isArray(value)) {
      for (const [nestedKey, nestedValue] of Object.entries(value)) fields[`${key}.${nestedKey}`] = nestedValue;
    } else fields[key] = value;
  }
  return CoinEconomyConfig.findOneAndUpdate({ key: "global" }, { $set: { ...fields, updatedBy: adminId } }, { new: true, upsert: true, runValidators: true });
};

export const createCampaign = async (input, adminId) => {
  if (new Date(input.endsAt) <= new Date(input.startsAt)) throw new ApiError(StatusCodes.BAD_REQUEST, "Campaign end must be after its start.");
  return CoinCampaign.create({ ...input, createdBy: adminId });
};

export const listCampaigns = async () => CoinCampaign.find({}).sort({ createdAt: -1 }).limit(200).lean();

export const adjustCoins = async ({ userId, amount, direction, reason, actorId }) => {
  const value = Math.floor(Number(amount));
  if (!Number.isInteger(value) || value <= 0 || value > 1000000 || !String(reason || "").trim()) throw new ApiError(StatusCodes.BAD_REQUEST, "A positive amount up to 1,000,000 and an audit reason are required.");
  const key = `admin:${String(actorId)}:${crypto.randomUUID()}`;
  if (direction === "debit") {
    const achievementEngine = await import("../../badges/services/achievement-engine.service.js");
    const { wallet, tx } = await achievementEngine.runWithOptionalTransaction(async (session) => {
      const updated = await walletService.deductCoins({ userId, amount: value, session });
      const created = await Transaction.create([{ userId, type: "admin_debit", amount: value, balanceAfter: updated.balance, idempotencyKey: key, metadata: { reason: String(reason).trim(), actorId: String(actorId) } }], session ? [{ session }] : []);
      return { wallet: updated, tx: Array.isArray(created) ? created[0] : created };
    });
    walletService.emitWalletSync(userId, wallet, tx);
    return { balance: wallet.balance, transaction: walletService.formatTransaction(tx) };
  }
  const result = await issueReward({ userId, category: "admin", type: "admin_credit", amount: value, key, reason: String(reason).trim(), metadata: { actorId: String(actorId) } });
  return result;
};
