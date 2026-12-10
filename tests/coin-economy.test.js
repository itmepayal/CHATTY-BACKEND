import { test } from "node:test";
import assert from "node:assert/strict";
import { setupTestEnvironment, teardownTestEnvironment } from "./test-env.js";
import { createAndLoginUsers } from "./auth-helper.js";

test("coin economy rewards are idempotent and check-ins are concurrency safe", async () => {
  const { app, port } = await setupTestEnvironment();
  try {
    const { alice } = await createAndLoginUsers(app, port);
    const userId = alice.user._id;
    const economy = await import("../src/modules/gifts/services/coin-economy.service.js");
    const { awardDailyLogin } = economy;
    const { claimDailyCheckIn, deductCoins } = await import("../src/modules/gifts/services/wallet.service.js");
    const Wallet = (await import("../src/modules/gifts/models/wallet.model.js")).default;
    const Transaction = (await import("../src/modules/gifts/models/transaction.model.js")).default;

    await Promise.all([awardDailyLogin(userId), awardDailyLogin(userId)]);
    const loginClaims = await Transaction.countDocuments({ userId, type: "daily_login" });
    assert.equal(loginClaims, 1, "a repeated login on the same UTC day must create one credit");

    const yesterday = new Date();
    yesterday.setUTCDate(yesterday.getUTCDate() - 1);
    const wallet = await Wallet.findOne({ userId });
    const beforeCheckIn = wallet.balance;
    await Wallet.updateOne({ _id: wallet._id }, { $set: { lastDailyCheckInAt: yesterday, lastDailyBonusClaim: yesterday, dailyCheckInStreak: 2 } });
    const results = await Promise.allSettled([claimDailyCheckIn(userId), claimDailyCheckIn(userId)]);
    assert.ok(results.filter((item) => item.status === "fulfilled").length >= 1, "one concurrent check-in request must succeed");
    const refreshed = await Wallet.findOne({ userId });
    assert.equal(refreshed.dailyCheckInStreak, 3, "consecutive check-in streak advances by one");
    assert.equal(refreshed.balance, beforeCheckIn + 50, "duplicate requests must not duplicate the coin credit");
    const checkInTransactions = await Transaction.countDocuments({ userId, type: "daily_checkin" });
    assert.equal(checkInTransactions, 1, "a concurrent check-in must create one ledger entry");

    const referralCode = await economy.ensureReferralCode(userId);
    assert.equal(await economy.attachReferral({ inviterCode: referralCode, inviteeId: userId }), null, "self-referrals must be rejected");

    const campaign = await economy.createCampaign({ slug: "test-coins", title: "Test Coins", description: "Integration test reward", rewardAmount: 20, startsAt: new Date(Date.now() - 1000), endsAt: new Date(Date.now() + 60000), maxClaims: 1, minAccountAgeDays: 0, enabled: true }, userId);
    await economy.claimCampaign(userId, campaign._id);
    await assert.rejects(() => economy.claimCampaign(userId, campaign._id), /already claimed/i, "campaign claims must be idempotently limited to one per user");

    await Wallet.updateOne({ userId }, { $set: { balance: 100, totalSpent: 0 } });
    const spends = await Promise.allSettled([deductCoins({ userId, amount: 80 }), deductCoins({ userId, amount: 80 })]);
    assert.equal(spends.filter((item) => item.status === "fulfilled").length, 1, "concurrent purchases cannot overdraw the wallet");
    assert.equal((await Wallet.findOne({ userId })).balance, 20, "failed concurrent spending must preserve the remaining balance");
  } finally {
    await teardownTestEnvironment();
  }
});
