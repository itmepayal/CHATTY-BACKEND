import Wallet from "../models/wallet.model.js";
import Transaction from "../models/transaction.model.js";
import ApiError from "../../../shared/errors/api-error.js";
import { StatusCodes } from "http-status-codes";
import { io } from "../../../infrastructure/socket/socket.js";

const DAILY_BONUS_AMOUNT = 100;
const DAILY_BONUS_COOLDOWN_MS = 24 * 60 * 60 * 1000; // 24 hours
const CREDIT_TYPES = ["gift_received", "bonus", "admin_credit", "refund"];
const DEBIT_TYPES = ["gift_sent"];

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
 * Retrieves the user's wallet or initializes it with starter balance (500 coins).
 */
export const getOrCreateWallet = async (userId) => {
  let wallet = await Wallet.findOne({ userId });
  if (!wallet) {
    try {
      wallet = await Wallet.create({
        userId,
        balance: 500, // Starter bonus
      });
      // Record initial bonus transaction
      await Transaction.create({
        userId,
        type: "bonus",
        amount: 500,
        balanceAfter: 500,
        metadata: { reason: "Welcome starter gift coins" },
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

  // Calculate daily bonus availability
  const now = Date.now();
  const lastClaim = wallet.lastDailyBonusClaim
    ? new Date(wallet.lastDailyBonusClaim).getTime()
    : 0;
  const canClaimDailyBonus = now - lastClaim >= DAILY_BONUS_COOLDOWN_MS;
  const nextClaimAvailableAt = canClaimDailyBonus
    ? null
    : new Date(lastClaim + DAILY_BONUS_COOLDOWN_MS).toISOString();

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
    nextClaimAvailableAt,
    lastDailyBonusClaim: wallet.lastDailyBonusClaim,
    updatedAt: wallet.updatedAt,
  };
};

/**
 * Claims free daily bonus coins (100 coins once per 24 hours) atomically.
 */
export const claimDailyBonus = async (userId) => {
  await getOrCreateWallet(userId);

  const nowDate = new Date();
  const cutoffDate = new Date(nowDate.getTime() - DAILY_BONUS_COOLDOWN_MS);

  const updated = await Wallet.findOneAndUpdate(
    {
      userId,
      $or: [
        { lastDailyBonusClaim: null },
        { lastDailyBonusClaim: { $lte: cutoffDate } },
      ],
    },
    {
      $inc: { balance: DAILY_BONUS_AMOUNT },
      $set: { lastDailyBonusClaim: nowDate },
    },
    { new: true },
  );

  if (!updated) {
    const current = await Wallet.findOne({ userId }).lean();
    const lastClaim = current?.lastDailyBonusClaim
      ? new Date(current.lastDailyBonusClaim).getTime()
      : Date.now();
    const hoursLeft = Math.max(
      1,
      Math.ceil((DAILY_BONUS_COOLDOWN_MS - (Date.now() - lastClaim)) / (1000 * 60 * 60)),
    );
    throw new ApiError(
      StatusCodes.TOO_MANY_REQUESTS,
      `Daily bonus already claimed. Please return in ${hoursLeft} hour(s).`,
    );
  }

  const tx = await Transaction.create({
    userId,
    type: "bonus",
    amount: DAILY_BONUS_AMOUNT,
    balanceAfter: updated.balance,
    status: "completed",
    metadata: { reason: "Daily login bonus" },
  });

  const nextClaimAvailableAt = new Date(
    nowDate.getTime() + DAILY_BONUS_COOLDOWN_MS,
  ).toISOString();

  emitWalletSync(
    userId,
    {
      balance: updated.balance,
      availableBalance: updated.balance,
      totalSpent: updated.totalSpent,
      totalReceived: updated.totalReceived,
    },
    tx,
  );

  return {
    message: `Claimed +${DAILY_BONUS_AMOUNT} free coins!`,
    claimedAmount: DAILY_BONUS_AMOUNT,
    balance: updated.balance,
    availableBalance: updated.balance,
    currency: "Coins",
    canClaimDailyBonus: false,
    nextClaimAvailableAt,
    transaction: formatTransaction(tx),
  };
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
  session,
}) => {
  if (amount <= 0) return await getOrCreateWallet(userId);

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
