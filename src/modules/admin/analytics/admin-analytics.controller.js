import { StatusCodes } from "http-status-codes";
import asyncHandler from "../../../middlewares/asyncHandler.middleware.js";
import ApiResponse from "../../../shared/responses/api-response.js";
import ApiError from "../../../shared/errors/api-error.js";
import { recordAuditLog } from "../audit/services/admin-audit.service.js";
import {
  escapeCsvCell,
  getPlatformAnalytics,
} from "./admin-analytics.service.js";

export const getAnalytics = asyncHandler(async (req, res) => {
  const data = await getPlatformAnalytics({
    query: req.query,
    permissions: req.adminPermissions || [],
  });
  return new ApiResponse(
    StatusCodes.OK,
    data,
    "Platform analytics retrieved.",
  ).send(res);
});

const SECTION_BUILDERS = {
  overview: (data) => ({
    range: data.range,
    kpis: data.kpis,
    dataAvailability: data.dataAvailability,
    generatedAt: data.generatedAt,
  }),
  users: (data) => ({
    range: data.range,
    kpis: {
      totalUsers: data.kpis.totalUsers,
      activeUsers: data.kpis.activeUsers,
      dau: data.kpis.dau,
      mau: data.kpis.mau,
      newRegistrations: data.kpis.newRegistrations,
      newRegistrationsDeltaPct: data.kpis.newRegistrationsDeltaPct,
      retentionRateDay7: data.kpis.retentionRateDay7,
    },
    chart: data.charts.userGrowth,
    generatedAt: data.generatedAt,
  }),
  engagement: (data) => ({
    range: data.range,
    kpis: {
      dau: data.kpis.dau,
      mau: data.kpis.mau,
      dailyActiveSessions: data.kpis.dailyActiveSessions,
      activeStories: data.kpis.activeStories,
      notificationReadRate: data.kpis.notificationReadRate,
    },
    chart: data.charts.engagement,
    generatedAt: data.generatedAt,
  }),
  messages: (data) => ({
    range: data.range,
    kpis: {
      totalMessages: data.kpis.totalMessages,
      messagesInRange: data.kpis.messagesInRange,
      messagesDeltaPct: data.kpis.messagesDeltaPct,
      directMessages: data.kpis.directMessages,
      groupMessages: data.kpis.groupMessages,
      e2eeMessagesCount: data.kpis.e2eeMessagesCount,
      e2eeAdoptionRate: data.kpis.e2eeAdoptionRate,
      avgMessagesPerUser: data.kpis.avgMessagesPerUser,
    },
    chart: data.charts.messaging,
    distribution: data.charts.messageDistribution,
    messageTypes: data.distributions.messageTypes,
    generatedAt: data.generatedAt,
  }),
  groups: (data) => ({
    range: data.range,
    kpis: {
      totalGroups: data.kpis.totalGroups,
      activeGroups: data.kpis.activeGroups,
      communitiesCount: data.kpis.communitiesCount,
    },
    topGroups: data.charts.topGroups,
    dataAvailability: {
      communitiesSupported: data.dataAvailability.communitiesSupported,
      communitiesReason: data.dataAvailability.communitiesReason,
    },
    generatedAt: data.generatedAt,
  }),
  calls: (data) => ({
    range: data.range,
    kpis: {
      totalCalls: data.kpis.totalCalls,
      callsDeltaPct: data.kpis.callsDeltaPct,
      audioCalls: data.kpis.audioCalls,
      videoCalls: data.kpis.videoCalls,
      groupCalls: data.kpis.groupCalls,
      completedCalls: data.kpis.completedCalls,
      failedCalls: data.kpis.failedCalls,
      missedCalls: data.kpis.missedCalls,
      avgCallDurationSec: data.kpis.avgCallDurationSec,
      liveCalls: data.kpis.liveCalls,
      webRtcAvgPacketLossPercent: data.kpis.webRtcAvgPacketLossPercent,
      webRtcAvgRttMs: data.kpis.webRtcAvgRttMs,
      webRtcAvgJitterMs: data.kpis.webRtcAvgJitterMs,
    },
    chart: data.charts.calling,
    outcomes: data.charts.callOutcomes,
    generatedAt: data.generatedAt,
  }),
  stories: (data) => ({
    range: data.range,
    kpis: {
      activeStories: data.kpis.activeStories,
      storiesCreatedInRange: data.kpis.storiesCreatedInRange,
      storyViewsInRange: data.kpis.storyViewsInRange,
    },
    chart: data.charts.stories,
    generatedAt: data.generatedAt,
  }),
  notifications: (data) => ({
    range: data.range,
    kpis: {
      notificationsSentInRange: data.kpis.notificationsSentInRange,
      notificationReadRate: data.kpis.notificationReadRate,
    },
    chart: data.charts.notifications,
    generatedAt: data.generatedAt,
  }),
  "ai-usage": (data) => ({
    range: data.range,
    kpis: {
      aiRequests: data.kpis.aiRequests,
      aiRequestsDeltaPct: data.kpis.aiRequestsDeltaPct,
      aiSuccessfulRequests: data.kpis.aiSuccessfulRequests,
      aiFailedRequests: data.kpis.aiFailedRequests,
      aiInputTokens: data.kpis.aiInputTokens,
      aiOutputTokens: data.kpis.aiOutputTokens,
      aiTotalTokens: data.kpis.aiTotalTokens,
      aiEstimatedCostUsd: data.kpis.aiEstimatedCostUsd,
    },
    chart: data.charts.aiUsage,
    dataAvailability: {
      aiTokensTracked: data.dataAvailability.aiTokensTracked,
      aiCostsTracked: data.dataAvailability.aiCostsTracked,
      aiCostReason: data.dataAvailability.aiCostReason,
    },
    generatedAt: data.generatedAt,
  }),
  security: (data) => ({
    range: data.range,
    kpis: {
      pendingReports: data.kpis.pendingReports,
      reportsInRange: data.kpis.reportsInRange,
      aiFlaggedInRange: data.kpis.aiFlaggedInRange,
      securityEventsInRange: data.kpis.securityEventsInRange,
      criticalSecurityEventsInRange: data.kpis.criticalSecurityEventsInRange,
      adminActionsInRange: data.kpis.adminActionsInRange,
      dailyActiveSessions: data.kpis.dailyActiveSessions,
      revokedSessions: data.kpis.revokedSessions,
    },
    chart: data.charts.securityModeration,
    moderationBreakdown: data.distributions.moderationBreakdown,
    generatedAt: data.generatedAt,
  }),
  "activity-heatmap": (data) => ({
    range: data.range,
    heatmap: data.charts.activityHeatmap,
    generatedAt: data.generatedAt,
  }),
  retention: (data) => ({
    range: data.range,
    retentionRateDay7: data.kpis.retentionRateDay7,
    cohorts: data.charts.retentionCohorts,
    retentionTracked: data.dataAvailability.retentionTracked,
    generatedAt: data.generatedAt,
  }),
};

export const getAnalyticsSection = (section) =>
  asyncHandler(async (req, res) => {
    const builder = SECTION_BUILDERS[section];
    if (!builder) {
      throw new ApiError(StatusCodes.NOT_FOUND, "Unknown analytics section.");
    }
    const data = await getPlatformAnalytics({
      query: req.query,
      permissions: req.adminPermissions || [],
    });
    return new ApiResponse(
      StatusCodes.OK,
      builder(data),
      `Platform analytics (${section}) retrieved.`,
    ).send(res);
  });

export const exportAnalyticsCsv = asyncHandler(async (req, res) => {
  const category = String(req.query.category || "all").trim().toLowerCase();
  const data = await getPlatformAnalytics({
    query: req.query,
    permissions: req.adminPermissions || [],
  });

  const headers = [
    "date",
    "registrations",
    "active_users",
    "direct_messages",
    "group_messages",
    "audio_calls",
    "video_calls",
    "group_calls",
    "stories_created",
    "story_views",
    "ai_requests",
    "ai_success",
    "ai_failed",
    "reports",
    "security_events",
    "admin_actions",
  ];

  const rows = data.range.days > 0
    ? data.charts.userGrowth.map((u, idx) => {
        const msg = data.charts.messaging[idx] || {};
        const call = data.charts.calling[idx] || {};
        const story = data.charts.stories[idx] || {};
        const ai = data.charts.aiUsage[idx] || {};
        const sec = data.charts.securityModeration[idx] || {};
        return [
          u.date,
          u.registrations ?? 0,
          u.activeUsers ?? 0,
          msg.directMessages ?? 0,
          msg.groupMessages ?? 0,
          call.audioCalls ?? 0,
          call.videoCalls ?? 0,
          call.groupCalls ?? 0,
          story.storiesCreated ?? 0,
          story.storyViews ?? 0,
          ai.totalRequests ?? 0,
          ai.successfulRequests ?? 0,
          ai.failedRequests ?? 0,
          sec.reports ?? 0,
          sec.securityEvents ?? 0,
          sec.adminActions ?? 0,
        ]
          .map(escapeCsvCell)
          .join(",");
      })
    : [];

  const csv = [headers.map(escapeCsvCell).join(","), ...rows].join("\n");

  await recordAuditLog({
    req,
    action: "data.export",
    targetType: "analytics",
    targetId: `csv-${data.range.preset}-${category}`,
    reason: `Exported ${data.range.days}-day analytics CSV (${category})`,
    metadata: {
      preset: data.range.preset,
      days: data.range.days,
      category,
      rows: rows.length,
    },
  });

  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader(
    "Content-Disposition",
    `attachment; filename="chatty-analytics-${data.range.preset}.csv"`,
  );
  return res.status(StatusCodes.OK).send(csv);
});

export const exportAnalyticsReport = asyncHandler(async (req, res) => {
  const data = await getPlatformAnalytics({
    query: req.query,
    permissions: req.adminPermissions || [],
  });

  await recordAuditLog({
    req,
    action: "data.export",
    targetType: "analytics",
    targetId: `report-${data.range.preset}`,
    reason: `Exported ${data.range.days}-day analytics executive report`,
    metadata: {
      preset: data.range.preset,
      days: data.range.days,
      format: "printable_report",
    },
  });

  return new ApiResponse(
    StatusCodes.OK,
    {
      exportedAt: new Date().toISOString(),
      range: data.range,
      kpis: data.kpis,
      topGroups: data.charts.topGroups,
      callOutcomes: data.charts.callOutcomes,
      notifications: data.charts.notifications,
      dataAvailability: data.dataAvailability,
    },
    "Analytics executive report generated.",
  ).send(res);
});
