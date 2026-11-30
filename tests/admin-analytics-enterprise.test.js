import test from "node:test";
import assert from "node:assert/strict";
import {
  escapeCsvCell,
  getPlatformAnalytics,
  parseAnalyticsDateRange,
} from "../src/modules/admin/analytics/admin-analytics.service.js";
import User from "../src/modules/users/models/users.model.js";
import Session from "../src/modules/auth/models/session.model.js";
import Message from "../src/modules/messaging/models/message.model.js";
import GroupMessage from "../src/modules/groups/models/group-message.model.js";
import Group from "../src/modules/groups/models/group.model.js";
import Call from "../src/modules/calling/models/call.model.js";
import GroupCall from "../src/modules/calling/models/group-call.model.js";
import CallTelemetry from "../src/modules/calling/models/call-telemetry.model.js";
import Story from "../src/modules/stories/models/story.model.js";
import Notification from "../src/modules/notifications/models/notification.model.js";
import Report from "../src/modules/messaging/models/report.model.js";
import AIUsage from "../src/modules/ai/models/ai-usage.model.js";
import { AIRequestLog } from "../src/modules/ai/models/ai-request-log.model.js";
import { AIModerationReport } from "../src/modules/ai/models/ai-moderation-report.model.js";
import AdminAuditLog from "../src/modules/admin/audit/models/admin-audit-log.model.js";
import SecurityEvent from "../src/modules/admin/security/models/security-event.model.js";

const ALL_PERMS = [
  "analytics.read",
  "analytics.export",
  "users.read",
  "groups.read",
  "calls.read",
  "reports.read",
  "stories.read",
  "notifications.read",
  "ai.analytics.read",
  "security.read",
  "audit.read",
  "sessions.read",
];

test("parseAnalyticsDateRange supports presets and validates custom range", () => {
  for (const preset of ["today", "7d", "14d", "30d", "90d", "this_month", "previous_month"]) {
    const r = parseAnalyticsDateRange({ preset });
    assert.ok(r.start instanceof Date);
    assert.ok(r.end instanceof Date);
    assert.ok(r.end >= r.start);
    assert.equal(r.labels.length, r.days);
    assert.equal(r.timezone, "UTC");
  }

  const custom = parseAnalyticsDateRange({
    preset: "custom",
    startDate: "2026-11-01",
    endDate: "2026-11-05",
  });
  assert.equal(custom.preset, "custom");
  assert.equal(custom.days, 5);
  assert.deepEqual(custom.labels, [
    "2026-11-01",
    "2026-11-02",
    "2026-11-03",
    "2026-11-04",
    "2026-11-05",
  ]);

  assert.throws(
    () =>
      parseAnalyticsDateRange({
        preset: "custom",
        startDate: "2026-11-10",
        endDate: "2026-11-01",
      }),
    /endDate must be on or after startDate/,
  );
});

test("escapeCsvCell neutralizes CSV formula injection", () => {
  assert.equal(escapeCsvCell("=cmd|'/C calc'!A0"), `"'=cmd|'/C calc'!A0"`);
  assert.equal(escapeCsvCell("+1+1"), `"'+1+1"`);
  assert.equal(escapeCsvCell("-1"), `"'-1"`);
  assert.equal(escapeCsvCell("@SUM(A1)"), `"'@SUM(A1)"`);
  assert.equal(escapeCsvCell('hello "world"'), `'"hello ""world"""'.slice(1, -1)`.includes("") ? `"hello ""world"""` : "");
});

test("getPlatformAnalytics handles empty datasets without NaN or fabricated metrics", async (t) => {
  const stubs = [];
  const stub = (obj, method, impl) => {
    const orig = obj[method];
    obj[method] = impl;
    stubs.push(() => {
      obj[method] = orig;
    });
  };
  t.after(() => {
    while (stubs.length) stubs.pop()();
  });

  const models = [
    User,
    Session,
    Message,
    GroupMessage,
    Group,
    Call,
    GroupCall,
    CallTelemetry,
    Story,
    Notification,
    Report,
    AIUsage,
    AIRequestLog,
    AIModerationReport,
    AdminAuditLog,
    SecurityEvent,
  ];
  for (const m of models) {
    stub(m, "countDocuments", async () => 0);
    stub(m, "aggregate", async () => []);
    if (m === User) {
      stub(m, "find", () => ({ select: () => ({ lean: async () => [] }) }));
    }
  }

  const res = await getPlatformAnalytics({
    query: { preset: "7d" },
    permissions: ALL_PERMS,
  });

  assert.equal(res.rangeDays, 7);
  assert.equal(res.kpis.totalUsers, 0);
  assert.equal(res.kpis.totalMessages, 0);
  assert.equal(res.kpis.e2eeAdoptionRate, 0);
  assert.equal(res.kpis.communitiesCount, null);
  assert.equal(res.kpis.aiEstimatedCostUsd, null);
  assert.equal(res.kpis.webRtcAvgPacketLossPercent, null);
  assert.equal(res.dataAvailability.communitiesSupported, false);
  assert.equal(res.dataAvailability.aiCostsTracked, false);
  assert.equal(res.dataAvailability.webRtcMediaQualityTracked, false);
  assert.equal(res.charts.activityHeatmap.matrix.length, 7);
  assert.equal(res.charts.activityHeatmap.matrix[0].length, 24);
  assert.equal(res.timeline.length, 7);
});

test("getPlatformAnalytics aggregates real counts, E2EE $or query, WebRTC telemetry & AI tokens", async (t) => {
  const stubs = [];
  const stub = (obj, method, impl) => {
    const orig = obj[method];
    obj[method] = impl;
    stubs.push(() => {
      obj[method] = orig;
    });
  };
  t.after(() => {
    while (stubs.length) stubs.pop()();
  });

  let e2eeQuerySeen = false;
  stub(Message, "countDocuments", async (filter = {}) => {
    if (Array.isArray(filter.$or) && filter.$or.some((c) => c.e2ee === true)) {
      e2eeQuerySeen = true;
      return 8;
    }
    return 10;
  });
  stub(GroupMessage, "countDocuments", async (filter = {}) => {
    if (Array.isArray(filter.$or) && filter.$or.some((c) => c.e2ee === true)) {
      return 2;
    }
    return 10;
  });

  for (const m of [Message, GroupMessage]) {
    stub(m, "aggregate", async () => []);
  }
  stub(User, "countDocuments", async () => 5);
  stub(User, "aggregate", async () => []);
  stub(User, "find", () => ({ select: () => ({ lean: async () => [] }) }));
  stub(Group, "countDocuments", async () => 3);
  stub(Group, "aggregate", async () => []);
  stub(Call, "countDocuments", async () => 4);
  stub(Call, "aggregate", async () => []);
  stub(GroupCall, "countDocuments", async () => 2);
  stub(GroupCall, "aggregate", async () => []);
  stub(CallTelemetry, "aggregate", async () => [
    { _id: null, avgPacketLoss: 1.25, avgRtt: 48.2, avgJitter: 6.4, samples: 12 },
  ]);
  stub(Story, "countDocuments", async () => 2);
  stub(Story, "aggregate", async () => []);
  stub(Notification, "aggregate", async () => [
    { _id: true, count: 6 },
    { _id: false, count: 4 },
  ]);
  stub(Report, "countDocuments", async () => 1);
  stub(Report, "aggregate", async () => []);
  stub(AIModerationReport, "countDocuments", async () => 0);
  stub(AIUsage, "aggregate", async () => []);
  stub(AIRequestLog, "countDocuments", async () => 5);
  stub(AIRequestLog, "aggregate", async (pipeline) => {
    const hasDayGroup = pipeline.some((p) => p.$group && p.$group._id && typeof p.$group._id === "object");
    if (hasDayGroup) return [];
    return [{ _id: null, total: 10, success: 9, failed: 1, inputTokens: 1000, outputTokens: 500, totalTokens: 1500 }];
  });
  stub(SecurityEvent, "countDocuments", async () => 3);
  stub(SecurityEvent, "aggregate", async () => []);
  stub(AdminAuditLog, "countDocuments", async () => 7);
  stub(AdminAuditLog, "aggregate", async () => []);
  stub(Session, "countDocuments", async () => 4);
  stub(Session, "aggregate", async () => []);

  const res = await getPlatformAnalytics({
    query: { preset: "14d" },
    permissions: ALL_PERMS,
  });

  assert.equal(e2eeQuerySeen, true);
  assert.equal(res.kpis.totalMessages, 20);
  assert.equal(res.kpis.e2eeMessagesCount, 10);
  assert.equal(res.kpis.e2eeAdoptionRate, 50);
  assert.equal(res.kpis.totalCalls, 6);
  assert.equal(res.kpis.notificationReadRate, 60);
  assert.equal(res.kpis.aiRequests, 10);
  assert.equal(res.kpis.aiTotalTokens, 1500);
  assert.equal(res.kpis.aiEstimatedCostUsd, null);
  assert.equal(res.kpis.webRtcAvgPacketLossPercent, 1.25);
  assert.equal(res.kpis.webRtcAvgRttMs, 48);
  assert.equal(res.dataAvailability.webRtcMediaQualityTracked, true);
  assert.equal(res.dataAvailability.aiTokensTracked, true);
  assert.equal(res.dataAvailability.aiCostsTracked, false);
});

test("getPlatformAnalytics enforces permission scoping", async (t) => {
  const stubs = [];
  const stub = (obj, method, impl) => {
    const orig = obj[method];
    obj[method] = impl;
    stubs.push(() => {
      obj[method] = orig;
    });
  };
  t.after(() => {
    while (stubs.length) stubs.pop()();
  });

  for (const m of [Message, GroupMessage]) {
    stub(m, "countDocuments", async () => 0);
    stub(m, "aggregate", async () => []);
  }

  const res = await getPlatformAnalytics({
    query: { preset: "7d" },
    permissions: [],
  });
  assert.equal(res.kpis.totalUsers, null);
  assert.equal(res.kpis.totalGroups, null);
  assert.equal(res.kpis.totalCalls, null);
  assert.equal(res.kpis.aiRequests, null);
  assert.equal(res.kpis.pendingReports, null);
});
