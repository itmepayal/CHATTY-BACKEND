import User from "../../users/models/users.model.js";
import Session from "../../auth/models/session.model.js";
import Message from "../../messaging/models/message.model.js";
import GroupMessage from "../../groups/models/group-message.model.js";
import Group from "../../groups/models/group.model.js";
import Call from "../../calling/models/call.model.js";
import GroupCall from "../../calling/models/group-call.model.js";
import CallTelemetry from "../../calling/models/call-telemetry.model.js";
import Story from "../../stories/models/story.model.js";
import Notification from "../../notifications/models/notification.model.js";
import Report from "../../messaging/models/report.model.js";
import AIUsage from "../../ai/models/ai-usage.model.js";
import { AIRequestLog } from "../../ai/models/ai-request-log.model.js";
import { AIModerationReport } from "../../ai/models/ai-moderation-report.model.js";
import AdminAuditLog from "../audit/models/admin-audit-log.model.js";
import SecurityEvent from "../security/models/security-event.model.js";
import { onlineUsers } from "../../../infrastructure/socket/socket.js";
import { getActiveCallsSnapshot } from "../../calling/signaling/callSignaling.js";
import { getActiveGroupCallsSnapshot } from "../../calling/signaling/groupCallSignaling.js";
import ApiError from "../../../shared/errors/api-error.js";
import { StatusCodes } from "http-status-codes";

const MAX_RANGE_DAYS = 365;
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const CSV_FORMULA_PREFIX_RE = /^[=+\-@\t\r]/;

export const escapeCsvCell = (value) => {
  let str = value === null || value === undefined ? "" : String(value);
  if (CSV_FORMULA_PREFIX_RE.test(str)) {
    str = `'${str}`;
  }
  return `"${str.replace(/"/g, '""')}"`;
};

const toUtcDayStart = (date) =>
  new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));

const toUtcDayEnd = (date) =>
  new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(), 23, 59, 59, 999));

const formatUtcDate = (date) => date.toISOString().slice(0, 10);

const calcDeltaPct = (current, previous) => {
  if (current === null || previous === null || previous === undefined) return null;
  if (previous === 0) return current > 0 ? null : 0;
  return Number((((current - previous) / previous) * 100).toFixed(1));
};

export const parseAnalyticsDateRange = (query = {}) => {
  const now = new Date();
  const todayStart = toUtcDayStart(now);
  const presetRaw = String(query.preset || query.range || "").trim().toLowerCase();

  let start;
  let end = now;
  let preset = presetRaw || "14d";

  if (query.startDate && query.endDate) {
    const parsedStart = new Date(String(query.startDate));
    const parsedEnd = new Date(String(query.endDate));
    if (Number.isNaN(parsedStart.getTime()) || Number.isNaN(parsedEnd.getTime())) {
      throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid custom startDate or endDate.");
    }
    start = toUtcDayStart(parsedStart);
    end = toUtcDayEnd(parsedEnd);
    if (end < start) {
      throw new ApiError(StatusCodes.BAD_REQUEST, "endDate must be on or after startDate.");
    }
    preset = "custom";
  } else if (preset === "today") {
    start = todayStart;
    end = now;
  } else if (preset === "this_month") {
    start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    end = now;
  } else if (preset === "previous_month") {
    start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
    end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 0, 23, 59, 59, 999));
  } else {
    const daysNum =
      preset === "7d"
        ? 7
        : preset === "14d"
          ? 14
          : preset === "30d"
            ? 30
            : preset === "90d"
              ? 90
              : Math.min(MAX_RANGE_DAYS, Math.max(1, Number(query.days) || 14));
    preset = `${daysNum}d`;
    start = new Date(todayStart.getTime() - (daysNum - 1) * MS_PER_DAY);
    end = now;
  }

  const totalDays = Math.min(
    MAX_RANGE_DAYS,
    Math.max(1, Math.floor((toUtcDayStart(end).getTime() - toUtcDayStart(start).getTime()) / MS_PER_DAY) + 1),
  );
  if (totalDays > MAX_RANGE_DAYS) {
    throw new ApiError(StatusCodes.BAD_REQUEST, `Date range cannot exceed ${MAX_RANGE_DAYS} days.`);
  }

  const labels = [];
  const startDay = toUtcDayStart(start);
  for (let i = 0; i < totalDays; i += 1) {
    labels.push(formatUtcDate(new Date(startDay.getTime() + i * MS_PER_DAY)));
  }

  const spanMs = Math.max(MS_PER_DAY, end.getTime() - start.getTime());
  const prevEnd = new Date(start.getTime() - 1);
  const prevStart = new Date(start.getTime() - spanMs);

  return {
    preset,
    days: totalDays,
    start,
    end,
    prevStart,
    prevEnd,
    labels,
    now,
    timezone: "UTC",
  };
};

const toMap = (rows, keyField = "_id", valField = "count") =>
  new Map((rows || []).map((r) => [String(r[keyField]), Number(r[valField] || 0)]));

export const getPlatformAnalytics = async ({ query = {}, permissions = [] } = {}) => {
  const permSet = new Set(Array.isArray(permissions) ? permissions : []);
  const canUsers = permSet.has("users.read") || permSet.has("analytics.read");
  const canGroups = permSet.has("groups.read") || permSet.has("analytics.read");
  const canCalls = permSet.has("calls.read") || permSet.has("analytics.read");
  const canReports = permSet.has("reports.read") || permSet.has("analytics.read");
  const canStories = permSet.has("stories.read") || permSet.has("analytics.read");
  const canNotifications = permSet.has("notifications.read") || permSet.has("analytics.read");
  const canAi =
    permSet.has("ai.analytics.read") ||
    permSet.has("ai.quotas.read") ||
    permSet.has("analytics.read");
  const canSecurity =
    permSet.has("security.read") ||
    permSet.has("security.manage") ||
    permSet.has("audit.read") ||
    permSet.has("analytics.read");
  const canSessions = permSet.has("sessions.read") || permSet.has("analytics.read");

  const range = parseAnalyticsDateRange(query);
  const { start, end, prevStart, prevEnd, labels, now } = range;
  const startOfToday = toUtcDayStart(now);
  const last30d = new Date(now.getTime() - 30 * MS_PER_DAY);
  const currentMonth = now.toISOString().slice(0, 7);
  const nonDeletedGroupFilter = { status: { $ne: "deleted" } };

  const [
    totalUsers,
    activeUsers,
    dauUsers,
    mauUsers,
    newUsersInRange,
    newUsersPrevRange,
    userTrend,
    prevUserTrend,
    dauTrend,
    totalDirectMessages,
    totalGroupMessages,
    dmInRange,
    gmInRange,
    dmPrevInRange,
    gmPrevInRange,
    dmTrend,
    gmTrend,
    e2eeDmCount,
    e2eeGmCount,
    dmTypeAgg,
    totalGroups,
    activeGroups,
    topGroupsRaw,
    directCallsInRange,
    groupCallsInRange,
    directCallsPrev,
    groupCallsPrev,
    directCallsTrend,
    groupCallsTrend,
    directCallsByStatus,
    groupCallsByStatus,
    directCallsByType,
    groupCallsByType,
    directDurationAgg,
    groupDurationAgg,
    telemetryAgg,
    activeStoriesCount,
    storyTrend,
    notifTotalsAgg,
    aiMonthlyAgg,
    aiLogsInRangeAgg,
    aiLogsPrevAgg,
    aiTrendAgg,
    aiTokenCheck,
    pendingReportsCount,
    reportsInRange,
    aiFlaggedInRange,
    reportTrend,
    modBreakdown,
    securityEventsInRange,
    criticalSecurityInRange,
    securityTrend,
    adminActionsInRange,
    auditTrend,
    activeSessionsCount,
    revokedSessionsCount,
    sessionTrend,
    dmHeatmapAgg,
    gmHeatmapAgg,
    cohortUsers,
  ] = await Promise.all([
    canUsers ? User.countDocuments({}) : null,
    canUsers ? User.countDocuments({ status: "active" }) : null,
    canUsers
      ? User.countDocuments({
          $or: [{ lastSeen: { $gte: startOfToday } }, { lastLoginAt: { $gte: startOfToday } }],
        })
      : null,
    canUsers
      ? User.countDocuments({
          $or: [{ lastSeen: { $gte: last30d } }, { lastLoginAt: { $gte: last30d } }],
        })
      : null,
    canUsers ? User.countDocuments({ createdAt: { $gte: start, $lte: end } }) : null,
    canUsers ? User.countDocuments({ createdAt: { $gte: prevStart, $lte: prevEnd } }) : null,
    canUsers
      ? User.aggregate([
          { $match: { createdAt: { $gte: start, $lte: end } } },
          { $group: { _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } }, count: { $sum: 1 } } },
        ])
      : [],
    canUsers
      ? User.aggregate([
          { $match: { createdAt: { $gte: prevStart, $lte: prevEnd } } },
          { $group: { _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } }, count: { $sum: 1 } } },
        ])
      : [],
    canUsers
      ? User.aggregate([
          { $match: { lastSeen: { $gte: start, $lte: end } } },
          { $group: { _id: { $dateToString: { format: "%Y-%m-%d", date: "$lastSeen" } }, count: { $sum: 1 } } },
        ])
      : [],
    Message.countDocuments({}),
    GroupMessage.countDocuments({}),
    Message.countDocuments({ createdAt: { $gte: start, $lte: end } }),
    GroupMessage.countDocuments({ createdAt: { $gte: start, $lte: end } }),
    Message.countDocuments({ createdAt: { $gte: prevStart, $lte: prevEnd } }),
    GroupMessage.countDocuments({ createdAt: { $gte: prevStart, $lte: prevEnd } }),
    Message.aggregate([
      { $match: { createdAt: { $gte: start, $lte: end } } },
      { $group: { _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } }, count: { $sum: 1 } } },
    ]),
    GroupMessage.aggregate([
      { $match: { createdAt: { $gte: start, $lte: end } } },
      { $group: { _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } }, count: { $sum: 1 } } },
    ]),
    Message.countDocuments({ $or: [{ e2ee: true }, { isEncrypted: true }] }),
    GroupMessage.countDocuments({ $or: [{ e2ee: true }, { isEncrypted: true }] }),
    Message.aggregate([
      { $match: { createdAt: { $gte: start, $lte: end } } },
      {
        $project: {
          kind: {
            $cond: [
              { $ifNull: ["$image.url", false] },
              "image",
              {
                $cond: [
                  { $ifNull: ["$video.url", false] },
                  "video",
                  {
                    $cond: [
                      { $ifNull: ["$audio.url", false] },
                      "audio",
                      {
                        $cond: [
                          { $ifNull: ["$file.url", false] },
                          "file",
                          {
                            $cond: [
                              { $ifNull: ["$poll.question", false] },
                              "poll",
                              { $cond: [{ $ifNull: ["$gift.name", false] }, "gift", "text"] },
                            ],
                          },
                        ],
                      },
                    ],
                  },
                ],
              },
            ],
          },
        },
      },
      { $group: { _id: "$kind", count: { $sum: 1 } } },
    ]),
    canGroups ? Group.countDocuments(nonDeletedGroupFilter) : null,
    canGroups ? Group.countDocuments({ status: "active" }) : null,
    canGroups
      ? Group.aggregate([
          { $match: nonDeletedGroupFilter },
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
        ])
      : [],
    canCalls ? Call.countDocuments({ startedAt: { $gte: start, $lte: end } }) : null,
    canCalls ? GroupCall.countDocuments({ startedAt: { $gte: start, $lte: end } }) : null,
    canCalls ? Call.countDocuments({ startedAt: { $gte: prevStart, $lte: prevEnd } }) : null,
    canCalls ? GroupCall.countDocuments({ startedAt: { $gte: prevStart, $lte: prevEnd } }) : null,
    canCalls
      ? Call.aggregate([
          { $match: { startedAt: { $gte: start, $lte: end } } },
          {
            $group: {
              _id: {
                date: { $dateToString: { format: "%Y-%m-%d", date: "$startedAt" } },
                type: "$type",
              },
              count: { $sum: 1 },
            },
          },
        ])
      : [],
    canCalls
      ? GroupCall.aggregate([
          { $match: { startedAt: { $gte: start, $lte: end } } },
          { $group: { _id: { $dateToString: { format: "%Y-%m-%d", date: "$startedAt" } }, count: { $sum: 1 } } },
        ])
      : [],
    canCalls
      ? Call.aggregate([
          { $match: { startedAt: { $gte: start, $lte: end } } },
          { $group: { _id: "$status", count: { $sum: 1 } } },
        ])
      : [],
    canCalls
      ? GroupCall.aggregate([
          { $match: { startedAt: { $gte: start, $lte: end } } },
          { $group: { _id: "$status", count: { $sum: 1 } } },
        ])
      : [],
    canCalls
      ? Call.aggregate([
          { $match: { startedAt: { $gte: start, $lte: end } } },
          { $group: { _id: "$type", count: { $sum: 1 } } },
        ])
      : [],
    canCalls
      ? GroupCall.aggregate([
          { $match: { startedAt: { $gte: start, $lte: end } } },
          { $group: { _id: "$type", count: { $sum: 1 } } },
        ])
      : [],
    canCalls
      ? Call.aggregate([
          { $match: { startedAt: { $gte: start, $lte: end }, status: "completed", duration: { $gt: 0 } } },
          { $group: { _id: null, avg: { $avg: "$duration" }, count: { $sum: 1 } } },
        ])
      : [],
    canCalls
      ? GroupCall.aggregate([
          { $match: { startedAt: { $gte: start, $lte: end }, status: "completed", duration: { $gt: 0 } } },
          { $group: { _id: null, avg: { $avg: "$duration" }, count: { $sum: 1 } } },
        ])
      : [],
    canCalls
      ? CallTelemetry.aggregate([
          { $match: { sampledAt: { $gte: start, $lte: end } } },
          {
            $group: {
              _id: null,
              avgPacketLoss: { $avg: "$packetLossPercent" },
              avgRtt: { $avg: "$rttMs" },
              avgJitter: { $avg: "$jitterMs" },
              samples: { $sum: 1 },
            },
          },
        ])
      : [],
    canStories ? Story.countDocuments({ expiresAt: { $gt: now } }) : null,
    canStories
      ? Story.aggregate([
          { $match: { createdAt: { $gte: start, $lte: end } } },
          {
            $group: {
              _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } },
              storiesCreated: { $sum: 1 },
              storyViews: { $sum: { $size: { $ifNull: ["$views", []] } } },
            },
          },
        ])
      : [],
    canNotifications
      ? Notification.aggregate([
          { $match: { createdAt: { $gte: start, $lte: end } } },
          { $group: { _id: "$isRead", count: { $sum: 1 } } },
        ])
      : [],
    canAi
      ? AIUsage.aggregate([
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
        ])
      : [],
    canAi
      ? AIRequestLog.aggregate([
          { $match: { createdAt: { $gte: start, $lte: end } } },
          {
            $group: {
              _id: null,
              total: { $sum: 1 },
              success: { $sum: { $cond: [{ $eq: ["$status", "success"] }, 1, 0] } },
              failed: { $sum: { $cond: [{ $in: ["$status", ["error", "blocked", "rate_limited"]] }, 1, 0] } },
              inputTokens: { $sum: { $ifNull: ["$inputTokens", 0] } },
              outputTokens: { $sum: { $ifNull: ["$outputTokens", 0] } },
              totalTokens: { $sum: { $ifNull: ["$totalTokens", 0] } },
            },
          },
        ])
      : [],
    canAi ? AIRequestLog.countDocuments({ createdAt: { $gte: prevStart, $lte: prevEnd } }) : null,
    canAi
      ? AIRequestLog.aggregate([
          { $match: { createdAt: { $gte: start, $lte: end } } },
          {
            $group: {
              _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } },
              totalRequests: { $sum: 1 },
              successfulRequests: { $sum: { $cond: [{ $eq: ["$status", "success"] }, 1, 0] } },
              failedRequests: { $sum: { $cond: [{ $in: ["$status", ["error", "blocked", "rate_limited"]] }, 1, 0] } },
              totalTokens: { $sum: { $ifNull: ["$totalTokens", 0] } },
            },
          },
        ])
      : [],
    canAi ? AIRequestLog.countDocuments({ createdAt: { $gte: start, $lte: end }, totalTokens: { $ne: null } }) : 0,
    canReports ? Report.countDocuments({ status: { $in: ["pending", "under_review"] } }) : null,
    canReports ? Report.countDocuments({ createdAt: { $gte: start, $lte: end } }) : null,
    canReports ? AIModerationReport.countDocuments({ createdAt: { $gte: start, $lte: end }, status: "flagged" }) : null,
    canReports
      ? Report.aggregate([
          { $match: { createdAt: { $gte: start, $lte: end } } },
          { $group: { _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } }, count: { $sum: 1 } } },
        ])
      : [],
    canReports
      ? Report.aggregate([
          { $match: { createdAt: { $gte: start, $lte: end } } },
          { $group: { _id: { reason: "$reason", status: "$status" }, count: { $sum: 1 } } },
        ])
      : [],
    canSecurity ? SecurityEvent.countDocuments({ createdAt: { $gte: start, $lte: end } }) : null,
    canSecurity ? SecurityEvent.countDocuments({ createdAt: { $gte: start, $lte: end }, severity: { $in: ["high", "critical"] } }) : null,
    canSecurity
      ? SecurityEvent.aggregate([
          { $match: { createdAt: { $gte: start, $lte: end } } },
          { $group: { _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } }, count: { $sum: 1 } } },
        ])
      : [],
    canSecurity ? AdminAuditLog.countDocuments({ createdAt: { $gte: start, $lte: end } }) : null,
    canSecurity
      ? AdminAuditLog.aggregate([
          { $match: { createdAt: { $gte: start, $lte: end } } },
          { $group: { _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } }, count: { $sum: 1 } } },
        ])
      : [],
    canSessions ? Session.countDocuments({ revoked: false, expiresAt: { $gt: now } }) : null,
    canSessions ? Session.countDocuments({ revoked: true }) : null,
    canSessions
      ? Session.aggregate([
          { $match: { createdAt: { $gte: start, $lte: end } } },
          { $group: { _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } }, count: { $sum: 1 } } },
        ])
      : [],
    Message.aggregate([
      { $match: { createdAt: { $gte: start, $lte: end } } },
      {
        $group: {
          _id: { dow: { $dayOfWeek: "$createdAt" }, hour: { $hour: "$createdAt" } },
          count: { $sum: 1 },
        },
      },
    ]),
    GroupMessage.aggregate([
      { $match: { createdAt: { $gte: start, $lte: end } } },
      {
        $group: {
          _id: { dow: { $dayOfWeek: "$createdAt" }, hour: { $hour: "$createdAt" } },
          count: { $sum: 1 },
        },
      },
    ]),
    canUsers
      ? User.find({ createdAt: { $gte: new Date(now.getTime() - 42 * MS_PER_DAY) } })
          .select("createdAt lastSeen lastLoginAt")
          .lean()
      : [],
  ]);

  // Enrich Top Groups with message activity in range
  const topGroupIds = (topGroupsRaw || []).map((g) => g._id);
  const topGroupMsgsAgg =
    canGroups && topGroupIds.length > 0
      ? await GroupMessage.aggregate([
          { $match: { groupId: { $in: topGroupIds }, createdAt: { $gte: start, $lte: end } } },
          { $group: { _id: "$groupId", messageCount: { $sum: 1 } } },
        ])
      : [];
  const groupMsgMap = new Map(topGroupMsgsAgg.map((r) => [String(r._id), r.messageCount]));
  const topGroups = (topGroupsRaw || []).map((g) => {
    const messageCount = groupMsgMap.get(String(g._id)) || 0;
    return {
      ...g,
      messageCount,
      engagementScore: g.memberCount + messageCount,
    };
  });

  // Maps for daily series
  const uMap = toMap(userTrend);
  const prevUMap = toMap(prevUserTrend);
  const dauMap = toMap(dauTrend);
  const dmMap = toMap(dmTrend);
  const gmMap = toMap(gmTrend);
  const rMap = toMap(reportTrend);
  const secMap = toMap(securityTrend);
  const audMap = toMap(auditTrend);
  const sessMap = toMap(sessionTrend);
  const storyMap = new Map((storyTrend || []).map((s) => [s._id, s]));
  const aiTrendMap = new Map((aiTrendAgg || []).map((a) => [a._id, a]));
  const gcTrendMap = toMap(groupCallsTrend);
  const dcTrendMap = new Map();
  for (const row of directCallsTrend || []) {
    const dt = row._id?.date;
    const tp = row._id?.type;
    if (!dt) continue;
    const entry = dcTrendMap.get(dt) || { audio: 0, video: 0 };
    if (tp === "video") entry.video += row.count;
    else entry.audio += row.count;
    dcTrendMap.set(dt, entry);
  }

  const prevLabels = labels.map((_, idx) =>
    formatUtcDate(new Date(toUtcDayStart(prevStart).getTime() + idx * MS_PER_DAY)),
  );

  // Totals & Distributions
  const messagesInRange = (dmInRange || 0) + (gmInRange || 0);
  const prevMessagesInRange = (dmPrevInRange || 0) + (gmPrevInRange || 0);
  const totalAllMessages = (totalDirectMessages || 0) + (totalGroupMessages || 0);
  const e2eeTotal = (e2eeDmCount || 0) + (e2eeGmCount || 0);

  const dmPct = messagesInRange > 0 ? Number((((dmInRange || 0) / messagesInRange) * 100).toFixed(1)) : 0;
  const gmPct = messagesInRange > 0 ? Number((((gmInRange || 0) / messagesInRange) * 100).toFixed(1)) : 0;

  const dcStatusMap = toMap(directCallsByStatus);
  const gcStatusMap = toMap(groupCallsByStatus);
  const dcTypeMap = toMap(directCallsByType);
  const totalCallsRange = (directCallsInRange || 0) + (groupCallsInRange || 0);
  const prevCallsRange = (directCallsPrev || 0) + (groupCallsPrev || 0);
  const completedCalls = (dcStatusMap.get("completed") || 0) + (gcStatusMap.get("completed") || 0);
  const failedCalls = (dcStatusMap.get("failed") || 0) + (gcStatusMap.get("failed") || 0);
  const missedCalls =
    (dcStatusMap.get("missed") || 0) +
    (dcStatusMap.get("rejected") || 0) +
    (dcStatusMap.get("cancelled") || 0) +
    (gcStatusMap.get("missed") || 0);
  const dDur = directDurationAgg[0] || { avg: 0, count: 0 };
  const gDur = groupDurationAgg[0] || { avg: 0, count: 0 };
  const totalDurCount = (dDur.count || 0) + (gDur.count || 0);
  const avgCallDurationSec =
    totalDurCount > 0
      ? Math.round(((dDur.avg || 0) * (dDur.count || 0) + (gDur.avg || 0) * (gDur.count || 0)) / totalDurCount)
      : 0;

  const notifMap = new Map((notifTotalsAgg || []).map((n) => [Boolean(n._id), n.count]));
  const notifRead = notifMap.get(true) || 0;
  const notifUnread = notifMap.get(false) || 0;
  const notifTotal = notifRead + notifUnread;

  const aiLogTotals = aiLogsInRangeAgg[0] || {
    total: 0,
    success: 0,
    failed: 0,
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
  };
  const aiTokensTracked = Number(aiTokenCheck || 0) > 0;

  const tel = telemetryAgg[0] || null;
  const webRtcTelemetryTracked = Boolean(tel && tel.samples > 0);

  // Activity 7x24 Heatmap (Sun=0 .. Sat=6)
  const matrix = Array.from({ length: 7 }, () => Array(24).fill(0));
  let maxHeatmap = 0;
  let totalHeatmapEvents = 0;
  for (const row of [...(dmHeatmapAgg || []), ...(gmHeatmapAgg || [])]) {
    const dowIdx = (row._id?.dow || 1) - 1; // MongoDB $dayOfWeek is 1..7
    const hr = row._id?.hour ?? 0;
    if (dowIdx >= 0 && dowIdx < 7 && hr >= 0 && hr < 24) {
      matrix[dowIdx][hr] += row.count;
      totalHeatmapEvents += row.count;
      if (matrix[dowIdx][hr] > maxHeatmap) maxHeatmap = matrix[dowIdx][hr];
    }
  }

  // Cohort Retention (Weekly cohorts over last 4 weeks where cohort age >= 1/7/30 days)
  const cohortBuckets = new Map();
  for (const u of cohortUsers || []) {
    const created = new Date(u.createdAt);
    const weekStart = toUtcDayStart(new Date(created.getTime() - created.getUTCDay() * MS_PER_DAY));
    const key = formatUtcDate(weekStart);
    if (!cohortBuckets.has(key)) cohortBuckets.set(key, []);
    cohortBuckets.get(key).push(u);
  }
  const retentionCohorts = Array.from(cohortBuckets.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .slice(-5)
    .map(([cohortWeek, users]) => {
      const cohortStartMs = new Date(`${cohortWeek}T00:00:00.000Z`).getTime();
      const ageDays = Math.floor((now.getTime() - cohortStartMs) / MS_PER_DAY);
      const calcPct = (minDays) => {
        if (ageDays < minDays || users.length === 0) return null;
        const retained = users.filter((u) => {
          const last = u.lastSeen || u.lastLoginAt || u.createdAt;
          return new Date(last).getTime() - new Date(u.createdAt).getTime() >= minDays * MS_PER_DAY;
        }).length;
        return Number(((retained / users.length) * 100).toFixed(1));
      };
      return {
        cohortWeek,
        size: users.length,
        day1Pct: calcPct(1),
        day7Pct: calcPct(7),
        day30Pct: calcPct(30),
      };
    });

  const validDay7Cohorts = retentionCohorts.filter((c) => c.day7Pct !== null);
  const retentionRateDay7 =
    validDay7Cohorts.length > 0
      ? Number(
          (
            validDay7Cohorts.reduce((acc, c) => acc + (c.day7Pct || 0), 0) /
            validDay7Cohorts.length
          ).toFixed(1),
        )
      : null;

  const storiesCreatedInRange = (storyTrend || []).reduce((s, x) => s + (x.storiesCreated || 0), 0);
  const storyViewsInRange = (storyTrend || []).reduce((s, x) => s + (x.storyViews || 0), 0);

  const liveCallsCount = canCalls
    ? getActiveCallsSnapshot().length + getActiveGroupCallsSnapshot().length
    : null;

  return {
    rangeDays: range.days,
    range: {
      preset: range.preset,
      days: range.days,
      startDate: start.toISOString(),
      endDate: end.toISOString(),
      prevStartDate: prevStart.toISOString(),
      prevEndDate: prevEnd.toISOString(),
      timezone: range.timezone,
    },
    kpis: {
      totalUsers,
      activeUsers,
      dau: dauUsers,
      mau: mauUsers,
      newRegistrations: newUsersInRange,
      newRegistrationsDeltaPct: calcDeltaPct(newUsersInRange, newUsersPrevRange),
      retentionRateDay7,
      onlineUsers: onlineUsers.size,
      totalMessages: totalAllMessages,
      messagesInRange,
      messagesDeltaPct: calcDeltaPct(messagesInRange, prevMessagesInRange),
      directMessages: dmInRange,
      groupMessages: gmInRange,
      e2eeMessagesCount: e2eeTotal,
      e2eeAdoptionRate:
        totalAllMessages > 0 ? Number(((e2eeTotal / totalAllMessages) * 100).toFixed(1)) : 0,
      totalGroups,
      activeGroups,
      avgMessagesPerUser:
        totalUsers && totalUsers > 0 ? Number((messagesInRange / totalUsers).toFixed(1)) : 0,
      totalCalls: canCalls ? totalCallsRange : null,
      callsDeltaPct: canCalls ? calcDeltaPct(totalCallsRange, prevCallsRange) : null,
      audioCalls: canCalls ? dcTypeMap.get("audio") || 0 : null,
      videoCalls: canCalls ? dcTypeMap.get("video") || 0 : null,
      groupCalls: canCalls ? groupCallsInRange || 0 : null,
      completedCalls: canCalls ? completedCalls : null,
      failedCalls: canCalls ? failedCalls : null,
      missedCalls: canCalls ? missedCalls : null,
      avgCallDurationSec: canCalls ? avgCallDurationSec : null,
      liveCalls: liveCallsCount,
      activeStories: activeStoriesCount,
      storiesCreatedInRange: canStories ? storiesCreatedInRange : null,
      storyViewsInRange: canStories ? storyViewsInRange : null,
      notificationsSentInRange: canNotifications ? notifTotal : null,
      notificationReadRate:
        canNotifications ? (notifTotal > 0 ? Number(((notifRead / notifTotal) * 100).toFixed(1)) : 0) : null,
      dailyActiveSessions: activeSessionsCount,
      revokedSessions: revokedSessionsCount,
      aiRequests: canAi ? aiLogTotals.total : null,
      aiRequestsDeltaPct: canAi ? calcDeltaPct(aiLogTotals.total, aiLogsPrevAgg) : null,
      aiSuccessfulRequests: canAi ? aiLogTotals.success : null,
      aiFailedRequests: canAi ? aiLogTotals.failed : null,
      aiInputTokens: canAi && aiTokensTracked ? aiLogTotals.inputTokens : null,
      aiOutputTokens: canAi && aiTokensTracked ? aiLogTotals.outputTokens : null,
      aiTotalTokens: canAi && aiTokensTracked ? aiLogTotals.totalTokens : null,
      aiEstimatedCostUsd: null,
      pendingReports: pendingReportsCount,
      reportsInRange,
      aiFlaggedInRange,
      securityEventsInRange,
      criticalSecurityEventsInRange: criticalSecurityInRange,
      adminActionsInRange,
      webRtcAvgPacketLossPercent:
        canCalls && webRtcTelemetryTracked && tel.avgPacketLoss !== null
          ? Number(tel.avgPacketLoss.toFixed(2))
          : null,
      webRtcAvgRttMs:
        canCalls && webRtcTelemetryTracked && tel.avgRtt !== null ? Math.round(tel.avgRtt) : null,
      webRtcAvgJitterMs:
        canCalls && webRtcTelemetryTracked && tel.avgJitter !== null
          ? Number(tel.avgJitter.toFixed(1))
          : null,
      communitiesCount: null,
    },
    timeline: labels.map((date) => ({
      date,
      registrations: uMap.get(date) || 0,
      directMessages: dmMap.get(date) || 0,
      groupMessages: gmMap.get(date) || 0,
      calls:
        (dcTrendMap.get(date)?.audio || 0) +
        (dcTrendMap.get(date)?.video || 0) +
        (gcTrendMap.get(date) || 0),
      reports: rMap.get(date) || 0,
    })),
    charts: {
      userGrowth: labels.map((date, idx) => ({
        date,
        registrations: uMap.get(date) || 0,
        activeUsers: dauMap.get(date) || 0,
        prevRegistrations: prevUMap.get(prevLabels[idx]) || 0,
      })),
      engagement: labels.map((date) => ({
        date,
        dau: dauMap.get(date) || 0,
        activeSessions: sessMap.get(date) || 0,
      })),
      messaging: labels.map((date) => ({
        date,
        directMessages: dmMap.get(date) || 0,
        groupMessages: gmMap.get(date) || 0,
        totalMessages: (dmMap.get(date) || 0) + (gmMap.get(date) || 0),
      })),
      messageDistribution: [
        { key: "direct", label: "Direct Messages", count: dmInRange || 0, percentage: dmPct },
        { key: "group", label: "Group Messages", count: gmInRange || 0, percentage: gmPct },
      ],
      calling: labels.map((date) => ({
        date,
        audioCalls: dcTrendMap.get(date)?.audio || 0,
        videoCalls: dcTrendMap.get(date)?.video || 0,
        groupCalls: gcTrendMap.get(date) || 0,
      })),
      callOutcomes: [
        {
          key: "completed",
          label: "Completed",
          count: completedCalls,
          percentage: totalCallsRange > 0 ? Number(((completedCalls / totalCallsRange) * 100).toFixed(1)) : 0,
        },
        {
          key: "failed",
          label: "Failed",
          count: failedCalls,
          percentage: totalCallsRange > 0 ? Number(((failedCalls / totalCallsRange) * 100).toFixed(1)) : 0,
        },
        {
          key: "missed",
          label: "Missed / Unanswered",
          count: missedCalls,
          percentage: totalCallsRange > 0 ? Number(((missedCalls / totalCallsRange) * 100).toFixed(1)) : 0,
        },
      ],
      topGroups,
      activityHeatmap: {
        matrix,
        maxCount: maxHeatmap,
        totalEvents: totalHeatmapEvents,
        timezone: "UTC",
      },
      retentionCohorts,
      aiUsage: labels.map((date) => {
        const entry = aiTrendMap.get(date);
        return {
          date,
          totalRequests: entry?.totalRequests || 0,
          successfulRequests: entry?.successfulRequests || 0,
          failedRequests: entry?.failedRequests || 0,
          totalTokens: entry?.totalTokens || 0,
        };
      }),
      notifications: {
        read: notifRead,
        unread: notifUnread,
        total: notifTotal,
        readRate: notifTotal > 0 ? Number(((notifRead / notifTotal) * 100).toFixed(1)) : 0,
      },
      stories: labels.map((date) => {
        const entry = storyMap.get(date);
        return {
          date,
          storiesCreated: entry?.storiesCreated || 0,
          storyViews: entry?.storyViews || 0,
        };
      }),
      securityModeration: labels.map((date) => ({
        date,
        reports: rMap.get(date) || 0,
        securityEvents: secMap.get(date) || 0,
        adminActions: audMap.get(date) || 0,
      })),
    },
    distributions: {
      messageTypes: (dmTypeAgg || []).map((m) => ({ type: m._id || "text", count: m.count })),
      e2eeSplit: [
        { encrypted: true, count: e2eeTotal },
        { encrypted: false, count: Math.max(0, totalAllMessages - e2eeTotal) },
      ],
      moderationBreakdown: (modBreakdown || []).map((m) => ({
        reason: m._id.reason,
        status: m._id.status,
        count: m.count,
      })),
      storyEngagement24h: [],
      notifications: { read: notifRead, unread: notifUnread },
      aiMonthlyUsage: aiMonthlyAgg[0] || {
        textRequests: 0,
        imageGenerations: 0,
        voiceMinutes: 0,
        analysisRequests: 0,
      },
    },
    topGroups,
    dataAvailability: {
      storiesWindowHours: 24,
      communitiesSupported: false,
      communitiesReason: "No backend Communities model/module exists yet.",
      aiTokensTracked,
      aiCostsTracked: false,
      aiCostReason: "Provider billing rate table is not configured; exact USD cost is unavailable.",
      webRtcMediaQualityTracked: webRtcTelemetryTracked,
      webRtcReason: webRtcTelemetryTracked
        ? null
        : "No WebRTC CallTelemetry samples recorded in selected window.",
      retentionTracked: retentionCohorts.length > 0,
    },
    generatedAt: now.toISOString(),
  };
};
