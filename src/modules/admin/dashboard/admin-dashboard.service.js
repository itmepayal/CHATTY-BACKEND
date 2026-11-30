import mongoose from "mongoose";
import User from "../../users/models/users.model.js";
import Session from "../../auth/models/session.model.js";
import Message from "../../messaging/models/message.model.js";
import GroupMessage from "../../groups/models/group-message.model.js";
import Group from "../../groups/models/group.model.js";
import Call from "../../calling/models/call.model.js";
import GroupCall from "../../calling/models/group-call.model.js";
import CallTelemetry from "../../calling/models/call-telemetry.model.js";
import Report from "../../messaging/models/report.model.js";
import Story from "../../stories/models/story.model.js";
import AIUsage from "../../ai/models/ai-usage.model.js";
import { AIRequestLog } from "../../ai/models/ai-request-log.model.js";
import { AIModerationReport } from "../../ai/models/ai-moderation-report.model.js";
import AdminAuditLog from "../audit/models/admin-audit-log.model.js";
import AdminInvitation from "../admins/admin-invitation.model.js";
import SecurityEvent from "../security/models/security-event.model.js";
import { io, onlineUsers } from "../../../infrastructure/socket/socket.js";
import { geminiApiKey } from "../../../shared/constants/app.constants.js";
import { getCallRuntimeConfig } from "../../calling/constants/call.constants.js";
import { listPersistedActiveCalls } from "../../calling/services/call-lifecycle.service.js";
import { getActiveCallsSnapshot } from "../../calling/signaling/callSignaling.js";
import { getActiveGroupCallsSnapshot } from "../../calling/signaling/groupCallSignaling.js";
import { collectSystemMetrics } from "../system/system-health.service.js";

const READY_STATES = {
  0: "disconnected",
  1: "connected",
  2: "connecting",
  3: "disconnecting",
};

/**
 * Computes real platform KPIs, health, and 7-day charts directly from MongoDB collections
 * and live runtime state, strictly scoped to the caller's effective administrative permissions.
 * Never fabricates metrics; untracked or unauthorized capabilities are marked cleanly.
 */
export const getDashboardOverview = async ({ permissions = [] } = {}) => {
  const permSet = new Set(Array.isArray(permissions) ? permissions : []);
  const canUsers = permSet.has("users.read") || permSet.has("analytics.read");
  const canAdmins = permSet.has("admins.read");
  const canAnalytics = permSet.has("analytics.read");
  const canGroups = permSet.has("groups.read") || permSet.has("analytics.read");
  const canCalls = permSet.has("calls.read") || permSet.has("analytics.read");
  const canReports = permSet.has("reports.read");
  const canSessions = permSet.has("sessions.read");
  const canStories = permSet.has("stories.read");
  const canAi =
    permSet.has("ai.analytics.read") ||
    permSet.has("ai.quotas.read") ||
    permSet.has("analytics.read");
  const canAudit = permSet.has("audit.read");
  const canSecurity =
    permSet.has("security.read") || permSet.has("security.manage");
  const canHealth = permSet.has("system.health.read");

  const now = new Date();
  const startOfToday = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const chartStart = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 6),
  );
  const last24h = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const last7d = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
  const last30d = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
  const currentMonth = now.toISOString().slice(0, 7);
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const nonDeletedGroupFilter = { status: { $ne: "deleted" } };

  const memDirectCalls = canCalls ? getActiveCallsSnapshot() : [];
  const memGroupCalls = canCalls ? getActiveGroupCallsSnapshot() : [];
  const persistedCalls = canCalls ? await listPersistedActiveCalls() : { directDocs: [], groupDocs: [] };

  const liveDirectIds = new Set([
    ...memDirectCalls.map((c) => String(c.callId)),
    ...(persistedCalls.directDocs || []).map((d) => String(d.callId || d._id)),
  ]);
  const liveGroupIds = new Set([
    ...memGroupCalls.map((c) => String(c.callId)),
    ...(persistedCalls.groupDocs || []).map((d) => String(d.callId || d._id)),
  ]);
  const activeDirectCalls = liveDirectIds.size;
  const activeGroupCalls = liveGroupIds.size;

  const [
    totalUsers,
    activeUsers,
    activeAdminsCount,
    pendingInvitationsCount,
    suspendedUsers,
    bannedUsers,
    deactivatedUsers,
    newRegistrations24h,
    newRegistrations7d,
    dauUsers,
    mauUsers,
    totalDirectMessages,
    totalGroupMessages,
    directMessages24h,
    groupMessages24h,
    e2eeDirectCount,
    e2eeGroupCount,
    totalGroups,
    activeGroups,
    suspendedGroups,
    restrictedGroups,
    archivedGroups,
    directCalls24h,
    groupCalls24h,
    directCalls7dSeries,
    groupCalls7dSeries,
    pendingReports,
    pendingAiReports,
    moderationBreakdownRaw,
    activeSessions,
    revokedSessions,
    expiredSessions,
    activeStories,
    aiMonthlyAgg,
    aiLogsMonthAgg,
    aiTokenCheck,
    aiLogs7dSeries,
    recentAuditLogs,
    recentReports,
    recentSecurityEvents,
    userGrowthSeries,
    dmSeries,
    gmSeries,
    latestTelemetryAgg,
  ] = await Promise.all([
    canUsers ? User.countDocuments({}) : Promise.resolve(null),
    canUsers ? User.countDocuments({ status: "active" }) : Promise.resolve(null),
    canAdmins ? User.countDocuments({ role: "admin", status: "active" }) : Promise.resolve(null),
    canAdmins
      ? AdminInvitation.countDocuments({ status: "pending", expiresAt: { $gt: now } })
      : Promise.resolve(null),
    canUsers ? User.countDocuments({ status: "suspended" }) : Promise.resolve(null),
    canUsers ? User.countDocuments({ status: "banned" }) : Promise.resolve(null),
    canUsers ? User.countDocuments({ status: "deactivated" }) : Promise.resolve(null),
    canUsers ? User.countDocuments({ createdAt: { $gte: last24h } }) : Promise.resolve(null),
    canUsers ? User.countDocuments({ createdAt: { $gte: last7d } }) : Promise.resolve(null),
    canUsers
      ? User.countDocuments({
          $or: [{ lastSeen: { $gte: startOfToday } }, { lastLoginAt: { $gte: startOfToday } }],
        })
      : Promise.resolve(null),
    canUsers
      ? User.countDocuments({
          $or: [{ lastSeen: { $gte: last30d } }, { lastLoginAt: { $gte: last30d } }],
        })
      : Promise.resolve(null),
    canAnalytics ? Message.countDocuments({}) : Promise.resolve(null),
    canAnalytics ? GroupMessage.countDocuments({}) : Promise.resolve(null),
    canAnalytics ? Message.countDocuments({ createdAt: { $gte: last24h } }) : Promise.resolve(null),
    canAnalytics ? GroupMessage.countDocuments({ createdAt: { $gte: last24h } }) : Promise.resolve(null),
    canAnalytics ? Message.countDocuments({ $or: [{ e2ee: true }, { isEncrypted: true }] }) : Promise.resolve(null),
    canAnalytics ? GroupMessage.countDocuments({ $or: [{ e2ee: true }, { isEncrypted: true }] }) : Promise.resolve(null),
    canGroups ? Group.countDocuments(nonDeletedGroupFilter) : Promise.resolve(null),
    canGroups ? Group.countDocuments({ status: "active" }) : Promise.resolve(null),
    canGroups ? Group.countDocuments({ status: "suspended" }) : Promise.resolve(null),
    canGroups ? Group.countDocuments({ status: "restricted" }) : Promise.resolve(null),
    canGroups ? Group.countDocuments({ status: "archived" }) : Promise.resolve(null),
    canCalls ? Call.countDocuments({ createdAt: { $gte: last24h } }) : Promise.resolve(null),
    canCalls ? GroupCall.countDocuments({ createdAt: { $gte: last24h } }) : Promise.resolve(null),
    canCalls
      ? Call.aggregate([
          { $match: { startedAt: { $gte: chartStart } } },
          {
            $group: {
              _id: { date: { $dateToString: { format: "%Y-%m-%d", date: "$startedAt" } }, type: "$type" },
              count: { $sum: 1 },
            },
          },
        ])
      : Promise.resolve([]),
    canCalls
      ? GroupCall.aggregate([
          { $match: { startedAt: { $gte: chartStart } } },
          { $group: { _id: { $dateToString: { format: "%Y-%m-%d", date: "$startedAt" } }, count: { $sum: 1 } } },
        ])
      : Promise.resolve([]),
    canReports ? Report.countDocuments({ status: { $in: ["pending", "under_review"] } }) : Promise.resolve(null),
    canReports || canAi ? AIModerationReport.countDocuments({ status: "flagged" }) : Promise.resolve(null),
    canReports
      ? Report.aggregate([
          { $group: { _id: "$status", count: { $sum: 1 } } },
        ])
      : Promise.resolve([]),
    canSessions ? Session.countDocuments({ revoked: false, expiresAt: { $gt: now } }) : Promise.resolve(null),
    canSessions ? Session.countDocuments({ revoked: true }) : Promise.resolve(null),
    canSessions ? Session.countDocuments({ revoked: false, expiresAt: { $lte: now } }) : Promise.resolve(null),
    canStories ? Story.countDocuments({ expiresAt: { $gt: now } }) : Promise.resolve(null),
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
              activeAiUsers: { $sum: 1 },
            },
          },
        ])
      : Promise.resolve([]),
    canAi
      ? AIRequestLog.aggregate([
          { $match: { createdAt: { $gte: monthStart } } },
          {
            $group: {
              _id: null,
              totalRequests: { $sum: 1 },
              successfulRequests: { $sum: { $cond: [{ $eq: ["$status", "success"] }, 1, 0] } },
              failedRequests: { $sum: { $cond: [{ $in: ["$status", ["error", "blocked", "rate_limited"]] }, 1, 0] } },
              inputTokens: { $sum: { $ifNull: ["$inputTokens", 0] } },
              outputTokens: { $sum: { $ifNull: ["$outputTokens", 0] } },
              totalTokens: { $sum: { $ifNull: ["$totalTokens", 0] } },
            },
          },
        ])
      : Promise.resolve([]),
    canAi ? AIRequestLog.countDocuments({ createdAt: { $gte: monthStart }, totalTokens: { $ne: null } }) : Promise.resolve(0),
    canAi
      ? AIRequestLog.aggregate([
          { $match: { createdAt: { $gte: chartStart } } },
          {
            $group: {
              _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } },
              successfulRequests: { $sum: { $cond: [{ $eq: ["$status", "success"] }, 1, 0] } },
              failedRequests: { $sum: { $cond: [{ $in: ["$status", ["error", "blocked", "rate_limited"]] }, 1, 0] } },
            },
          },
        ])
      : Promise.resolve([]),
    canAudit
      ? AdminAuditLog.find({}).sort({ createdAt: -1 }).limit(10).lean()
      : Promise.resolve([]),
    canReports
      ? Report.find({})
          .sort({ createdAt: -1 })
          .limit(8)
          .populate("reporterId", "fullName email username")
          .populate("reportedUserId", "fullName email username status")
          .populate("groupId", "name")
          .lean()
      : Promise.resolve([]),
    canSecurity
      ? SecurityEvent.find({}).sort({ createdAt: -1 }).limit(8).lean()
      : Promise.resolve([]),
    canUsers
      ? User.aggregate([
          { $match: { createdAt: { $gte: chartStart } } },
          {
            $group: {
              _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } },
              count: { $sum: 1 },
            },
          },
          { $sort: { _id: 1 } },
        ])
      : Promise.resolve([]),
    canAnalytics
      ? Message.aggregate([
          { $match: { createdAt: { $gte: chartStart } } },
          {
            $group: {
              _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } },
              count: { $sum: 1 },
            },
          },
          { $sort: { _id: 1 } },
        ])
      : Promise.resolve([]),
    canAnalytics
      ? GroupMessage.aggregate([
          { $match: { createdAt: { $gte: chartStart } } },
          {
            $group: {
              _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } },
              count: { $sum: 1 },
            },
          },
          { $sort: { _id: 1 } },
        ])
      : Promise.resolve([]),
    canCalls
      ? CallTelemetry.aggregate([
          { $match: { sampledAt: { $gte: last24h } } },
          {
            $group: {
              _id: null,
              avgPacketLoss: { $avg: "$packetLossPercent" },
              avgRtt: { $avg: "$rttMs" },
              avgJitter: { $avg: "$jitterMs" },
              lastSampledAt: { $max: "$sampledAt" },
              samples: { $sum: 1 },
            },
          },
        ])
      : Promise.resolve([]),
  ]);

  const totalMessages =
    canAnalytics ? (totalDirectMessages || 0) + (totalGroupMessages || 0) : null;
  const messages24h =
    canAnalytics ? (directMessages24h || 0) + (groupMessages24h || 0) : null;
  const e2eeMessagesCount =
    canAnalytics ? (e2eeDirectCount || 0) + (e2eeGroupCount || 0) : null;
  const aiMonth = aiMonthlyAgg[0] || {
    textRequests: 0,
    imageGenerations: 0,
    voiceMinutes: 0,
    analysisRequests: 0,
    activeAiUsers: 0,
  };
  const aiLogMonth = aiLogsMonthAgg[0] || {
    totalRequests: 0,
    successfulRequests: 0,
    failedRequests: 0,
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
  };
  const aiTotalRequestsMonth = canAi
    ? Math.max(
        aiLogMonth.totalRequests || 0,
        aiMonth.textRequests + aiMonth.imageGenerations + aiMonth.analysisRequests,
      )
    : null;
  const aiTokensTracked = Boolean(canAi && Number(aiTokenCheck || 0) > 0);

  const tel = latestTelemetryAgg[0] || null;
  const runtimeCfg = canCalls ? getCallRuntimeConfig() : { telemetryStaleMs: 60000 };
  const webRtcMediaQualityTracked = Boolean(canCalls && tel && tel.samples > 0);
  const webRtcLastTelemetryAt = tel?.lastSampledAt ? new Date(tel.lastSampledAt).toISOString() : null;
  const webRtcTelemetryStale = Boolean(
    webRtcLastTelemetryAt &&
      Date.now() - new Date(webRtcLastTelemetryAt).getTime() > runtimeCfg.telemetryStaleMs,
  );

  // Build uniform 7-day timeline
  const days = [];
  for (let i = 6; i >= 0; i -= 1) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - i));
    days.push(d.toISOString().slice(0, 10));
  }
  const userMap = new Map((userGrowthSeries || []).map((r) => [r._id, r.count]));
  const dmMap = new Map((dmSeries || []).map((r) => [r._id, r.count]));
  const gmMap = new Map((gmSeries || []).map((r) => [r._id, r.count]));
  const ai7dMap = new Map((aiLogs7dSeries || []).map((r) => [r._id, r]));
  const gc7dMap = new Map((groupCalls7dSeries || []).map((r) => [r._id, r.count]));
  const dc7dMap = new Map();
  for (const row of directCalls7dSeries || []) {
    const dt = row._id?.date;
    if (!dt) continue;
    const entry = dc7dMap.get(dt) || { audio: 0, video: 0 };
    if (row._id?.type === "video") entry.video += row.count;
    else entry.audio += row.count;
    dc7dMap.set(dt, entry);
  }

  const sysMetrics = collectSystemMetrics();
  const dbReadyState = mongoose.connection?.readyState ?? 0;

  return {
    visibleSections: {
      users: canUsers,
      admins: canAdmins,
      analytics: canAnalytics,
      groups: canGroups,
      calls: canCalls,
      reports: canReports,
      sessions: canSessions,
      stories: canStories,
      ai: canAi,
      audit: canAudit,
      security: canSecurity,
      health: canHealth,
    },
    platformHealth: {
      api: "healthy",
      mongodb: READY_STATES[dbReadyState] || "unknown",
      redis: process.env.REDIS_URL ? "configured" : "not_configured",
      socketIo: io ? "connected" : "not_initialized",
      activeSocketConnections: io?.engine?.clientsCount ?? onlineUsers.size,
      onlineUsersCount: onlineUsers.size,
      uptimeSec: sysMetrics.uptimeSec,
      heapUsagePct: sysMetrics.memory.heapUsagePct,
      cpuUtilizationPct: sysMetrics.cpu.utilizationPct,
    },
    kpis: {
      totalUsers,
      activeUsers,
      activeAdminsCount,
      pendingInvitationsCount,
      suspendedUsers,
      bannedUsers,
      deactivatedUsers,
      onlineUsers: canUsers ? onlineUsers.size : null,
      newRegistrations24h,
      newRegistrations7d,
      dau: dauUsers,
      mau: mauUsers,
      totalMessages,
      totalDirectMessages,
      totalGroupMessages,
      messages24h,
      e2eeMessagesCount,
      e2eeAdoptionRate:
        canAnalytics && totalMessages > 0
          ? Number(((e2eeMessagesCount / totalMessages) * 100).toFixed(1))
          : canAnalytics
            ? 0
            : null,
      totalGroups,
      activeGroups,
      suspendedGroups,
      restrictedGroups,
      archivedGroups,
      activeCalls: canCalls ? activeDirectCalls + activeGroupCalls : null,
      activeDirectCalls: canCalls ? activeDirectCalls : null,
      activeGroupCalls: canCalls ? activeGroupCalls : null,
      calls24h: canCalls ? (directCalls24h || 0) + (groupCalls24h || 0) : null,
      pendingReports,
      pendingAiReports,
      activeSessions,
      revokedSessions,
      expiredSessions,
      activeStories,
      aiRequestsMonth: aiTotalRequestsMonth,
      aiSuccessfulRequestsMonth: canAi ? aiLogMonth.successfulRequests : null,
      aiFailedRequestsMonth: canAi ? aiLogMonth.failedRequests : null,
      aiTotalTokensMonth: aiTokensTracked ? aiLogMonth.totalTokens : null,
      aiActiveUsersMonth: canAi ? aiMonth.activeAiUsers : null,
      aiGeminiConfigured: canAi ? Boolean(geminiApiKey) : null,
      webRtcPacketLossPercent:
        webRtcMediaQualityTracked && tel.avgPacketLoss !== null
          ? Number(tel.avgPacketLoss.toFixed(2))
          : null,
      webRtcAvgRttMs:
        webRtcMediaQualityTracked && tel.avgRtt !== null ? Math.round(tel.avgRtt) : null,
      webRtcAvgJitterMs:
        webRtcMediaQualityTracked && tel.avgJitter !== null
          ? Number(tel.avgJitter.toFixed(1))
          : null,
      webRtcLastTelemetryAt,
      webRtcTelemetryStale,
      // Explicit nulls for telemetry not persisted in Chatty database
      communitiesCount: null,
      aiEstimatedCostUsd: null,
      webPushDeliveryRatePercent: null,
    },
    charts: {
      dailyActivity7d: days.map((date) => ({
        date,
        newUsers: canUsers ? userMap.get(date) || 0 : 0,
        directMessages: canAnalytics ? dmMap.get(date) || 0 : 0,
        groupMessages: canAnalytics ? gmMap.get(date) || 0 : 0,
        totalMessages: canAnalytics
          ? (dmMap.get(date) || 0) + (gmMap.get(date) || 0)
          : 0,
        audioCalls: canCalls ? dc7dMap.get(date)?.audio || 0 : 0,
        videoCalls: canCalls ? dc7dMap.get(date)?.video || 0 : 0,
        groupCalls: canCalls ? gc7dMap.get(date) || 0 : 0,
        aiSuccessful: canAi ? ai7dMap.get(date)?.successfulRequests || 0 : 0,
        aiFailed: canAi ? ai7dMap.get(date)?.failedRequests || 0 : 0,
      })),
      userStatusDistribution: canUsers
        ? [
            { key: "active", label: "Active", count: activeUsers || 0 },
            { key: "suspended", label: "Suspended", count: suspendedUsers || 0 },
            { key: "banned", label: "Banned", count: bannedUsers || 0 },
            { key: "deactivated", label: "Deactivated", count: deactivatedUsers || 0 },
          ]
        : [],
      sessionDistribution: canSessions
        ? [
            { key: "active", label: "Active", count: activeSessions || 0 },
            { key: "revoked", label: "Revoked", count: revokedSessions || 0 },
            { key: "expired", label: "Expired", count: expiredSessions || 0 },
          ]
        : [],
      moderationStatusBreakdown: (moderationBreakdownRaw || []).map((r) => ({
        status: r._id,
        count: r.count,
      })),
    },
    recentAuditLogs,
    recentReports,
    recentSecurityEvents,
    dataAvailability: {
      communitiesSupported: false,
      aiTokensTracked,
      aiTokenCostsTracked: false,
      webRtcMediaQualityTracked,
      webPushDeliveryTracked: false,
      storiesTtlHours: 24,
    },
    generatedAt: now.toISOString(),
  };
};
