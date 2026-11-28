import { z } from "zod";
import { StatusCodes } from "http-status-codes";
import asyncHandler from "../../../middlewares/asyncHandler.middleware.js";
import ApiResponse from "../../../shared/responses/api-response.js";
import ApiError from "../../../shared/errors/api-error.js";
import Call from "../../calling/models/call.model.js";
import GroupCall from "../../calling/models/group-call.model.js";
import {
  getActiveCallsSnapshot,
  terminateActiveCallByAdmin,
} from "../../calling/signaling/callSignaling.js";
import {
  getActiveGroupCallsSnapshot,
  terminateGroupCallByGroup,
} from "../../calling/signaling/groupCallSignaling.js";
import { io } from "../../../infrastructure/socket/socket.js";
import { recordAuditLog } from "../audit/services/admin-audit.service.js";
import { emitAdminEvent } from "../socket/admin.socket.js";

export const terminateCallSchema = z.object({
  kind: z.enum(["direct", "group"]).default("direct"),
  reason: z.string().trim().min(3).max(300).optional(),
});

export const getCallsOverview = asyncHandler(async (req, res) => {
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));
  const { kind = "direct", status = "", type = "" } = req.query;

  const filter = {};
  if (status) filter.status = status;
  if (type && ["audio", "video"].includes(type)) filter.type = type;

  const activeDirect = getActiveCallsSnapshot();
  const activeGroup = getActiveGroupCallsSnapshot();

  const [
    directStatusAgg,
    directTypeAgg,
    groupStatusAgg,
    durationAgg,
    directTotal,
    groupTotal,
    records,
    recordsTotal,
  ] = await Promise.all([
    Call.aggregate([{ $group: { _id: "$status", count: { $sum: 1 } } }]),
    Call.aggregate([{ $group: { _id: "$type", count: { $sum: 1 } } }]),
    GroupCall.aggregate([{ $group: { _id: "$status", count: { $sum: 1 } } }]),
    Call.aggregate([
      { $match: { status: "completed", duration: { $gt: 0 } } },
      {
        $group: {
          _id: null,
          avgDurationSec: { $avg: "$duration" },
          totalDurationSec: { $sum: "$duration" },
          maxDurationSec: { $max: "$duration" },
        },
      },
    ]),
    Call.countDocuments({}),
    GroupCall.countDocuments({}),
    kind === "group"
      ? GroupCall.find(filter)
          .sort({ startedAt: -1 })
          .skip((page - 1) * limit)
          .limit(limit)
          .populate("groupId", "name avatar")
          .populate("startedBy", "fullName email username")
          .lean()
      : Call.find(filter)
          .sort({ startedAt: -1 })
          .skip((page - 1) * limit)
          .limit(limit)
          .populate("callerId", "fullName email username avatar")
          .populate("receiverId", "fullName email username avatar")
          .lean(),
    kind === "group" ? GroupCall.countDocuments(filter) : Call.countDocuments(filter),
  ]);

  const dur = durationAgg[0] || {
    avgDurationSec: 0,
    totalDurationSec: 0,
    maxDurationSec: 0,
  };

  return new ApiResponse(
    StatusCodes.OK,
    {
      summary: {
        activeDirectCallsCount: activeDirect.length,
        activeGroupCallsCount: activeGroup.length,
        totalDirectCalls: directTotal,
        totalGroupCalls: groupTotal,
        directByStatus: Object.fromEntries(directStatusAgg.map((s) => [s._id, s.count])),
        directByType: Object.fromEntries(directTypeAgg.map((t) => [t._id, t.count])),
        groupByStatus: Object.fromEntries(groupStatusAgg.map((g) => [g._id, g.count])),
        avgCompletedDurationSec: Math.round(dur.avgDurationSec || 0),
        totalCompletedDurationSec: Math.round(dur.totalDurationSec || 0),
        maxCompletedDurationSec: Math.round(dur.maxDurationSec || 0),
        turnConfigured: Boolean(process.env.TURN_URL || process.env.TURN_USERNAME),
        // Explicit nulls: RTP packet loss / jitter / MOS not persisted in database
        avgPacketLossPercent: null,
        avgJitterMs: null,
      },
      dataAvailability: {
        webRtcMediaQualityTracked: false,
        note: "Call history and active signaling states are real; RTP bitrate/jitter/packet-loss telemetry is peer-to-peer and not persisted.",
      },
      activeCalls: {
        direct: activeDirect,
        group: activeGroup,
      },
      history: {
        kind,
        items: records.map((r) => ({ ...r, id: String(r._id) })),
        pagination: {
          page,
          limit,
          total: recordsTotal,
          totalPages: Math.max(1, Math.ceil(recordsTotal / limit)),
        },
      },
    },
    "Call operations data fetched.",
  ).send(res);
});

export const getActiveCalls = asyncHandler(async (_req, res) => {
  return new ApiResponse(
    StatusCodes.OK,
    {
      direct: getActiveCallsSnapshot(),
      group: getActiveGroupCallsSnapshot(),
    },
    "Active calls snapshot fetched.",
  ).send(res);
});

export const terminateCall = asyncHandler(async (req, res) => {
  const { callId } = req.params;
  const { kind = "direct", reason = "Terminated by administrator" } = req.body || {};

  if (kind === "group") {
    const activeGroup = getActiveGroupCallsSnapshot().find(
      (g) => g.callId === callId || g.groupId === callId,
    );
    if (!activeGroup) {
      throw new ApiError(StatusCodes.NOT_FOUND, "Active group call not found.");
    }
    terminateGroupCallByGroup(io, activeGroup.groupId, reason);
  } else {
    const terminated = await terminateActiveCallByAdmin(io, callId, reason);
    if (!terminated) {
      throw new ApiError(StatusCodes.NOT_FOUND, "Active call not found.");
    }
  }

  await recordAuditLog({
    req,
    action: "call.terminate",
    targetType: "call",
    targetId: String(callId),
    reason,
    metadata: { kind },
  });

  emitAdminEvent("admin:calls", "admin:call:ended", {
    callId: String(callId),
    kind,
    terminatedByAdmin: true,
  });

  return new ApiResponse(
    StatusCodes.OK,
    { callId: String(callId), terminated: true },
    "Call terminated.",
  ).send(res);
});
