import { StatusCodes } from "http-status-codes";
import asyncHandler from "../../../middlewares/asyncHandler.middleware.js";
import ApiResponse from "../../../shared/responses/api-response.js";
import User from "../../users/models/users.model.js";
import Message from "../../messaging/models/message.model.js";
import GroupMessage from "../../groups/models/group-message.model.js";
import Group from "../../groups/models/group.model.js";
import Call from "../../calling/models/call.model.js";
import GroupCall from "../../calling/models/group-call.model.js";
import Report from "../../messaging/models/report.model.js";
import Story from "../../stories/models/story.model.js";
import Notification from "../../notifications/models/notification.model.js";
import AIUsage from "../../ai/models/ai-usage.model.js";
import { recordAuditLog } from "../audit/services/admin-audit.service.js";

const buildDateRange = (daysInput) => {
  const days = Math.min(90, Math.max(1, Number(daysInput) || 14));
  const now = new Date();
  const start = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - (days - 1)),
  );
  const labels = [];
  for (let i = 0; i < days; i += 1) {
    const d = new Date(start.getTime() + i * 24 * 60 * 60 * 1000);
    labels.push(d.toISOString().slice(0, 10));
  }
  return { days, start, now, labels };
};

export const getAnalytics = asyncHandler(async (req, res) => {
  const { days, start, now, labels } = buildDateRange(req.query.days);
  const currentMonth = now.toISOString().slice(0, 7);

  const [
    userTrend,
    dmTrend,
    gmTrend,
    callTrend,
    reportTrend,
    dmTypeSplit,
    e2eeSplit,
    topActiveGroups,
    modBreakdown,
    storyAgg,
    notifAgg,
    aiAgg,
  ] = await Promise.all([
    User.aggregate([
      { $match: { createdAt: { $gte: start } } },
      { $group: { _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } }, count: { $sum: 1 } } },
    ]),
    Message.aggregate([
      { $match: { createdAt: { $gte: start } } },
      { $group: { _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } }, count: { $sum: 1 } } },
    ]),
    GroupMessage.aggregate([
      { $match: { createdAt: { $gte: start } } },
      { $group: { _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } }, count: { $sum: 1 } } },
    ]),
    Call.aggregate([
      { $match: { startedAt: { $gte: start } } },
      { $group: { _id: { $dateToString: { format: "%Y-%m-%d", date: "$startedAt" } }, count: { $sum: 1 } } },
    ]),
    Report.aggregate([
      { $match: { createdAt: { $gte: start } } },
      { $group: { _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } }, count: { $sum: 1 } } },
    ]),
    Message.aggregate([
      { $group: { _id: "$messageType", count: { $sum: 1 } } },
    ]),
    Message.aggregate([
      { $group: { _id: "$isEncrypted", count: { $sum: 1 } } },
    ]),
    Group.aggregate([
      {
        $project: {
          name: 1,
          status: { $ifNull: ["$status", "active"] },
          memberCount: { $size: { $ifNull: ["$members", []] } },
          lastMessageAt: 1,
        },
      },
      { $sort: { memberCount: -1 } },
      { $limit: 10 },
    ]),
    Report.aggregate([
      { $group: { _id: { reason: "$reason", status: "$status" }, count: { $sum: 1 } } },
    ]),
    Story.aggregate([
      { $match: { expiresAt: { $gt: now } } },
      {
        $group: {
          _id: "$mediaType",
          count: { $sum: 1 },
          totalViews: { $sum: { $size: { $ifNull: ["$viewers", []] } } },
        },
      },
    ]),
    Notification.aggregate([
      {
        $group: {
          _id: "$isRead",
          count: { $sum: 1 },
        },
      },
    ]),
    AIUsage.aggregate([
      { $match: { month: currentMonth } },
      {
        $group: {
          _id: null,
          textRequests: { $sum: "$textRequests" },
          imageGenerations: { $sum: "$imageGenerations" },
          voiceMinutes: { $sum: "$voiceMinutes" },
          analysisRequests: { $sum: "$analysisRequests" },
        },
      },
    ]),
  ]);

  const toMap = (rows) => new Map(rows.map((r) => [r._id, r.count]));
  const uMap = toMap(userTrend);
  const dMap = toMap(dmTrend);
  const gMap = toMap(gmTrend);
  const cMap = toMap(callTrend);
  const rMap = toMap(reportTrend);

  const timeline = labels.map((date) => ({
    date,
    registrations: uMap.get(date) || 0,
    directMessages: dMap.get(date) || 0,
    groupMessages: gMap.get(date) || 0,
    calls: cMap.get(date) || 0,
    reports: rMap.get(date) || 0,
  }));

  const readCounts = Object.fromEntries(notifAgg.map((n) => [String(Boolean(n._id)), n.count]));

  return new ApiResponse(
    StatusCodes.OK,
    {
      rangeDays: days,
      timeline,
      distributions: {
        messageTypes: dmTypeSplit.map((m) => ({ type: m._id || "text", count: m.count })),
        e2eeSplit: e2eeSplit.map((e) => ({ encrypted: Boolean(e._id), count: e.count })),
        moderationBreakdown: modBreakdown.map((m) => ({
          reason: m._id.reason,
          status: m._id.status,
          count: m.count,
        })),
        storyEngagement24h: storyAgg.map((s) => ({
          mediaType: s._id,
          count: s.count,
          totalViews: s.totalViews,
        })),
        notifications: {
          read: readCounts.true || 0,
          unread: readCounts.false || 0,
        },
        aiMonthlyUsage: aiAgg[0] || {
          textRequests: 0,
          imageGenerations: 0,
          voiceMinutes: 0,
          analysisRequests: 0,
        },
      },
      topGroups: topActiveGroups,
      dataAvailability: {
        storiesWindowHours: 24,
        communitiesSupported: false,
        aiCostsTracked: false,
      },
    },
    "Platform analytics retrieved.",
  ).send(res);
});

export const exportAnalyticsCsv = asyncHandler(async (req, res) => {
  const { days, start, labels } = buildDateRange(req.query.days);

  const [userTrend, dmTrend, gmTrend, callTrend, reportTrend] = await Promise.all([
    User.aggregate([
      { $match: { createdAt: { $gte: start } } },
      { $group: { _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } }, count: { $sum: 1 } } },
    ]),
    Message.aggregate([
      { $match: { createdAt: { $gte: start } } },
      { $group: { _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } }, count: { $sum: 1 } } },
    ]),
    GroupMessage.aggregate([
      { $match: { createdAt: { $gte: start } } },
      { $group: { _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } }, count: { $sum: 1 } } },
    ]),
    Call.aggregate([
      { $match: { startedAt: { $gte: start } } },
      { $group: { _id: { $dateToString: { format: "%Y-%m-%d", date: "$startedAt" } }, count: { $sum: 1 } } },
    ]),
    Report.aggregate([
      { $match: { createdAt: { $gte: start } } },
      { $group: { _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } }, count: { $sum: 1 } } },
    ]),
  ]);

  const toMap = (rows) => new Map(rows.map((r) => [r._id, r.count]));
  const uMap = toMap(userTrend);
  const dMap = toMap(dmTrend);
  const gMap = toMap(gmTrend);
  const cMap = toMap(callTrend);
  const rMap = toMap(reportTrend);

  const header = "date,registrations,direct_messages,group_messages,calls,reports";
  const rows = labels.map((d) =>
    [d, uMap.get(d) || 0, dMap.get(d) || 0, gMap.get(d) || 0, cMap.get(d) || 0, rMap.get(d) || 0].join(","),
  );
  const csv = [header, ...rows].join("\n");

  await recordAuditLog({
    req,
    action: "data.export",
    targetType: "analytics",
    targetId: `csv-${days}d`,
    reason: `Exported ${days}-day analytics CSV`,
    metadata: { days, rows: rows.length },
  });

  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="chatty-analytics-${days}d.csv"`);
  return res.status(StatusCodes.OK).send(csv);
});
