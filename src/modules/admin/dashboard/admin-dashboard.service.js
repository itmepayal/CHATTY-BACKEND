import User from "../../users/models/users.model.js";
import Session from "../../auth/models/session.model.js";
import Message from "../../messaging/models/message.model.js";
import GroupMessage from "../../groups/models/group-message.model.js";
import Group from "../../groups/models/group.model.js";
import Call from "../../calling/models/call.model.js";
import GroupCall from "../../calling/models/group-call.model.js";
import Report from "../../messaging/models/report.model.js";
import Story from "../../stories/models/story.model.js";
import AIUsage from "../../ai/models/ai-usage.model.js";
import { AIModerationReport } from "../../ai/models/ai-moderation-report.model.js";
import AdminAuditLog from "../audit/models/admin-audit-log.model.js";
import AdminInvitation from "../admins/admin-invitation.model.js";
import SecurityEvent from "../security/models/security-event.model.js";
import { onlineUsers } from "../../../infrastructure/socket/socket.js";
import { geminiApiKey } from "../../../shared/constants/app.constants.js";
import { getActiveCallsSnapshot } from "../../calling/signaling/callSignaling.js";
import { getActiveGroupCallsSnapshot } from "../../calling/signaling/groupCallSignaling.js";

/**
 * Computes real platform KPIs directly from MongoDB collections and live socket state,
 * strictly scoped to the caller's effective administrative permissions.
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

  const now = new Date();
  const startOfToday = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const last24h = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const last7d = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
  const last30d = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
  const currentMonth = now.toISOString().slice(0, 7);

  const activeDirectCalls = canCalls ? getActiveCallsSnapshot().length : 0;
  const activeGroupCalls = canCalls ? getActiveGroupCallsSnapshot().length : 0;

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
    directCalls24h,
    groupCalls24h,
    pendingReports,
    pendingAiReports,
    activeSessions,
    activeStories,
    aiMonthlyAgg,
    recentAuditLogs,
    recentReports,
    recentSecurityEvents,
    userGrowthSeries,
    dmSeries,
    gmSeries,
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
    canAnalytics ? Message.countDocuments({ isEncrypted: true }) : Promise.resolve(null),
    canAnalytics ? GroupMessage.countDocuments({ isEncrypted: true }) : Promise.resolve(null),
    canGroups ? Group.countDocuments({}) : Promise.resolve(null),
    canGroups ? Group.countDocuments({ status: { $ne: "suspended" } }) : Promise.resolve(null),
    canGroups ? Group.countDocuments({ status: "suspended" }) : Promise.resolve(null),
    canCalls ? Call.countDocuments({ createdAt: { $gte: last24h } }) : Promise.resolve(null),
    canCalls ? GroupCall.countDocuments({ createdAt: { $gte: last24h } }) : Promise.resolve(null),
    canReports ? Report.countDocuments({ status: { $in: ["pending", "under_review"] } }) : Promise.resolve(null),
    canReports || canAi ? AIModerationReport.countDocuments({ status: "flagged" }) : Promise.resolve(null),
    canSessions ? Session.countDocuments({ revoked: false, expiresAt: { $gt: now } }) : Promise.resolve(null),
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
    canAudit
      ? AdminAuditLog.find({}).sort({ createdAt: -1 }).limit(10).lean()
      : Promise.resolve([]),
    canReports
      ? Report.find({})
          .sort({ createdAt: -1 })
          .limit(8)
          .populate("reporterId", "fullName email username")
          .populate("reportedUserId", "fullName email username status")
          .lean()
      : Promise.resolve([]),
    canSecurity
      ? SecurityEvent.find({}).sort({ createdAt: -1 }).limit(8).lean()
      : Promise.resolve([]),
    canUsers
      ? User.aggregate([
          { $match: { createdAt: { $gte: last7d } } },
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
          { $match: { createdAt: { $gte: last7d } } },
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
          { $match: { createdAt: { $gte: last7d } } },
          {
            $group: {
              _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } },
              count: { $sum: 1 },
            },
          },
          { $sort: { _id: 1 } },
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
  const aiTotalRequestsMonth =
    canAi
      ? aiMonth.textRequests + aiMonth.imageGenerations + aiMonth.analysisRequests
      : null;

  // Build uniform 7-day timeline
  const days = [];
  for (let i = 6; i >= 0; i -= 1) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - i));
    days.push(d.toISOString().slice(0, 10));
  }
  const userMap = new Map(userGrowthSeries.map((r) => [r._id, r.count]));
  const dmMap = new Map(dmSeries.map((r) => [r._id, r.count]));
  const gmMap = new Map(gmSeries.map((r) => [r._id, r.count]));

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
      activeCalls: canCalls ? activeDirectCalls + activeGroupCalls : null,
      activeDirectCalls: canCalls ? activeDirectCalls : null,
      activeGroupCalls: canCalls ? activeGroupCalls : null,
      calls24h: canCalls ? (directCalls24h || 0) + (groupCalls24h || 0) : null,
      pendingReports,
      pendingAiReports,
      activeSessions,
      activeStories,
      aiRequestsMonth: aiTotalRequestsMonth,
      aiActiveUsersMonth: canAi ? aiMonth.activeAiUsers : null,
      aiGeminiConfigured: canAi ? Boolean(geminiApiKey) : null,
      // Explicit nulls for telemetry not persisted in Chatty database
      communitiesCount: null,
      aiEstimatedCostUsd: null,
      webRtcPacketLossPercent: null,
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
      })),
    },
    recentAuditLogs,
    recentReports,
    recentSecurityEvents,
    dataAvailability: {
      communitiesSupported: false,
      aiTokenCostsTracked: false,
      webRtcMediaQualityTracked: false,
      webPushDeliveryTracked: false,
      storiesTtlHours: 24,
    },
    generatedAt: now.toISOString(),
  };
};
