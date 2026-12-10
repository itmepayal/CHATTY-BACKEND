import Wallet from "../models/wallet.model.js";
import Transaction from "../models/transaction.model.js";
import ApiError from "../../../shared/errors/api-error.js";
import { StatusCodes } from "http-status-codes";
import { io } from "../../../infrastructure/socket/socket.js";
import CoinEconomyConfig from "../models/coin-economy-config.model.js";
import CoinRewardClaim from "../models/coin-reward-claim.model.js";

const CREDIT_TYPES = ["gift_received", "bonus", "admin_credit", "refund", "daily_login", "daily_checkin", "referral_reward", "campaign_reward", "achievement_reward"];
const DEBIT_TYPES = ["gift_sent", "sticker_purchase", "admin_debit"];
const DEFAULT_ECONOMY = { starterReward: 500 };
const economyConfig = async () => (await CoinEconomyConfig.findOne({ key: "global" }).lean()) || DEFAULT_ECONOMY;

export const formatTransaction = (t) => {
  if (!t) return null;
  const senderPop =
    t.senderId && typeof t.senderId === "object" && t.senderId.fullName
      ? {
          id: String(t.senderId._id),
          fullName: t.senderId.fullName,
          username: t.senderId.username || "",
        }
      : null;
  const recipientPop =
    t.recipientId && typeof t.recipientId === "object" && t.recipientId.fullName
      ? {
          id: String(t.recipientId._id),
          fullName: t.recipientId.fullName,
          username: t.recipientId.username || "",
        }
      : null;

  return {
    id: String(t._id),
    _id: String(t._id),
    type: t.type,
    direction: CREDIT_TYPES.includes(t.type) ? "credit" : "debit",
    amount: t.amount,
    balanceAfter: t.balanceAfter,
    currency: "Coins",
    reference: `TXN-${String(t._id).slice(-8).toUpperCase()}`,
    giftId: t.giftId ? String(t.giftId) : null,
    giftName: t.giftName || "",
    giftIcon: t.giftIcon || "",
    giftImage: t.giftImage || "",
    chatType: t.chatType || "direct",
    targetId: t.targetId || "",
    messageId: t.messageId ? String(t.messageId) : null,
    sender: senderPop,
    recipient: recipientPop,
    status: t.status || "completed",
    createdAt: t.createdAt,
    metadata: t.metadata || {},
  };
};

export const emitWalletSync = (userId, walletSummary, transactionDoc = null) => {
  if (!io || !userId || !walletSummary) return;
  const uid = String(userId);
  const payload = {
    userId: uid,
    balance: walletSummary.balance,
    availableBalance: walletSummary.availableBalance ?? walletSummary.balance,
    totalSpent: walletSummary.totalSpent ?? 0,
    totalReceived: walletSummary.totalReceived ?? 0,
    totalCredits: walletSummary.totalCredits,
    totalDebits: walletSummary.totalDebits ?? walletSummary.totalSpent ?? 0,
    currency: "Coins",
    updatedAt: new Date().toISOString(),
  };
  io.to(uid).emit("gift:wallet:updated", payload);
  io.to(uid).emit("wallet:balance-updated", payload);
  if (transactionDoc) {
    io.to(uid).emit("wallet:transaction-created", {
      userId: uid,
      transaction: formatTransaction(transactionDoc),
      wallet: payload,
    });
  }
};

/**
 * Retrieves the user's wallet or initializes it with configured starter coins.
 */
export const getOrCreateWallet = async (userId) => {
  let wallet = await Wallet.findOne({ userId });
  if (!wallet) {
    try {
      const config = await economyConfig();
      const starterAmount = Math.max(0, Number(config.starterReward ?? DEFAULT_ECONOMY.starterReward));
      const achievementEngine = await import("../../badges/services/achievement-engine.service.js");
      wallet = await achievementEngine.runWithOptionalTransaction(async (session) => {
        const createdWallets = await Wallet.create([{ userId, balance: starterAmount }], session ? [{ session }] : []);
        const createdWallet = Array.isArray(createdWallets) ? createdWallets[0] : createdWallets;
        if (starterAmount > 0) {
          const claimKey = `starter:${String(userId)}`;
          const createdClaims = await CoinRewardClaim.create([{ userId, category: "starter", claimKey, amount: starterAmount, status: "pending", reason: "Welcome starter coins" }], session ? [{ session }] : []);
          const claim = Array.isArray(createdClaims) ? createdClaims[0] : createdClaims;
          const createdTransactions = await Transaction.create([{ userId, type: "bonus", amount: starterAmount, balanceAfter: starterAmount, idempotencyKey: claimKey, status: "completed", metadata: { reason: "Welcome starter coins", rewardCategory: "starter" } }], session ? [{ session }] : []);
          const tx = Array.isArray(createdTransactions) ? createdTransactions[0] : createdTransactions;
          await CoinRewardClaim.updateOne({ _id: claim._id }, { $set: { status: "completed", transactionId: tx._id } }, session ? { session } : {});
        }
        return createdWallet;
      });
    } catch (e) {
      if (e?.code === 11000) {
        wallet = await Wallet.findOne({ userId });
      } else {
        throw e;
      }
    }
  }

  // Compute authoritative totalCredits from completed ledger entries
  let totalCredits = Number(wallet.totalReceived || 0);
  try {
    const agg = await Transaction.aggregate([
      {
        $match: {
          userId: wallet.userId,
          type: { $in: CREDIT_TYPES },
          status: { $in: ["completed", "refunded"] },
        },
      },
      { $group: { _id: null, total: { $sum: "$amount" } } },
    ]);
    if (Array.isArray(agg) && agg[0]?.total != null) {
      totalCredits = Number(agg[0].total);
    }
  } catch {
    // Fallback cleanly to wallet.totalReceived if aggregate fails
  }

  const nowDate = new Date();
  const todayStart = new Date(Date.UTC(nowDate.getUTCFullYear(), nowDate.getUTCMonth(), nowDate.getUTCDate()));
  const lastBonus = wallet.lastDailyBonusClaim;
  const canClaimDailyBonus = !lastBonus || new Date(lastBonus).getTime() <= nowDate.getTime() - 86400000;

  return {
    userId: String(wallet.userId),
    balance: wallet.balance,
    availableBalance: wallet.balance,
    currency: "Coins",
    totalSpent: wallet.totalSpent,
    totalDebits: wallet.totalSpent,
    totalReceived: wallet.totalReceived,
    giftSpent: wallet.totalSpent,
    giftReceivedCredits: wallet.totalReceived,
    totalCredits,
    rechargeSupported: false,
    canClaimDailyBonus,
    nextClaimAvailableAt: canClaimDailyBonus ? null : new Date(new Date(lastBonus).getTime() + 86400000).toISOString(),
    lastDailyBonusClaim: wallet.lastDailyBonusClaim,
    dailyCheckInStreak: wallet.dailyCheckInStreak || 0,
    lastDailyCheckInAt: wallet.lastDailyCheckInAt || null,
    updatedAt: wallet.updatedAt,
  };
};

/**
 * Claims a configured daily check-in reward once per UTC day.
 */
export const claimDailyCheckIn = async (userId) => {
  await getOrCreateWallet(userId);
  const config = await economyConfig();
  if (config.enabled === false || config.dailyCheckIn?.enabled === false) throw new ApiError(StatusCodes.FORBIDDEN, "Daily check-in rewards are disabled.");
  const now = new Date();
  const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const todayKey = today.toISOString().slice(0, 10);
  const claimKey = `daily_checkin:${String(userId)}:${todayKey}`;
  const current = await Wallet.findOne({ userId }).lean();
  const previous = current?.lastDailyCheckInAt;
  const previousDay = previous ? new Date(Date.UTC(new Date(previous).getUTCFullYear(), new Date(previous).getUTCMonth(), new Date(previous).getUTCDate())) : null;
  const streak = previousDay && previousDay.getTime() === today.getTime() - 86400000 ? (current.dailyCheckInStreak || 0) + 1 : 1;
  const milestone = [...(config.dailyCheckIn?.streakRewards || [])].sort((a, b) => b.day - a.day).find((item) => streak >= item.day);
  const amount = Math.max(0, Number(milestone?.amount ?? config.dailyCheckIn?.baseAmount ?? 0));
  const alreadyClaimed = await Wallet.findOne({ userId, lastDailyCheckInAt: { $gte: today } });
  if (alreadyClaimed) throw new ApiError(StatusCodes.TOO_MANY_REQUESTS, "Daily check-in already claimed today.");

  const economyService = await import("./coin-economy.service.js");
  let reward = null;
  let claim = await CoinRewardClaim.findOne({ userId, claimKey });
  if (!claim) {
    try { claim = await CoinRewardClaim.create({ userId, category: "daily_checkin", claimKey, amount, reason: `Daily check-in streak ${streak}`, metadata: { streak, day: todayKey } }); }
    catch (error) { if (error?.code !== 11000) throw error; claim = await CoinRewardClaim.findOne({ userId, claimKey }); }
  }
  if (!claim) throw new ApiError(StatusCodes.CONFLICT, "Daily check-in is already processing.");

  if (amount > 0) {
    reward = await economyService.issueReward({ userId, category: "daily_checkin", type: "daily_checkin", amount: claim.amount, key: claimKey, reason: claim.reason, metadata: { streak: claim.metadata?.streak || streak, day: todayKey } });
    if (!reward) {
      const completedClaim = await CoinRewardClaim.findOne({ userId, claimKey, status: "completed" });
      if (!completedClaim) throw new ApiError(StatusCodes.TOO_MANY_REQUESTS, "Daily check-in is already processing.");
      const transaction = await Transaction.findOne({ userId, idempotencyKey: claimKey });
      const wallet = await Wallet.findOneAndUpdate({ userId, $or: [{ lastDailyCheckInAt: null }, { lastDailyCheckInAt: { $exists: false } }, { lastDailyCheckInAt: { $lt: today } }] }, { $set: { lastDailyCheckInAt: now, dailyCheckInStreak: completedClaim.metadata?.streak || streak } }, { new: true });
      const recovered = wallet || await Wallet.findOne({ userId });
      return { message: `Claimed +${completedClaim.amount} Coins for day ${completedClaim.metadata?.streak || streak}.`, claimedAmount: completedClaim.amount, balance: recovered.balance, availableBalance: recovered.balance, currency: "Coins", canClaimDailyBonus: false, nextClaimAvailableAt: new Date(today.getTime() + 86400000).toISOString(), streak: completedClaim.metadata?.streak || streak, transaction: formatTransaction(transaction) };
    }
  } else {
    await CoinRewardClaim.updateOne({ userId, claimKey }, { $set: { status: "completed" } });
  }

  const updated = await Wallet.findOneAndUpdate(
    { userId, $or: [{ lastDailyCheckInAt: null }, { lastDailyCheckInAt: { $exists: false } }, { lastDailyCheckInAt: { $lt: today } }] },
    { $set: { lastDailyCheckInAt: now, dailyCheckInStreak: Number(claim.metadata?.streak || streak) } },
    { new: true },
  );
  const finalWallet = updated || await Wallet.findOne({ userId });
  const tx = reward?.transaction ? Transaction.findOne({ userId, idempotencyKey: claimKey }) : null;
  const transaction = tx ? await tx : null;
  emitWalletSync(userId, finalWallet, transaction);
  const claimedAmount = reward?.amount ?? amount;
  return { message: `Claimed +${claimedAmount} Coins for day ${claim.metadata?.streak || streak}.`, claimedAmount, balance: finalWallet.balance, availableBalance: finalWallet.balance, currency: "Coins", canClaimDailyBonus: false, nextClaimAvailableAt: new Date(today.getTime() + 86400000).toISOString(), streak: Number(claim.metadata?.streak || streak), transaction: formatTransaction(transaction) };
};

/**
 * Legacy daily bonus endpoint retained for existing clients. The newer
 * configurable streak reward is exposed separately as claimDailyCheckIn.
 */
export const claimDailyBonus = async (userId) => {
  await getOrCreateWallet(userId);
  const now = new Date();
  const availableBefore = new Date(now.getTime() - 86400000);
  const amount = 100;
  const key = `daily_bonus:${String(userId)}:${now.getTime()}`;
  const achievementEngine = await import("../../badges/services/achievement-engine.service.js");
  const { wallet, transaction } = await achievementEngine.runWithOptionalTransaction(async (session) => {
    const walletDoc = await Wallet.findOneAndUpdate(
      { userId, $or: [
        { lastDailyBonusClaim: null },
        { lastDailyBonusClaim: { $exists: false } },
        { lastDailyBonusClaim: { $lte: availableBefore } },
      ] },
      { $set: { lastDailyBonusClaim: now }, $inc: { balance: amount } },
      { new: true, ...(session ? { session } : {}) },
    );
    if (!walletDoc) throw new ApiError(StatusCodes.TOO_MANY_REQUESTS, "Daily bonus already claimed. Try again after 24 hours.");
    const created = await Transaction.create([{ userId, type: "bonus", amount, balanceAfter: walletDoc.balance, idempotencyKey: key, status: "completed", metadata: { reason: "Daily wallet bonus" } }], session ? [{ session }] : []);
    return { wallet: walletDoc, transaction: Array.isArray(created) ? created[0] : created };
  });
  emitWalletSync(userId, wallet, transaction);
  return { message: `Claimed +${amount} Coins daily bonus.`, claimedAmount: amount, balance: wallet.balance, availableBalance: wallet.balance, currency: "Coins", canClaimDailyBonus: false, nextClaimAvailableAt: new Date(now.getTime() + 86400000).toISOString(), transaction: formatTransaction(transaction) };
};

/**
 * Atomically deducts coins from a user's wallet with concurrency safety.
 */
export const deductCoins = async ({ userId, amount, session }) => {
  if (amount <= 0) return await getOrCreateWallet(userId);

  // Ensure wallet exists
  await getOrCreateWallet(userId);

  const query = {
    userId,
    balance: { $gte: amount },
  };

  const update = {
    $inc: {
      balance: -amount,
      totalSpent: amount,
    },
  };

  const options = { new: true };
  if (session) options.session = session;

  const updated = await Wallet.findOneAndUpdate(query, update, options);
  if (!updated) {
    const current = await Wallet.findOne({ userId });
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      `Insufficient coin balance. You need ${amount} coins, but your balance is ${current?.balance || 0} coins.`,
    );
  }

  return updated;
};

export const rollbackDeduction = async ({ userId, amount }) => {
  const updated = await Wallet.findOneAndUpdate(
    { userId, totalSpent: { $gte: amount } },
    { $inc: { balance: amount, totalSpent: -amount } },
    { new: true },
  );
  if (updated) emitWalletSync(userId, updated);
  return updated;
};

/**
 * Credits coins to a user's wallet (e.g. admin credit, refunds, or receiving gifts).
 */
export const creditCoins = async ({
  userId,
  amount,
  type = "admin_credit",
  metadata = {},
  giftId = null,
  giftName = "",
  giftIcon = "",
  giftImage = "",
  senderId = null,
  recipientId = null,
  chatType = "direct",
  targetId = "",
  messageId = null,
  status = "completed",
  emitRealtime = true,
  idempotencyKey = null,
  session,
}) => {
  if (amount <= 0) return await getOrCreateWallet(userId);

  if (idempotencyKey) {
    const existing = await Transaction.findOne({ userId, idempotencyKey }).session(session || null);
    if (existing) return await Wallet.findOne({ userId }).session(session || null);
  }

  await getOrCreateWallet(userId);

  const update = {
    $inc: {
      balance: amount,
      ...(type === "gift_received" ? { totalReceived: amount } : {}),
    },
  };

  const options = { new: true, upsert: true };
  if (session) options.session = session;

  const updated = await Wallet.findOneAndUpdate({ userId }, update, options);

  const txOptions = session ? [{ session }] : [];
  const created = await Transaction.create(
    [
      {
        userId,
        type,
        amount,
        balanceAfter: updated.balance,
        ...(giftId ? { giftId } : {}),
        ...(giftName ? { giftName } : {}),
        ...(giftIcon ? { giftIcon } : {}),
        ...(giftImage ? { giftImage } : {}),
        ...(senderId ? { senderId } : {}),
        ...(recipientId ? { recipientId } : {}),
        chatType,
        targetId,
        ...(messageId ? { messageId } : {}),
        status,
        ...(idempotencyKey ? { idempotencyKey } : {}),
        metadata,
      },
    ],
    ...txOptions,
  );
  const txDoc = Array.isArray(created) ? created[0] : created;

  if (emitRealtime) {
    emitWalletSync(
      userId,
      {
        balance: updated.balance,
        availableBalance: updated.balance,
        totalSpent: updated.totalSpent,
        totalReceived: updated.totalReceived,
      },
      txDoc,
    );
  }

  return updated;
};

/**
 * Retrieves paginated coin transactions history with category/status filters.
 */
export const getTransactionHistory = async (userId, query = {}) => {
  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limit = Math.min(50, Math.max(1, parseInt(query.limit, 10) || 20));
  const skip = (page - 1) * limit;

  const filter = { userId };
  const rawType = typeof query.type === "string" ? query.type.trim().toLowerCase() : "";
  if (rawType && rawType !== "all") {
    if (rawType === "credits") {
      filter.type = { $in: CREDIT_TYPES };
    } else if (rawType === "debits" || rawType === "purchases") {
      filter.type = { $in: DEBIT_TYPES };
    } else if (rawType === "gifts") {
      filter.type = { $in: ["gift_sent", "gift_received"] };
    } else if (rawType === "refunds") {
      filter.type = "refund";
    } else {
      filter.type = rawType;
    }
  }

  const rawStatus = typeof query.status === "string" ? query.status.trim().toLowerCase() : "";
  if (rawStatus && rawStatus !== "all") {
    filter.status = rawStatus;
  }

  const [items, total] = await Promise.all([
    Transaction.find(filter)
      .populate("senderId", "fullName username")
      .populate("recipientId", "fullName username")
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    Transaction.countDocuments(filter),
  ]);

  return {
    items: items.map(formatTransaction),
    pagination: {
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
      hasMore: page * limit < total,
    },
  };
};

export const getTransactionById = async (userId, transactionId) => {
  const tx = await Transaction.findOne({ _id: transactionId, userId })
    .populate("senderId", "fullName username")
    .populate("recipientId", "fullName username")
    .lean();
  if (!tx) {
    throw new ApiError(StatusCodes.NOT_FOUND, "Transaction not found.");
  }
  return formatTransaction(tx);
};
