import mongoose from "mongoose";
import { AiUsageCounter, AiUsageLedger } from "../models/ai-usage-ledger.model.js";

export const getIstMonthWindow = (date = new Date()) => {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit" }).formatToParts(date);
  const year = Number(parts.find((x) => x.type === "year").value);
  const month = Number(parts.find((x) => x.type === "month").value);
  const monthKey = `${year}-${String(month).padStart(2, "0")}`;
  const start = new Date(Date.UTC(year, month - 1, 1) - 330 * 60_000);
  const end = new Date(Date.UTC(year, month, 1) - 330 * 60_000);
  return { monthKey, start, end, resetsAt: end };
};

export const estimateTokens = (value) => {
  const text = typeof value === "string" ? value : JSON.stringify(value ?? "");
  const segmenter = typeof Intl.Segmenter === "function" ? new Intl.Segmenter("en", { granularity: "word" }) : null;
  const pieces = segmenter ? [...segmenter.segment(text)].map((part) => ({ text: part.segment, word: part.isWordLike })) : text.match(/[\p{L}\p{N}]+|[^\s\p{L}\p{N}]/gu) || [];
  return Math.max(1, pieces.reduce((count, part) => {
    const piece = typeof part === "string" ? part : part.text;
    if (!piece.trim()) return count;
    if (typeof part === "string" || !part.word) return count + 1;
    const codepoints = [...piece];
    const isIndicOrCjk = codepoints.some((char) => /[\u0900-\u0dff\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/u.test(char));
    return count + Math.max(1, Math.ceil(codepoints.length / (isIndicOrCjk ? 3 : 4)));
  }, 0));
};
export const canReserveUsage = ({ used = 0, estimate = 0, limit = 0 }) => Number(used) + Number(estimate) <= Number(limit);
const defaultLimit = () => Math.max(1, Number(process.env.AI_MONTHLY_TOKEN_LIMIT) || 100000);
const resolveLimit = (user) => {
  const configured = Number(user?.aiTokenLimit || user?.plan?.aiTokenLimit);
  return Number.isFinite(configured) && configured > 0 ? configured : defaultLimit();
};

const ensureCounter = async ({ userId, monthKey, limit }) => {
  try { await AiUsageCounter.updateOne({ userId, month: monthKey }, { $setOnInsert: { userId, month: monthKey, used: 0, limit } }, { upsert: true }); } catch (error) { if (error?.code !== 11000) throw error; }
  await AiUsageCounter.updateOne({ userId, month: monthKey }, { $set: { limit } });
};

export const reserveAiUsage = async ({ user, userId, estimate, endpoint }) => {
  if (!userId) return { local: true, estimate };
  if (mongoose.connection.readyState !== 1) {
    const error = Object.assign(new Error("AI usage accounting is unavailable. Retry when the server database is connected."), { statusCode: 503, errorCode: "AI_USAGE_UNAVAILABLE", isOperational: true });
    throw error;
  }
  const { monthKey, resetsAt } = getIstMonthWindow();
  const limit = resolveLimit(user);
  await ensureCounter({ userId, monthKey, limit });
  const counter = await AiUsageCounter.findOneAndUpdate(
    { userId, month: monthKey, $expr: { $lte: [{ $add: ["$used", estimate] }, limit] } },
    { $inc: { used: estimate } }, { new: true },
  );
  if (!counter) {
    const current = await AiUsageCounter.findOne({ userId, month: monthKey }).lean();
    const error = Object.assign(new Error("Monthly AI token limit reached."), {
      statusCode: 429, errorCode: "QUOTA_EXCEEDED",
      details: { used: Number(current?.used || 0), limit, resetsAt: resetsAt.toISOString() },
      isOperational: true,
    });
    throw error;
  }
  return { userId, monthKey, estimate, endpoint, limit, resetsAt };
};

export const recordUsage = async ({ reservation, userId, feature, endpoint, model, inputTokens, outputTokens, estimated = true, status = "success" }) => {
  if (!reservation || reservation.local || !userId || mongoose.connection.readyState !== 1) return null;
  const input = Math.max(0, Number(inputTokens) || 0);
  const output = Math.max(0, Number(outputTokens) || 0);
  const total = input + output;
  await AiUsageLedger.create({ userId, feature, endpoint, model: model || process.env.GEMINI_MODEL || "unknown", inputTokens: input, outputTokens: output, totalTokens: total, estimated, status });
  await AiUsageCounter.updateOne({ userId, month: reservation.monthKey }, { $inc: { used: total - reservation.estimate } });
  return total;
};

export const releaseAiUsageReservation = async ({ reservation, userId }) => {
  if (!reservation || reservation.local || !userId || mongoose.connection.readyState !== 1) return;
  await AiUsageCounter.updateOne(
    { userId, month: reservation.monthKey },
    [{ $set: { used: { $max: [0, { $subtract: ["$used", Number(reservation.estimate) || 0] }] } } }],
  );
};

export const getTokenUsage = async (userId, user) => {
  const { monthKey, start, end, resetsAt } = getIstMonthWindow();
  const limit = resolveLimit(user);
  const [counter, byFeatureRows, daily, recent] = await Promise.all([
    AiUsageCounter.findOne({ userId, month: monthKey }).lean(),
    AiUsageLedger.aggregate([{ $match: { userId: new mongoose.Types.ObjectId(String(userId)), createdAt: { $gte: start, $lt: end } } }, { $group: { _id: "$feature", tokens: { $sum: "$totalTokens" } } }]),
    AiUsageLedger.aggregate([{ $match: { userId: new mongoose.Types.ObjectId(String(userId)), createdAt: { $gte: start, $lt: end } } }, { $group: { _id: { $dateToString: { date: "$createdAt", format: "%Y-%m-%d", timezone: "Asia/Kolkata" } }, tokens: { $sum: "$totalTokens" } } }, { $sort: { _id: 1 } }]),
    AiUsageLedger.find({ userId, createdAt: { $gte: start, $lt: end } }).select("feature totalTokens createdAt").sort({ createdAt: -1 }).limit(20).lean(),
  ]);
  const byFeature = { text: 0, voice: 0, analysis: 0, search: 0, memory: 0 };
  for (const row of byFeatureRows) if (row._id in byFeature) byFeature[row._id] = row.tokens;
  const used = Number(counter?.used || 0);
  return { used, limit, remaining: Math.max(0, limit - used), percent: limit ? Math.min(100, Math.round(used / limit * 100)) : 0, resetsAt: resetsAt.toISOString(), byFeature, daily: daily.map((d) => ({ date: d._id, tokens: d.tokens })), recent: recent.map((r) => ({ feature: r.feature, tokens: r.totalTokens, createdAt: r.createdAt })), month: monthKey };
};
