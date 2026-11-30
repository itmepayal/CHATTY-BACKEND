import mongoose from "mongoose";
import { z } from "zod";
import { StatusCodes } from "http-status-codes";
import asyncHandler from "../../../middlewares/asyncHandler.middleware.js";
import ApiResponse from "../../../shared/responses/api-response.js";
import ApiError from "../../../shared/errors/api-error.js";
import Call from "../../calling/models/call.model.js";
import GroupCall from "../../calling/models/group-call.model.js";
import User from "../../users/models/users.model.js";
import Group from "../../groups/models/group.model.js";
import {
  CALL_ACTIVE_STATUSES,
  CALL_TERMINAL_STATUSES,
  classifyCallQualityBand,
  getCallRuntimeConfig,
} from "../../calling/constants/call.constants.js";
import { getIceServersConfig } from "../../calling/services/call.service.js";
import {
  getCallSignalingHealthStatus,
  listPersistedActiveCalls,
} from "../../calling/services/call-lifecycle.service.js";
import {
  getActiveCallsSnapshot,
  terminateActiveCallByAdmin,
} from "../../calling/signaling/callSignaling.js";
import {
  getActiveGroupCallsSnapshot,
  terminateActiveGroupCallByAdmin,
} from "../../calling/signaling/groupCallSignaling.js";
import { io } from "../../../infrastructure/socket/socket.js";
import { recordAuditLog } from "../audit/services/admin-audit.service.js";
import { recordSecurityEvent } from "../security/services/security-event.service.js";
import { getPlatformSettings } from "../settings/settings.service.js";
import { emitAdminEvent } from "../socket/admin.socket.js";

export const endCallSchema = z.object({
  kind: z.enum(["direct", "group"]).optional(),
  reason: z
    .string()
    .trim()
    .min(3, "Termination reason must be at least 3 characters.")
    .max(300),
});

export const terminateCallSchema = z.object({
  kind: z.enum(["direct", "group"]).default("direct"),
  reason: z.string().trim().min(3).max(300).optional(),
});

const escapeRegex = (val) =>
  String(val || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const CSV_FORMULA_PREFIX_RE = /^[=+\-@\t\r]/;
const escapeCsvCell = (value) => {
  let str = value === null || value === undefined ? "" : String(value);
  if (CSV_FORMULA_PREFIX_RE.test(str)) {
    str = `'${str}`;
  }
  return `"${str.replace(/"/g, '""')}"`;
};

const parseDateWindow = ({ range = "7d", startDate, endDate } = {}) => {
  const now = new Date();
  let start = null;
  let end = now;

  if (startDate) {
    const parsedStart = new Date(startDate);
    if (!Number.isNaN(parsedStart.getTime())) start = parsedStart;
  }
  if (endDate) {
    const parsedEnd = new Date(endDate);
    if (!Number.isNaN(parsedEnd.getTime())) end = parsedEnd;
  }

  if (!start) {
    if (range === "24h") {
      start = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    } else if (range === "7d") {
      start = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    } else if (range === "30d") {
      start = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
    } else if (range === "90d") {
      start = new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000);
    }
  }

  let prevStart = null;
  let prevEnd = null;
  if (start && end) {
    const spanMs = Math.max(60_000, end.getTime() - start.getTime());
    prevEnd = new Date(start.getTime());
    prevStart = new Date(start.getTime() - spanMs);
  }

  return { range, start, end, prevStart, prevEnd };
};

const mergeLiveCalls = async () => {
  const memDirect = getActiveCallsSnapshot();
  const memGroup = getActiveGroupCallsSnapshot();
  const { directDocs, groupDocs } = await listPersistedActiveCalls();

  const directMap = new Map();
  for (const doc of directDocs) {
    const id = String(doc.callId || doc._id);
    directMap.set(id, {
      id: String(doc._id),
      callId: id,
      kind: "direct",
      callerId: String(doc.callerId?._id || doc.callerId || ""),
      receiverId: String(doc.receiverId?._id || doc.receiverId || ""),
      caller: doc.callerId && typeof doc.callerId === "object" ? doc.callerId : null,
      receiver:
        doc.receiverId && typeof doc.receiverId === "object" ? doc.receiverId : null,
      type: doc.type,
      state: doc.status,
      startedAt: doc.startedAt ? new Date(doc.startedAt).toISOString() : null,
      answeredAt: doc.answeredAt ? new Date(doc.answeredAt).toISOString() : null,
      lastHeartbeatAt: doc.lastHeartbeatAt
        ? new Date(doc.lastHeartbeatAt).toISOString()
        : null,
      connectionType: doc.connectionType || "unknown",
      qualitySummary: doc.qualitySummary || null,
    });
  }

  // Enrich / ensure in-memory calls missing populated user profiles
  const missingUserIds = new Set();
  for (const m of memDirect) {
    const id = String(m.callId);
    const existing = directMap.get(id);
    if (existing) {
      existing.state = m.state;
      if (m.answeredAt) existing.answeredAt = m.answeredAt;
      if (m.lastHeartbeatAt) existing.lastHeartbeatAt = m.lastHeartbeatAt;
    } else {
      missingUserIds.add(String(m.callerId));
      missingUserIds.add(String(m.receiverId));
      directMap.set(id, {
        id,
        callId: id,
        kind: "direct",
        callerId: String(m.callerId),
        receiverId: String(m.receiverId),
        caller: null,
        receiver: null,
        type: m.type,
        state: m.state,
        startedAt: m.startedAt,
        answeredAt: m.answeredAt,
        lastHeartbeatAt: m.lastHeartbeatAt || null,
        connectionType: "unknown",
        qualitySummary: null,
      });
    }
  }

  if (missingUserIds.size > 0) {
    const validIds = [...missingUserIds].filter((id) =>
      mongoose.Types.ObjectId.isValid(id),
    );
    if (validIds.length > 0) {
      const users = await User.find({ _id: { $in: validIds } })
        .select("fullName username email avatar status")
        .lean();
      const userById = new Map(users.map((u) => [String(u._id), u]));
      for (const entry of directMap.values()) {
        if (!entry.caller && entry.callerId) {
          entry.caller = userById.get(entry.callerId) || null;
        }
        if (!entry.receiver && entry.receiverId) {
          entry.receiver = userById.get(entry.receiverId) || null;
        }
      }
    }
  }

  const groupMap = new Map();
  for (const doc of groupDocs) {
    const id = String(doc.callId || doc._id);
    groupMap.set(id, {
      id: String(doc._id),
      callId: id,
      kind: "group",
      groupId: String(doc.groupId?._id || doc.groupId || ""),
      groupName: doc.groupId?.name || "Group Call",
      group: doc.groupId && typeof doc.groupId === "object" ? doc.groupId : null,
      startedBy: doc.startedBy?._id ? String(doc.startedBy._id) : String(doc.startedBy || ""),
      starter: doc.startedBy && typeof doc.startedBy === "object" ? doc.startedBy : null,
      hostId: doc.hostId?._id ? String(doc.hostId._id) : String(doc.hostId || doc.startedBy || ""),
      host: doc.hostId && typeof doc.hostId === "object" ? doc.hostId : null,
      type: doc.type,
      state: doc.status,
      startedAt: doc.startedAt ? new Date(doc.startedAt).toISOString() : null,
      answeredAt: doc.answeredAt ? new Date(doc.answeredAt).toISOString() : null,
      lastHeartbeatAt: doc.lastHeartbeatAt
        ? new Date(doc.lastHeartbeatAt).toISOString()
        : null,
      participantCount: Array.isArray(doc.participants) ? doc.participants.length : 1,
      participants: doc.participants || [],
      connectionType: doc.connectionType || "unknown",
      qualitySummary: doc.qualitySummary || null,
    });
  }

  const missingGroupIds = new Set();
  const missingStarterIds = new Set();
  for (const g of memGroup) {
    const id = String(g.callId);
    const existing = groupMap.get(id);
    if (existing) {
      existing.participantCount = g.participantCount || existing.participantCount;
      existing.hostId = g.hostId || existing.hostId;
      if (g.answeredAt) existing.answeredAt = g.answeredAt;
    } else {
      missingGroupIds.add(String(g.groupId));
      missingStarterIds.add(String(g.startedBy));
      groupMap.set(id, {
        id,
        callId: id,
        kind: "group",
        groupId: String(g.groupId),
        groupName: "Group Call",
        group: null,
        startedBy: String(g.startedBy),
        starter: null,
        hostId: String(g.hostId || g.startedBy),
        host: null,
        type: g.type,
        state: g.answeredAt ? "accepted" : "ringing",
        startedAt: g.startedAt,
        answeredAt: g.answeredAt || null,
        lastHeartbeatAt: null,
        participantCount: g.participantCount || 0,
        participants: g.participants || [],
        connectionType: "unknown",
        qualitySummary: null,
      });
    }
  }

  if (missingGroupIds.size > 0 || missingStarterIds.size > 0) {
    const [groups, starters] = await Promise.all([
      missingGroupIds.size > 0
        ? Group.find({
            _id: {
              $in: [...missingGroupIds].filter((id) =>
                mongoose.Types.ObjectId.isValid(id),
              ),
            },
          })
            .select("name avatar")
            .lean()
        : [],
      missingStarterIds.size > 0
        ? User.find({
            _id: {
              $in: [...missingStarterIds].filter((id) =>
                mongoose.Types.ObjectId.isValid(id),
              ),
            },
          })
            .select("fullName username email avatar")
            .lean()
        : [],
    ]);
    const gMap = new Map(groups.map((x) => [String(x._id), x]));
    const sMap = new Map(starters.map((x) => [String(x._id), x]));
    for (const entry of groupMap.values()) {
      if (!entry.group && gMap.has(entry.groupId)) {
        entry.group = gMap.get(entry.groupId);
        entry.groupName = entry.group.name;
      }
      if (!entry.starter && sMap.has(entry.startedBy)) {
        entry.starter = sMap.get(entry.startedBy);
      }
    }
  }

  return {
    direct: Array.from(directMap.values()),
    group: Array.from(groupMap.values()),
  };
};

const buildHistoryFilter = async ({
  kind = "direct",
  status = "",
  type = "",
  startDate = "",
  endDate = "",
  userSearch = "",
  endReason = "",
}) => {
  const filter = {};
  if (status) {
    const statuses = String(status)
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    filter.status = statuses.length > 1 ? { $in: statuses } : statuses[0];
  }
  if (type && ["audio", "video"].includes(type)) {
    filter.type = type;
  }
  if (endReason) {
    filter.endReason = new RegExp(escapeRegex(endReason.trim()), "i");
  }

  if (startDate || endDate) {
    filter.startedAt = {};
    if (startDate) {
      const sd = new Date(startDate);
      if (!Number.isNaN(sd.getTime())) filter.startedAt.$gte = sd;
    }
    if (endDate) {
      const ed = new Date(endDate);
      if (!Number.isNaN(ed.getTime())) filter.startedAt.$lte = ed;
    }
    if (Object.keys(filter.startedAt).length === 0) {
      delete filter.startedAt;
    }
  }

  if (userSearch && String(userSearch).trim()) {
    const q = String(userSearch).trim();
    const rx = new RegExp(escapeRegex(q), "i");
    const [matchedUsers, matchedGroups] = await Promise.all([
      User.find({
        $or: [{ fullName: rx }, { username: rx }, { email: rx }],
      })
        .select("_id")
        .limit(100)
        .lean(),
      kind === "group"
        ? Group.find({ name: rx }).select("_id").limit(100).lean()
        : [],
    ]);
    const userIds = matchedUsers.map((u) => u._id);
    const groupIds = matchedGroups.map((g) => g._id);
    const searchOr = [{ callId: rx }];
    if (mongoose.Types.ObjectId.isValid(q)) {
      searchOr.push({ _id: new mongoose.Types.ObjectId(q) });
    }
    if (kind === "group") {
      if (userIds.length) {
        searchOr.push({ startedBy: { $in: userIds } }, { participants: { $in: userIds } });
      }
      if (groupIds.length) {
        searchOr.push({ groupId: { $in: groupIds } });
      }
    } else if (userIds.length) {
      searchOr.push({ callerId: { $in: userIds } }, { receiverId: { $in: userIds } });
    }
    filter.$or = searchOr;
  }

  return filter;
};

const computePercentile = (sortedAsc, p) => {
  if (!sortedAsc.length) return null;
  const idx = Math.min(
    sortedAsc.length - 1,
    Math.max(0, Math.ceil((p / 100) * sortedAsc.length) - 1),
  );
  return Math.round(sortedAsc[idx]);
};

const computeSummaryMetrics = async ({ range = "7d", startDate, endDate, kind = "all" } = {}) => {
  const { start, end, prevStart, prevEnd } = parseDateWindow({ range, startDate, endDate });
  const dateFilter = start ? { startedAt: { $gte: start, $lte: end } } : {};
  const prevDateFilter =
    prevStart && prevEnd ? { startedAt: { $gte: prevStart, $lt: prevEnd } } : null;

  const now = new Date();
  const last24hDate = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const last7dDate = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);

  const includeDirect = kind !== "group";
  const includeGroup = kind !== "direct";

  const [
    settings,
    liveCalls,
    directStatusAgg,
    directTypeAgg,
    groupStatusAgg,
    groupTypeAgg,
    directDurations,
    groupDurations,
    directQualityDocs,
    groupQualityDocs,
    direct24h,
    group24h,
    direct7d,
    group7d,
    directReasonsAgg,
    groupReasonsAgg,
    directTimeRows,
    groupTimeRows,
    prevDirectStatusAgg,
    prevGroupStatusAgg,
  ] = await Promise.all([
    getPlatformSettings().catch(() => null),
    mergeLiveCalls(),
    includeDirect
      ? Call.aggregate([
          { $match: dateFilter },
          { $group: { _id: "$status", count: { $sum: 1 } } },
        ])
      : [],
    includeDirect
      ? Call.aggregate([
          { $match: dateFilter },
          { $group: { _id: "$type", count: { $sum: 1 } } },
        ])
      : [],
    includeGroup
      ? GroupCall.aggregate([
          { $match: dateFilter },
          { $group: { _id: "$status", count: { $sum: 1 } } },
        ])
      : [],
    includeGroup
      ? GroupCall.aggregate([
          { $match: dateFilter },
          { $group: { _id: "$type", count: { $sum: 1 } } },
        ])
      : [],
    includeDirect
      ? Call.find({ ...dateFilter, status: "completed", duration: { $gt: 0 } })
          .select("duration")
          .sort({ duration: 1 })
          .lean()
      : [],
    includeGroup
      ? GroupCall.find({ ...dateFilter, status: "completed", duration: { $gt: 0 } })
          .select("duration")
          .sort({ duration: 1 })
          .lean()
      : [],
    includeDirect
      ? Call.find({
          ...dateFilter,
          "qualitySummary.sampleCount": { $gt: 0 },
        })
          .select("startedAt connectionType qualitySummary")
          .lean()
      : [],
    includeGroup
      ? GroupCall.find({
          ...dateFilter,
          "qualitySummary.sampleCount": { $gt: 0 },
        })
          .select("startedAt connectionType qualitySummary")
          .lean()
      : [],
    Call.countDocuments({ startedAt: { $gte: last24hDate } }),
    GroupCall.countDocuments({ startedAt: { $gte: last24hDate } }),
    Call.countDocuments({ startedAt: { $gte: last7dDate } }),
    GroupCall.countDocuments({ startedAt: { $gte: last7dDate } }),
    includeDirect
      ? Call.aggregate([
          {
            $match: {
              ...dateFilter,
              status: { $in: ["failed", "rejected", "missed", "busy", "cancelled"] },
            },
          },
          {
            $project: {
              reason: {
                $cond: [
                  { $and: [{ $ne: ["$endReason", null] }, { $ne: ["$endReason", ""] }] },
                  "$endReason",
                  "$status",
                ],
              },
            },
          },
          { $group: { _id: "$reason", count: { $sum: 1 } } },
          { $sort: { count: -1 } },
          { $limit: 8 },
        ])
      : [],
    includeGroup
      ? GroupCall.aggregate([
          {
            $match: {
              ...dateFilter,
              status: { $in: ["failed", "rejected", "missed", "busy", "cancelled"] },
            },
          },
          {
            $project: {
              reason: {
                $cond: [
                  { $and: [{ $ne: ["$endReason", null] }, { $ne: ["$endReason", ""] }] },
                  "$endReason",
                  "$status",
                ],
              },
            },
          },
          { $group: { _id: "$reason", count: { $sum: 1 } } },
          { $sort: { count: -1 } },
          { $limit: 8 },
        ])
      : [],
    includeDirect
      ? Call.find(dateFilter).select("startedAt status duration").lean()
      : [],
    includeGroup
      ? GroupCall.find(dateFilter).select("startedAt status duration").lean()
      : [],
    prevDateFilter && includeDirect
      ? Call.aggregate([
          { $match: prevDateFilter },
          { $group: { _id: "$status", count: { $sum: 1 } } },
        ])
      : [],
    prevDateFilter && includeGroup
      ? GroupCall.aggregate([
          { $match: prevDateFilter },
          { $group: { _id: "$status", count: { $sum: 1 } } },
        ])
      : [],
  ]);

  const directByStatus = Object.fromEntries(directStatusAgg.map((s) => [s._id, s.count]));
  const directByType = Object.fromEntries(directTypeAgg.map((t) => [t._id, t.count]));
  const groupByStatus = Object.fromEntries(groupStatusAgg.map((s) => [s._id, s.count]));
  const groupByType = Object.fromEntries(groupTypeAgg.map((t) => [t._id, t.count]));

  const sumStatus = (st) => (directByStatus[st] || 0) + (groupByStatus[st] || 0);
  const completedCount = sumStatus("completed");
  const missedCount = sumStatus("missed");
  const rejectedCount = sumStatus("rejected");
  const cancelledCount = sumStatus("cancelled");
  const failedCount = sumStatus("failed");
  const busyCount = sumStatus("busy");
  const totalDirectCalls = Object.values(directByStatus).reduce((a, b) => a + b, 0);
  const totalGroupCalls = Object.values(groupByStatus).reduce((a, b) => a + b, 0);
  const totalCalls = totalDirectCalls + totalGroupCalls;

  const finishedAttemptCount =
    completedCount + missedCount + rejectedCount + cancelledCount + failedCount + busyCount;
  const successRatePercent =
    finishedAttemptCount > 0
      ? Math.round((completedCount / finishedAttemptCount) * 1000) / 10
      : null;

  const prevCombined = {};
  for (const row of [...prevDirectStatusAgg, ...prevGroupStatusAgg]) {
    prevCombined[row._id] = (prevCombined[row._id] || 0) + row.count;
  }
  const prevFinished = CALL_TERMINAL_STATUSES.reduce(
    (sum, st) => sum + (prevCombined[st] || 0),
    0,
  );
  const prevCompleted = prevCombined.completed || 0;
  const previousPeriodSuccessRatePercent =
    prevFinished > 0 ? Math.round((prevCompleted / prevFinished) * 1000) / 10 : null;
  const successRateDeltaPercent =
    successRatePercent !== null && previousPeriodSuccessRatePercent !== null
      ? Math.round((successRatePercent - previousPeriodSuccessRatePercent) * 10) / 10
      : null;

  const sortedDurations = [
    ...directDurations.map((d) => Number(d.duration) || 0),
    ...groupDurations.map((d) => Number(d.duration) || 0),
  ]
    .filter((d) => d > 0)
    .sort((a, b) => a - b);

  const avgCompletedDurationSec = sortedDurations.length
    ? Math.round(sortedDurations.reduce((a, b) => a + b, 0) / sortedDurations.length)
    : null;
  const totalCompletedDurationSec = sortedDurations.reduce((a, b) => a + b, 0);
  const maxCompletedDurationSec = sortedDurations.length
    ? sortedDurations[sortedDurations.length - 1]
    : 0;
  const p95CompletedDurationSec = computePercentile(sortedDurations, 95);

  const allQualityDocs = [...directQualityDocs, ...groupQualityDocs];
  let qualitySummary = null;
  let lastTelemetryAt = null;

  if (allQualityDocs.length > 0) {
    let rttSum = 0;
    let rttCount = 0;
    let jitterSum = 0;
    let jitterCount = 0;
    let lossSum = 0;
    let lossCount = 0;
    let bitrateSum = 0;
    let bitrateCount = 0;
    let inBitrateSum = 0;
    let inBitrateCount = 0;
    let outBitrateSum = 0;
    let outBitrateCount = 0;
    let availBitrateSum = 0;
    let availBitrateCount = 0;
    let fpsSum = 0;
    let fpsCount = 0;
    let scoreSum = 0;
    let scoreCount = 0;
    let relayedCount = 0;
    let directCount = 0;
    let latestUpdatedMs = 0;

    for (const doc of allQualityDocs) {
      const q = doc.qualitySummary || {};
      if (q.updatedAt) {
        const ts = new Date(q.updatedAt).getTime();
        if (!Number.isNaN(ts) && ts > latestUpdatedMs) latestUpdatedMs = ts;
      }
      if (Number.isFinite(q.avgRttMs)) {
        rttSum += q.avgRttMs;
        rttCount += 1;
      }
      if (Number.isFinite(q.avgJitterMs)) {
        jitterSum += q.avgJitterMs;
        jitterCount += 1;
      }
      if (Number.isFinite(q.packetLossPercent)) {
        lossSum += q.packetLossPercent;
        lossCount += 1;
      }
      if (Number.isFinite(q.bitrateKbps)) {
        bitrateSum += q.bitrateKbps;
        bitrateCount += 1;
      }
      if (Number.isFinite(q.incomingBitrateKbps)) {
        inBitrateSum += q.incomingBitrateKbps;
        inBitrateCount += 1;
      }
      if (Number.isFinite(q.outgoingBitrateKbps)) {
        outBitrateSum += q.outgoingBitrateKbps;
        outBitrateCount += 1;
      }
      if (Number.isFinite(q.availableOutgoingBitrateKbps)) {
        availBitrateSum += q.availableOutgoingBitrateKbps;
        availBitrateCount += 1;
      }
      if (Number.isFinite(q.video?.fps)) {
        fpsSum += q.video.fps;
        fpsCount += 1;
      }
      if (Number.isFinite(q.qualityScore)) {
        scoreSum += q.qualityScore;
        scoreCount += 1;
      }
      if (q.relayUsed || q.candidateType === "relayed" || doc.connectionType === "relayed") {
        relayedCount += 1;
      } else if (q.candidateType === "direct" || doc.connectionType === "direct") {
        directCount += 1;
      }
    }

    if (latestUpdatedMs > 0) {
      lastTelemetryAt = new Date(latestUpdatedMs).toISOString();
    }

    const avgRttMs = rttCount ? Math.round((rttSum / rttCount) * 10) / 10 : null;
    const avgJitterMs = jitterCount ? Math.round((jitterSum / jitterCount) * 10) / 10 : null;
    const packetLossPercent = lossCount ? Math.round((lossSum / lossCount) * 100) / 100 : null;

    qualitySummary = {
      sampleCallCount: allQualityDocs.length,
      avgRttMs,
      avgJitterMs,
      packetLossPercent,
      avgBitrateKbps: bitrateCount ? Math.round(bitrateSum / bitrateCount) : null,
      incomingBitrateKbps: inBitrateCount ? Math.round(inBitrateSum / inBitrateCount) : null,
      outgoingBitrateKbps: outBitrateCount ? Math.round(outBitrateSum / outBitrateCount) : null,
      availableOutgoingBitrateKbps: availBitrateCount
        ? Math.round(availBitrateSum / availBitrateCount)
        : null,
      avgFps: fpsCount ? Math.round((fpsSum / fpsCount) * 10) / 10 : null,
      avgQualityScore: scoreCount ? Math.round(scoreSum / scoreCount) : null,
      overallQualityBand: classifyCallQualityBand({
        rttMs: avgRttMs,
        jitterMs: avgJitterMs,
        packetLossPercent,
      }),
      audioQualityBand: classifyCallQualityBand({
        rttMs: avgRttMs,
        jitterMs: avgJitterMs,
        packetLossPercent,
      }),
      videoQualityBand: fpsCount
        ? classifyCallQualityBand({ rttMs: avgRttMs, jitterMs: avgJitterMs, packetLossPercent })
        : "unavailable",
      directConnectionCount: directCount,
      relayedConnectionCount: relayedCount,
      lastTelemetryAt,
    };
  }

  // Time buckets for charts
  const hourlyMode = range === "24h";
  const allTimeRows = [...directTimeRows, ...groupTimeRows];
  const bucketMap = new Map();
  const hourHistogram = Array.from({ length: 24 }, (_, hr) => ({
    hour: `${String(hr).padStart(2, "0")}:00`,
    count: 0,
  }));
  const durationBuckets = [
    { bucket: "< 1 min", count: 0 },
    { bucket: "1–5 min", count: 0 },
    { bucket: "5–15 min", count: 0 },
    { bucket: "15+ min", count: 0 },
  ];

  for (const row of allTimeRows) {
    const dt = row.startedAt ? new Date(row.startedAt) : null;
    if (!dt || Number.isNaN(dt.getTime())) continue;
    hourHistogram[dt.getUTCHours()].count += 1;

    const key = hourlyMode
      ? `${dt.toISOString().slice(0, 13)}:00`
      : dt.toISOString().slice(0, 10);
    if (!bucketMap.has(key)) {
      bucketMap.set(key, {
        label: hourlyMode ? `${key.slice(11, 16)}` : key.slice(5),
        sortKey: key,
        completed: 0,
        missed: 0,
        rejected: 0,
        cancelled: 0,
        failed: 0,
        busy: 0,
        total: 0,
      });
    }
    const b = bucketMap.get(key);
    b.total += 1;
    if (b[row.status] !== undefined) b[row.status] += 1;

    if (row.status === "completed" && row.duration > 0) {
      if (row.duration < 60) durationBuckets[0].count += 1;
      else if (row.duration < 300) durationBuckets[1].count += 1;
      else if (row.duration < 900) durationBuckets[2].count += 1;
      else durationBuckets[3].count += 1;
    }
  }

  const callsOverTime = Array.from(bucketMap.values()).sort((a, b) =>
    a.sortKey.localeCompare(b.sortKey),
  );

  // Quality time trend
  const qualityBucketMap = new Map();
  for (const doc of allQualityDocs) {
    const dt = doc.startedAt ? new Date(doc.startedAt) : null;
    if (!dt || Number.isNaN(dt.getTime())) continue;
    const key = hourlyMode ? `${dt.toISOString().slice(0, 13)}:00` : dt.toISOString().slice(0, 10);
    if (!qualityBucketMap.has(key)) {
      qualityBucketMap.set(key, {
        label: hourlyMode ? `${key.slice(11, 16)}` : key.slice(5),
        sortKey: key,
        rttSum: 0,
        rttN: 0,
        jitterSum: 0,
        jitterN: 0,
        scoreSum: 0,
        scoreN: 0,
      });
    }
    const qb = qualityBucketMap.get(key);
    const qs = doc.qualitySummary || {};
    if (Number.isFinite(qs.avgRttMs)) {
      qb.rttSum += qs.avgRttMs;
      qb.rttN += 1;
    }
    if (Number.isFinite(qs.avgJitterMs)) {
      qb.jitterSum += qs.avgJitterMs;
      qb.jitterN += 1;
    }
    if (Number.isFinite(qs.qualityScore)) {
      qb.scoreSum += qs.qualityScore;
      qb.scoreN += 1;
    }
  }
  const qualityTrend = Array.from(qualityBucketMap.values())
    .sort((a, b) => a.sortKey.localeCompare(b.sortKey))
    .map((qb) => ({
      label: qb.label,
      avgRttMs: qb.rttN ? Math.round((qb.rttSum / qb.rttN) * 10) / 10 : null,
      avgJitterMs: qb.jitterN ? Math.round((qb.jitterSum / qb.jitterN) * 10) / 10 : null,
      qualityScore: qb.scoreN ? Math.round(qb.scoreSum / qb.scoreN) : null,
      samples: Math.max(qb.rttN, qb.jitterN, qb.scoreN),
    }));

  // Combined end reasons
  const reasonCounts = new Map();
  for (const row of [...directReasonsAgg, ...groupReasonsAgg]) {
    reasonCounts.set(row._id, (reasonCounts.get(row._id) || 0) + row.count);
  }
  const endReasonBreakdown = Array.from(reasonCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([reason, count]) => ({ reason, count }));

  const iceMeta = getIceServersConfig(null);
  const signalingHealth = getCallSignalingHealthStatus();
  const runtimeCfg = getCallRuntimeConfig();

  const liveCount = liveCalls.direct.length + liveCalls.group.length;
  const activeWebRtcConnections =
    liveCalls.direct.filter((c) => c.state === "accepted" || c.state === "reconnecting").length +
    liveCalls.group.reduce(
      (sum, g) => sum + Math.max(0, Number(g.participantCount || 0) - 1),
      0,
    );
  const liveSampleTimestamps = [
    ...liveCalls.direct.map((c) =>
      c.qualitySummary?.sampleCount > 0 && c.qualitySummary?.updatedAt
        ? new Date(c.qualitySummary.updatedAt).getTime()
        : 0,
    ),
    ...liveCalls.group.map((g) =>
      g.qualitySummary?.sampleCount > 0 && g.qualitySummary?.updatedAt
        ? new Date(g.qualitySummary.updatedAt).getTime()
        : 0,
    ),
  ].filter((ts) => Number.isFinite(ts) && ts > 0);

  const latestLiveSampleTs = liveSampleTimestamps.length
    ? Math.max(...liveSampleTimestamps)
    : 0;
  const effectiveLastTelemetryAt =
    latestLiveSampleTs > 0
      ? new Date(latestLiveSampleTs).toISOString()
      : lastTelemetryAt;
  const telemetryStale =
    liveCount > 0 &&
    latestLiveSampleTs > 0 &&
    Date.now() - latestLiveSampleTs > runtimeCfg.telemetryStaleMs;
  const telemetryState =
    liveCount === 0
      ? qualitySummary
        ? "active"
        : "no_active_calls"
      : latestLiveSampleTs === 0
        ? "waiting_for_telemetry"
        : telemetryStale
          ? "stale"
          : "active";

  const audioCount = (directByType.audio || 0) + (groupByType.audio || 0);
  const videoCount = (directByType.video || 0) + (groupByType.video || 0);

  return {
    summary: {
      liveCount,
      activeDirectCallsCount: liveCalls.direct.length,
      activeGroupCallsCount: liveCalls.group.length,
      activeWebRtcConnections,
      failedConnections: failedCount,
      connectionSuccessRatePercent: successRatePercent,
      totalCalls,
      totalDirectCalls,
      totalGroupCalls,
      last24hCalls: direct24h + group24h,
      last7dCalls: direct7d + group7d,
      completedCount,
      missedCount,
      rejectedCount,
      cancelledCount,
      failedCount,
      busyCount,
      failedAndDroppedCount: failedCount + missedCount + rejectedCount,
      successRatePercent,
      previousPeriodSuccessRatePercent,
      successRateDeltaPercent,
      audioCount,
      videoCount,
      directByStatus,
      directByType,
      groupByStatus,
      groupByType,
      avgCompletedDurationSec,
      p95CompletedDurationSec,
      totalCompletedDurationSec,
      maxCompletedDurationSec,
      turnConfigured: iceMeta.turnConfigured,
      turnOperational: iceMeta.turnOperational,
      turnWarning: iceMeta.warning,
      callsEnabled: settings?.callsEnabled !== false,
      telemetryEnabled: runtimeCfg.telemetryEnabled,
      signalingHealth,
      avgJitterMs: qualitySummary?.avgJitterMs ?? null,
      avgPacketLossPercent: qualitySummary?.packetLossPercent ?? null,
      avgRttMs: qualitySummary?.avgRttMs ?? null,
      incomingBitrateKbps: qualitySummary?.incomingBitrateKbps ?? null,
      outgoingBitrateKbps: qualitySummary?.outgoingBitrateKbps ?? null,
      availableOutgoingBitrateKbps: qualitySummary?.availableOutgoingBitrateKbps ?? null,
      avgFps: qualitySummary?.avgFps ?? null,
      avgQualityScore: qualitySummary?.avgQualityScore ?? null,
      overallQualityBand: qualitySummary?.overallQualityBand ?? "unavailable",
      audioQualityBand: qualitySummary?.audioQualityBand ?? "unavailable",
      videoQualityBand: qualitySummary?.videoQualityBand ?? "unavailable",
      lastTelemetryAt: effectiveLastTelemetryAt,
      telemetryStale,
      telemetryState,
      qualityThresholds: runtimeCfg.qualityThresholds,
      qualitySummary,
    },
    charts: {
      callsOverTime,
      audioVsVideo: { audio: audioCount, video: videoCount },
      durationBuckets,
      peakCallHours: hourHistogram,
      endReasonBreakdown,
      qualityTrend,
    },
    dataAvailability: {
      webRtcMediaQualityTracked: Boolean(qualitySummary),
      turnConfigured: iceMeta.turnConfigured,
      turnOperational: iceMeta.turnOperational,
      note: qualitySummary
        ? "Aggregated privacy-safe WebRTC quality telemetry (RTT, jitter, packet loss, bitrate, relay state) is active. SDP/ICE/IPs and media streams are never recorded."
        : "Collecting data — aggregated privacy-safe quality telemetry will populate automatically once calls submit stats.",
    },
    activeCalls: liveCalls,
  };
};

export const getCallsSummary = asyncHandler(async (req, res) => {
  const { range = "7d", startDate, endDate, kind = "all" } = req.query;
  const result = await computeSummaryMetrics({ range, startDate, endDate, kind });

  return new ApiResponse(
    StatusCodes.OK,
    result,
    "Call operations summary fetched.",
  ).send(res);
});

export const getCallsOverview = asyncHandler(async (req, res) => {
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));
  const {
    kind = "direct",
    status = "",
    type = "",
    startDate = "",
    endDate = "",
    userSearch = "",
    endReason = "",
    sortBy = "startedAt",
    sortOrder = "desc",
    range = "7d",
  } = req.query;

  const resolvedSortField = ["startedAt", "duration", "status", "createdAt"].includes(
    sortBy,
  )
    ? sortBy
    : "startedAt";
  const resolvedSortDir = sortOrder === "asc" ? 1 : -1;
  const sortSpec = { [resolvedSortField]: resolvedSortDir, _id: -1 };

  const filter = await buildHistoryFilter({
    kind,
    status,
    type,
    startDate,
    endDate,
    userSearch,
    endReason,
  });

  const [metrics, records, recordsTotal] = await Promise.all([
    computeSummaryMetrics({ range, startDate, endDate, kind }),
    kind === "group"
      ? GroupCall.find(filter)
          .sort(sortSpec)
          .skip((page - 1) * limit)
          .limit(limit)
          .populate("groupId", "name avatar")
          .populate("startedBy hostId endedBy", "fullName email username avatar")
          .lean()
      : Call.find(filter)
          .sort(sortSpec)
          .skip((page - 1) * limit)
          .limit(limit)
          .populate("callerId", "fullName email username avatar")
          .populate("receiverId", "fullName email username avatar")
          .populate("endedBy", "fullName email username")
          .lean(),
    kind === "group" ? GroupCall.countDocuments(filter) : Call.countDocuments(filter),
  ]);

  const items = records.map((r) => ({
    ...r,
    id: String(r._id),
    kind: kind === "group" ? "group" : "direct",
  }));

  const pagination = {
    page,
    limit,
    total: recordsTotal,
    totalPages: Math.max(1, Math.ceil(recordsTotal / limit)),
  };

  return new ApiResponse(
    StatusCodes.OK,
    {
      ...metrics,
      items,
      pagination,
      history: {
        kind,
        items,
        pagination,
      },
    },
    "Call operations data fetched.",
  ).send(res);
});

export const getActiveCalls = asyncHandler(async (_req, res) => {
  const live = await mergeLiveCalls();
  return new ApiResponse(
    StatusCodes.OK,
    {
      ...live,
      total: live.direct.length + live.group.length,
    },
    "Active calls snapshot fetched.",
  ).send(res);
});

export const getCallDetails = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { kind } = req.query;
  const matchOr = [{ callId: String(id) }];
  if (mongoose.Types.ObjectId.isValid(id)) {
    matchOr.push({ _id: new mongoose.Types.ObjectId(id) });
  }

  let doc = null;
  let resolvedKind = kind === "group" ? "group" : "direct";

  if (kind !== "group") {
    doc = await Call.findOne({ $or: matchOr })
      .populate("callerId receiverId endedBy holdOwnerId", "fullName email username avatar status")
      .lean();
  }

  if (!doc && kind !== "direct") {
    doc = await GroupCall.findOne({ $or: matchOr })
      .populate("groupId", "name avatar")
      .populate("startedBy hostId endedBy participants", "fullName email username avatar status")
      .populate("participantEvents.userId", "fullName email username avatar")
      .lean();
    if (doc) resolvedKind = "group";
  }

  if (!doc) {
    throw new ApiError(StatusCodes.NOT_FOUND, "Call record not found.");
  }

  return new ApiResponse(
    StatusCodes.OK,
    {
      ...doc,
      id: String(doc._id),
      kind: resolvedKind,
    },
    "Call details fetched.",
  ).send(res);
});

const performAdminForceEnd = async (req, res, callIdParam) => {
  const { kind, reason = "Terminated by administrator" } = req.body || {};
  const id = String(callIdParam);

  // Determine kind & check if call already finished in DB (idempotent 409)
  const orClause = [{ callId: id }];
  if (mongoose.Types.ObjectId.isValid(id)) {
    orClause.push({ _id: new mongoose.Types.ObjectId(id) });
  }

  let directDoc = null;
  let groupDoc = null;
  if (kind !== "group") {
    directDoc = await Call.findOne({ $or: orClause }).lean();
  }
  if (kind !== "direct" && !directDoc) {
    groupDoc = await GroupCall.findOne({ $or: orClause }).lean();
  }

  const targetKind =
    kind ||
    (groupDoc ? "group" : "direct");

  const resolvedCallId =
    (directDoc?.callId || groupDoc?.callId || id);

  let terminated = false;
  if (targetKind === "group") {
    terminated = await terminateActiveGroupCallByAdmin(
      io,
      groupDoc?.groupId ? String(groupDoc.groupId) : resolvedCallId,
      reason,
      req.user?._id || null,
    );
    if (!terminated && resolvedCallId !== id) {
      terminated = await terminateActiveGroupCallByAdmin(
        io,
        id,
        reason,
        req.user?._id || null,
      );
    }
  } else {
    terminated = await terminateActiveCallByAdmin(
      io,
      resolvedCallId,
      reason,
      req.user?._id || null,
    );
  }

  if (!terminated) {
    const existingDoc = directDoc || groupDoc;
    if (existingDoc && CALL_TERMINAL_STATUSES.includes(existingDoc.status)) {
      throw new ApiError(
        StatusCodes.CONFLICT,
        "Call has already ended.",
      );
    }
    throw new ApiError(StatusCodes.NOT_FOUND, "Active call not found.");
  }

  await Promise.all([
    recordAuditLog({
      req,
      action: "call.force_end",
      targetType: "call",
      targetId: String(resolvedCallId),
      reason,
      metadata: { kind: targetKind },
    }),
    recordSecurityEvent({
      req,
      type: "admin_call_terminated",
      severity: "medium",
      actorType: "admin",
      userId: req.user?._id || null,
      email: req.user?.email || null,
      details: {
        targetId: String(resolvedCallId),
        targetType: targetKind,
        reason,
      },
    }),
  ]);

  emitAdminEvent("admin:calls", "admin:call:ended", {
    callId: String(resolvedCallId),
    kind: targetKind,
    terminatedByAdmin: true,
    endedByType: "admin",
    reason,
  });

  return new ApiResponse(
    StatusCodes.OK,
    {
      callId: String(resolvedCallId),
      kind: targetKind,
      terminated: true,
      endedByType: "admin",
      reason,
    },
    "Call force-ended by administrator.",
  ).send(res);
};

export const endCallByAdmin = asyncHandler(async (req, res) =>
  performAdminForceEnd(req, res, req.params.id),
);

export const terminateCall = asyncHandler(async (req, res) =>
  performAdminForceEnd(req, res, req.params.callId),
);

export const exportCallsCsv = asyncHandler(async (req, res) => {
  const {
    kind = "direct",
    status = "",
    type = "",
    startDate = "",
    endDate = "",
    userSearch = "",
    endReason = "",
  } = req.query;

  const filter = await buildHistoryFilter({
    kind,
    status,
    type,
    startDate,
    endDate,
    userSearch,
    endReason,
  });

  const rows = [];
  if (kind === "group") {
    const docs = await GroupCall.find(filter)
      .sort({ startedAt: -1 })
      .limit(5000)
      .populate("groupId", "name")
      .populate("startedBy endedBy", "fullName email username")
      .lean();
    for (const d of docs) {
      rows.push([
        d.callId || d._id,
        "group",
        d.type,
        d.status,
        d.groupId?.name || "Group",
        d.startedBy?.fullName || d.startedBy?.email || "",
        "",
        d.participants?.length || 0,
        d.duration || 0,
        d.startedAt ? new Date(d.startedAt).toISOString() : "",
        d.endedAt ? new Date(d.endedAt).toISOString() : "",
        d.endReason || "",
        d.endedByType || "",
        d.connectionType || d.qualitySummary?.candidateType || "unknown",
        d.qualitySummary?.qualityScore ?? "",
      ]);
    }
  } else {
    const docs = await Call.find(filter)
      .sort({ startedAt: -1 })
      .limit(5000)
      .populate("callerId receiverId endedBy", "fullName email username")
      .lean();
    for (const d of docs) {
      rows.push([
        d.callId || d._id,
        "direct",
        d.type,
        d.status,
        "",
        d.callerId?.fullName || d.callerId?.email || "",
        d.receiverId?.fullName || d.receiverId?.email || "",
        2,
        d.duration || 0,
        d.startedAt ? new Date(d.startedAt).toISOString() : "",
        d.endedAt ? new Date(d.endedAt).toISOString() : "",
        d.endReason || "",
        d.endedByType || "",
        d.connectionType || d.qualitySummary?.candidateType || "unknown",
        d.qualitySummary?.qualityScore ?? "",
      ]);
    }
  }

  await recordAuditLog({
    req,
    action: "call.export",
    targetType: "call",
    targetId: kind,
    reason: `Exported ${rows.length} call records as CSV`,
    metadata: { kind, count: rows.length, status, type },
  });

  const headers = [
    "Call ID",
    "Category",
    "Media Type",
    "Status",
    "Group",
    "Caller / Starter",
    "Receiver",
    "Participants",
    "Duration (sec)",
    "Started At",
    "Ended At",
    "End Reason",
    "Ended By Type",
    "Connection Type",
    "Quality Score",
  ];

  const csvLines = [
    headers.map(escapeCsvCell).join(","),
    ...rows.map((r) => r.map(escapeCsvCell).join(",")),
  ];

  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader(
    "Content-Disposition",
    `attachment; filename="chatty-${kind === "group" ? "group" : "direct"}-calls-export.csv"`,
  );
  return res.status(StatusCodes.OK).send(csvLines.join("\r\n"));
});
