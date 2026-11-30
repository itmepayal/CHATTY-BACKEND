import test from "node:test";
import assert from "node:assert/strict";
import { getDashboardOverview } from "../src/modules/admin/dashboard/admin-dashboard.service.js";
import User from "../src/modules/users/models/users.model.js";
import Session from "../src/modules/auth/models/session.model.js";
import Message from "../src/modules/messaging/models/message.model.js";
import GroupMessage from "../src/modules/groups/models/group-message.model.js";
import Group from "../src/modules/groups/models/group.model.js";
import Call from "../src/modules/calling/models/call.model.js";
import GroupCall from "../src/modules/calling/models/group-call.model.js";
import CallTelemetry from "../src/modules/calling/models/call-telemetry.model.js";
import Report from "../src/modules/messaging/models/report.model.js";
import Story from "../src/modules/stories/models/story.model.js";
import AIUsage from "../src/modules/ai/models/ai-usage.model.js";
import { AIRequestLog } from "../src/modules/ai/models/ai-request-log.model.js";
import { AIModerationReport } from "../src/modules/ai/models/ai-moderation-report.model.js";
import AdminAuditLog from "../src/modules/admin/audit/models/admin-audit-log.model.js";
import AdminInvitation from "../src/modules/admin/admins/admin-invitation.model.js";
import SecurityEvent from "../src/modules/admin/security/models/security-event.model.js";

const ALL_PERMS = [
  "dashboard.read",
  "users.read",
  "admins.read",
  "analytics.read",
  "groups.read",
  "calls.read",
  "reports.read",
  "sessions.read",
  "stories.read",
  "ai.analytics.read",
  "audit.read",
  "security.read",
  "system.health.read",
];

const mockFindChain = (result = []) => {
  const chain = {
    sort: () => chain,
    limit: () => chain,
    populate: () => chain,
    lean: async () => result,
  };
  return chain;
};

test("getDashboardOverview computes real E2EE ($or), WebRTC telemetry, AI tokens, and platformHealth", async (t) => {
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

  let e2eeOrUsed = false;
  let nonDeletedGroupFilterUsed = false;

  stub(User, "countDocuments", async () => 12);
  stub(User, "aggregate", async () => []);
  stub(AdminInvitation, "countDocuments", async () => 1);
  stub(Message, "countDocuments", async (f = {}) => {
    if (Array.isArray(f.$or) && f.$or.some((x) => x.e2ee === true)) {
      e2eeOrUsed = true;
      return 6;
    }
    return 10;
  });
  stub(Message, "aggregate", async () => []);
  stub(GroupMessage, "countDocuments", async (f = {}) => {
    if (Array.isArray(f.$or) && f.$or.some((x) => x.e2ee === true)) {
      return 4;
    }
    return 10;
  });
  stub(GroupMessage, "aggregate", async () => []);
  stub(Group, "countDocuments", async (f = {}) => {
    if (f.status && f.status.$ne === "deleted") {
      nonDeletedGroupFilterUsed = true;
      return 5;
    }
    return 2;
  });
  stub(Call, "countDocuments", async () => 3);
  stub(Call, "aggregate", async () => []);
  stub(Call, "find", () => mockFindChain([]));
  stub(GroupCall, "countDocuments", async () => 2);
  stub(GroupCall, "aggregate", async () => []);
  stub(GroupCall, "find", () => mockFindChain([]));
  stub(CallTelemetry, "aggregate", async () => [
    { _id: null, avgPacketLoss: 0.75, avgRtt: 42.1, avgJitter: 4.3, lastSampledAt: new Date(), samples: 8 },
  ]);
  stub(Report, "countDocuments", async () => 2);
  stub(Report, "aggregate", async () => []);
  stub(Report, "find", () => mockFindChain([]));
  stub(AIModerationReport, "countDocuments", async () => 1);
  stub(Session, "countDocuments", async () => 9);
  stub(Story, "countDocuments", async () => 3);
  stub(AIUsage, "aggregate", async () => []);
  stub(AIRequestLog, "countDocuments", async () => 4);
  stub(AIRequestLog, "aggregate", async (pipeline) => {
    const isDaily = pipeline.some((p) => p.$group && p.$group._id && typeof p.$group._id === "object");
    if (isDaily) return [];
    return [{ _id: null, totalRequests: 14, successfulRequests: 12, failedRequests: 2, inputTokens: 800, outputTokens: 400, totalTokens: 1200 }];
  });
  stub(AdminAuditLog, "find", () => mockFindChain([]));
  stub(SecurityEvent, "find", () => mockFindChain([]));

  const res = await getDashboardOverview({ permissions: ALL_PERMS });

  assert.equal(e2eeOrUsed, true);
  assert.equal(nonDeletedGroupFilterUsed, true);
  assert.equal(res.kpis.totalMessages, 20);
  assert.equal(res.kpis.e2eeMessagesCount, 10);
  assert.equal(res.kpis.e2eeAdoptionRate, 50);
  assert.equal(res.kpis.totalGroups, 5);
  assert.equal(res.kpis.aiRequestsMonth, 14);
  assert.equal(res.kpis.aiTotalTokensMonth, 1200);
  assert.equal(res.kpis.aiEstimatedCostUsd, null);
  assert.equal(res.kpis.webRtcPacketLossPercent, 0.75);
  assert.equal(res.kpis.webRtcAvgRttMs, 42);
  assert.equal(res.kpis.communitiesCount, null);
  assert.equal(res.dataAvailability.communitiesSupported, false);
  assert.equal(res.dataAvailability.webRtcMediaQualityTracked, true);
  assert.equal(res.dataAvailability.aiTokensTracked, true);
  assert.equal(res.platformHealth.api, "healthy");
  assert.equal(res.charts.dailyActivity7d.length, 7);
});

test("getDashboardOverview scopes sections strictly to permissions", async () => {
  const res = await getDashboardOverview({ permissions: [] });
  assert.equal(res.kpis.totalUsers, null);
  assert.equal(res.kpis.totalMessages, null);
  assert.equal(res.kpis.totalGroups, null);
  assert.equal(res.kpis.activeCalls, null);
  assert.equal(res.kpis.activeSessions, null);
  assert.equal(res.kpis.pendingReports, null);
  assert.equal(res.kpis.aiRequestsMonth, null);
  assert.equal(res.visibleSections.users, false);
});
