import { z } from "zod";
import mongoose from "mongoose";
import { StatusCodes } from "http-status-codes";
import ApiResponse from "../../../shared/responses/api-response.js";
import ApiError from "../../../shared/errors/api-error.js";
import CoinEconomyConfig from "../models/coin-economy-config.model.js";
import CoinCampaign from "../models/coin-campaign.model.js";
import CoinRewardClaim from "../models/coin-reward-claim.model.js";
import Wallet from "../models/wallet.model.js";
import User from "../../users/models/users.model.js";
import * as economyService from "../services/coin-economy.service.js";
import * as walletService from "../services/wallet.service.js";
import { recordAuditLog } from "../../admin/audit/services/admin-audit.service.js";

const amount = z.number().int().min(0).max(100000);
const checkInSchema = z.object({ enabled: z.boolean().optional(), baseAmount: amount.optional(), streakRewards: z.array(z.object({ day: z.number().int().min(1).max(365), amount })).max(30).optional() }).partial();
export const configSchema = z.object({
  enabled: z.boolean().optional(), starterReward: amount.optional(),
  dailyLogin: z.object({ enabled: z.boolean().optional(), amount }).partial().optional(),
  dailyCheckIn: checkInSchema.optional(),
  referral: z.object({ enabled: z.boolean().optional(), inviterAmount: amount, inviteeAmount: amount, minAccountAgeDays: z.number().int().min(0).max(365), minMessages: z.number().int().min(0).max(100000) }).partial().optional(),
  policies: z.object({ coinExpiryDays: z.number().int().min(0).max(36500), transfersEnabled: z.boolean(), maxRewardPerDay: z.number().int().min(0).max(1000000), maxRewardPerUser: z.number().int().min(0).max(10000000) }).partial().optional(),
  reason: z.string().trim().min(5).max(500).optional(),
}).strict().superRefine((value, ctx) => {
  if (value.policies?.coinExpiryDays !== undefined && value.policies.coinExpiryDays !== 0) ctx.addIssue({ code: "custom", path: ["policies", "coinExpiryDays"], message: "Coin expiry is not supported by the current wallet ledger; keep it at 0 (never expires)." });
  if (value.policies?.transfersEnabled === true) ctx.addIssue({ code: "custom", path: ["policies", "transfersEnabled"], message: "Coin transfers are not supported by the current wallet product." });
});

export const campaignSchema = z.object({
  slug: z.string().trim().min(3).max(80).regex(/^[a-z0-9-]+$/),
  title: z.string().trim().min(2).max(100), description: z.string().trim().min(2).max(500),
  rewardAmount: z.number().int().min(1).max(100000), startsAt: z.coerce.date(), endsAt: z.coerce.date(),
  maxClaims: z.number().int().min(0).max(1000000).default(0), minAccountAgeDays: z.number().int().min(0).max(3650).default(0), enabled: z.boolean().default(true),
  reason: z.string().trim().max(500).optional(),
});
export const adjustmentSchema = z.object({ userId: z.string().trim().min(1), amount: z.number().int().min(1).max(1000000), direction: z.enum(["credit", "debit"]), reason: z.string().trim().min(5).max(500) });
export const groupGrantSchema = z.object({ target: z.enum(["active_users", "user_ids"]), userIds: z.array(z.string().trim().min(1)).max(500).optional(), amount: z.number().int().min(1).max(100000), reason: z.string().trim().min(5).max(500) }).superRefine((v, ctx) => { if (v.target === "user_ids" && (!v.userIds || !v.userIds.length)) ctx.addIssue({ code: "custom", path: ["userIds"], message: "Choose at least one user." }); });
export const campaignStatusSchema = z.object({ enabled: z.boolean(), reason: z.string().trim().max(500).optional() });

export const getRewards = async (req, res, next) => {
  try { return res.status(StatusCodes.OK).json(new ApiResponse(StatusCodes.OK, await economyService.getUserRewards(req.user._id), "Coin rewards loaded.")); }
  catch (error) { return next(error); }
};

export const claimCheckIn = async (req, res, next) => {
  try { const result = await walletService.claimDailyCheckIn(req.user._id); return res.status(StatusCodes.OK).json(new ApiResponse(StatusCodes.OK, result, result.message)); }
  catch (error) { return next(error); }
};

export const claimCampaign = async (req, res, next) => {
  try { const result = await economyService.claimCampaign(req.user._id, req.params.campaignId); const status = result.processing ? StatusCodes.ACCEPTED : StatusCodes.OK; return res.status(status).json(new ApiResponse(status, result, result.processing ? "Campaign reward is processing." : "Campaign reward claimed.")); }
  catch (error) { return next(error); }
};

export const getAdminConfig = async (_req, res, next) => {
  try { return res.status(StatusCodes.OK).json(new ApiResponse(StatusCodes.OK, await economyService.getConfig(), "Coin economy configuration loaded.")); }
  catch (error) { return next(error); }
};

export const patchAdminConfig = async (req, res, next) => {
  try {
    const parsed = configSchema.safeParse(req.body);
    if (!parsed.success) throw new ApiError(StatusCodes.BAD_REQUEST, parsed.error.issues[0]?.message || "Invalid coin economy configuration.");
    const previous = await CoinEconomyConfig.findOne({ key: "global" }).lean();
    const { reason, ...patch } = parsed.data;
    const config = await economyService.updateConfig(patch, req.user._id);
    await recordAuditLog({ req, action: "coin_economy.config.update", targetType: "coin_economy", targetId: "global", reason, previousState: previous, newState: config.toObject() });
    return res.status(StatusCodes.OK).json(new ApiResponse(StatusCodes.OK, config, "Coin economy configuration updated."));
  } catch (error) { return next(error); }
};

export const getAdminCampaigns = async (_req, res, next) => {
  try { return res.status(StatusCodes.OK).json(new ApiResponse(StatusCodes.OK, await economyService.listCampaigns(), "Campaigns loaded.")); }
  catch (error) { return next(error); }
};

export const createAdminCampaign = async (req, res, next) => {
  try {
    const parsed = campaignSchema.safeParse(req.body);
    if (!parsed.success) throw new ApiError(StatusCodes.BAD_REQUEST, parsed.error.issues[0]?.message || "Invalid campaign.");
    const { reason, ...input } = parsed.data;
    const campaign = await economyService.createCampaign(input, req.user._id);
    await recordAuditLog({ req, action: "coin_economy.campaign.create", targetType: "coin_campaign", targetId: campaign._id, reason: reason || campaign.title, newState: campaign.toObject() });
    return res.status(StatusCodes.CREATED).json(new ApiResponse(StatusCodes.CREATED, campaign, "Campaign created."));
  } catch (error) { return next(error); }
};

export const setCampaignStatus = async (req, res, next) => {
  try {
    const campaign = await CoinCampaign.findByIdAndUpdate(req.params.campaignId, { $set: { enabled: req.body.enabled } }, { new: true, runValidators: true });
    if (!campaign) throw new ApiError(StatusCodes.NOT_FOUND, "Campaign not found.");
    await recordAuditLog({ req, action: "coin_economy.campaign.update", targetType: "coin_campaign", targetId: campaign._id, reason: req.body.reason || "Campaign status changed", newState: { enabled: campaign.enabled } });
    return res.status(StatusCodes.OK).json(new ApiResponse(StatusCodes.OK, campaign, "Campaign updated."));
  } catch (error) { return next(error); }
};

export const adjustUserCoins = async (req, res, next) => {
  try {
    const parsed = adjustmentSchema.safeParse(req.body);
    if (!parsed.success) throw new ApiError(StatusCodes.BAD_REQUEST, parsed.error.issues[0]?.message || "Invalid coin adjustment.");
    const target = await User.findById(parsed.data.userId).select("_id status").lean();
    if (!target) throw new ApiError(StatusCodes.NOT_FOUND, "User not found.");
    const result = await economyService.adjustCoins({ ...parsed.data, actorId: req.user._id });
    await recordAuditLog({ req, action: `wallet.${parsed.data.direction}`, targetType: "user_wallet", targetId: target._id, reason: parsed.data.reason, metadata: { amount: parsed.data.amount, balanceAfter: result.balance } });
    return res.status(StatusCodes.OK).json(new ApiResponse(StatusCodes.OK, result, "Wallet adjusted."));
  } catch (error) { return next(error); }
};

export const grantGroupCoins = async (req, res, next) => {
  try {
    const parsed = groupGrantSchema.safeParse(req.body);
    if (!parsed.success) throw new ApiError(StatusCodes.BAD_REQUEST, parsed.error.issues[0]?.message || "Invalid reward grant.");
    const users = parsed.data.target === "active_users"
      ? await User.find({ status: "active" }).select("_id").limit(500).lean()
      : await User.find({ _id: { $in: parsed.data.userIds } }).select("_id").lean();
    if (!users.length) throw new ApiError(StatusCodes.NOT_FOUND, "No eligible users found.");
    const id = `admin-group:${String(req.user._id)}:${Date.now()}`;
    let completed = 0;
    for (const user of users) {
      try { await economyService.issueReward({ userId: user._id, category: "admin", type: "admin_credit", amount: parsed.data.amount, key: `${id}:${String(user._id)}`, reason: parsed.data.reason, metadata: { actorId: String(req.user._id), campaign: "admin_group_grant" }, enforceBudget: true }); completed++; }
      catch { /* continue; audit the aggregate result */ }
    }
    await recordAuditLog({ req, action: "coin_economy.group_grant", targetType: "coin_economy", targetId: "group", reason: parsed.data.reason, metadata: { target: parsed.data.target, requested: users.length, completed, amount: parsed.data.amount } });
    return res.status(StatusCodes.OK).json(new ApiResponse(StatusCodes.OK, { requested: users.length, completed, failed: users.length - completed }, "Group coin grant processed."));
  } catch (error) { return next(error); }
};

export const getRewardMonitor = async (_req, res, next) => {
  try {
    const [recentClaims, suspicious] = await Promise.all([
      CoinRewardClaim.find({}).sort({ createdAt: -1 }).limit(100).populate("userId", "username email").lean(),
      CoinRewardClaim.aggregate([{ $match: { category: "referral", status: "completed", createdAt: { $gte: new Date(Date.now() - 86400000) } } }, { $group: { _id: "$userId", count: { $sum: 1 }, coins: { $sum: "$amount" } } }, { $match: { count: { $gte: 3 } } }, { $sort: { count: -1 } }, { $limit: 50 }]),
    ]);
    return res.status(StatusCodes.OK).json(new ApiResponse(StatusCodes.OK, { recentClaims, suspicious }, "Reward monitor loaded."));
  } catch (error) { return next(error); }
};

export const getAdminUserWallet = async (req, res, next) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.userId)) throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid user ID.");
    const user = await User.findById(req.params.userId).select("_id username fullName email status").lean();
    if (!user) throw new ApiError(StatusCodes.NOT_FOUND, "User not found.");
    const [walletDoc, transactions] = await Promise.all([
      Wallet.findOne({ userId: user._id }).lean(),
      walletService.getTransactionHistory(user._id, req.query),
    ]);
    const wallet = walletDoc ? await walletService.getOrCreateWallet(user._id) : { userId: String(user._id), balance: 0, totalSpent: 0, totalReceived: 0, totalCredits: 0, currency: "Coins" };
    return res.status(StatusCodes.OK).json(new ApiResponse(StatusCodes.OK, { user, wallet, transactions }, "User wallet loaded."));
  } catch (error) { return next(error); }
};
