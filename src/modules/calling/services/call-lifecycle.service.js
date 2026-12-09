import os from "os";
import mongoose from "mongoose";
import Call from "../models/call.model.js";
import GroupCall from "../models/group-call.model.js";
import CallJobLock from "../models/call-job-lock.model.js";
import CallTelemetry from "../models/call-telemetry.model.js";
import { emitAdminEvent } from "../../admin/socket/admin.socket.js";
import { toObjectId } from "../../../shared/utils/object-id.util.js";
import {
  CALL_ACTIVE_STATUSES,
  CALL_CONNECTION_TYPE,
  CALL_END_ACTOR_TYPE,
  CALL_LIMITS,
  CALL_LIVE_STATUS,
  CALL_STATUS,
  CALL_TERMINAL_STATUSES,
  classifyCallQualityBand,
  computeCallQualityScore,
  getCallRuntimeConfig,
} from "../constants/call.constants.js";
import { trackActivity } from "../../badges/services/achievement-engine.service.js";

const lastTelemetrySampleMeta = new Map();

const INSTANCE_ID = `${os.hostname()}-${process.pid}`;
const SENSITIVE_SIGNAL_PATTERN =
  /(\b\d{1,3}(?:\.\d{1,3}){3}\b|a=candidate|v=0\s|m=audio|m=video|ice-ufrag|ice-pwd|fingerprint:)/i;

let distributedAdapter = null;
let sweeperTimer = null;
let ioRef = null;
let lastSweepAt = null;
let lastReconcileAt = null;
let lastReconcileSummary = { directRecovered: 0, groupRecovered: 0 };

/**
 * Optional external distributed coordination hook (e.g. Redis pub/sub or adapter)
 * when external infrastructure attaches one. MongoDB CallJobLock remains default.
 */
export const registerDistributedCallAdapter = (adapter) => {
  distributedAdapter = adapter || null;
};

export const getDistributedCoordinationMode = () => {
  if (distributedAdapter?.mode) return distributedAdapter.mode;
  if (process.env.REDIS_URL) return "redis-configured";
  return "mongodb-lease";
};

export const acquireDistributedLock = async (
  lockKey,
  ttlMs = 12_000,
  ownerId = INSTANCE_ID,
) => {
  if (typeof distributedAdapter?.acquireLock === "function") {
    return distributedAdapter.acquireLock(lockKey, ttlMs, ownerId);
  }

  const now = new Date();
  const expiresAt = new Date(now.getTime() + Math.max(1000, ttlMs));
  try {
    const doc = await CallJobLock.findOneAndUpdate(
      {
        _id: String(lockKey),
        $or: [{ expiresAt: { $lte: now } }, { ownerId }],
      },
      {
        $set: {
          ownerId,
          expiresAt,
          updatedAt: now,
        },
      },
      { upsert: true, new: true },
    ).lean();
    return Boolean(doc && doc.ownerId === ownerId);
  } catch (err) {
    // E11000 race means another instance acquired the lease cleanly
    if (err?.code === 11000) return false;
    return false;
  }
};

export const emitAdminCallLifecycleEvent = (eventName, payload = {}) => {
  try {
    const sanitized = { ...payload };
    delete sanitized.sdp;
    delete sanitized.candidate;
    delete sanitized.iceServers;
    delete sanitized.turnCredential;
    emitAdminEvent("admin:calls", eventName, {
      ...sanitized,
      emittedAt: new Date().toISOString(),
    });
  } catch {
    // Never break signaling when admin socket is absent (e.g. isolated unit tests)
  }
};

const makeTimelineEntry = ({
  state,
  actorId = null,
  actorType = CALL_END_ACTOR_TYPE.SYSTEM,
  reason = "",
  at = new Date(),
}) => ({
  state: String(state).slice(0, 40),
  at,
  actorId: actorId && mongoose.Types.ObjectId.isValid(actorId) ? toObjectId(actorId) : null,
  actorType: Object.values(CALL_END_ACTOR_TYPE).includes(actorType)
    ? actorType
    : CALL_END_ACTOR_TYPE.SYSTEM,
  reason: String(reason || "").slice(0, 120),
});

export const persistDirectCallInitiated = async ({
  callId,
  callerId,
  receiverId,
  type,
  status = CALL_LIVE_STATUS.RINGING,
  startedAt = new Date(),
  reason = "invite-sent",
}) => {
  if (!callId) return null;
  const now = new Date(startedAt);
  const callerObjId = toObjectId(callerId);
  const receiverObjId = toObjectId(receiverId);
  if (!callerObjId || !receiverObjId) return null;

  try {
    const doc = await Call.findOneAndUpdate(
      { callId: String(callId) },
      {
        $setOnInsert: {
          callId: String(callId),
          callerId: callerObjId,
          receiverId: receiverObjId,
          type,
          status,
          startedAt: now,
          lastHeartbeatAt: now,
          timeline: [
            makeTimelineEntry({
              state: status,
              actorId: callerObjId,
              actorType: CALL_END_ACTOR_TYPE.USER,
              reason,
              at: now,
            }),
          ],
        },
      },
      { upsert: true, new: true, runValidators: true },
    ).lean();
    return doc;
  } catch (err) {
    if (err?.code === 11000) {
      return Call.findOne({ callId: String(callId) }).lean();
    }
    throw err;
  }
};

export const transitionDirectCallRecord = async ({
  callId,
  expectedStatuses = CALL_ACTIVE_STATUSES,
  nextStatus,
  actorId = null,
  actorType = CALL_END_ACTOR_TYPE.USER,
  reason = "",
  patch = {},
}) => {
  if (!callId || !nextStatus) return null;
  const now = new Date();
  const entry = makeTimelineEntry({
    state: nextStatus,
    actorId,
    actorType,
    reason,
    at: now,
  });

  const update = {
    $set: {
      status: nextStatus,
      lastHeartbeatAt: now,
      ...patch,
    },
    $push: {
      timeline: {
        $each: [entry],
        $slice: -CALL_LIMITS.MAX_TIMELINE_ENTRIES,
      },
    },
  };

  if (nextStatus === CALL_LIVE_STATUS.RECONNECTING) {
    update.$inc = { reconnectCount: 1 };
    if (!patch.reconnectingAt) {
      update.$set.reconnectingAt = now;
    }
  }

  return Call.findOneAndUpdate(
    {
      callId: String(callId),
      status: { $in: expectedStatuses },
    },
    update,
    { new: true, runValidators: true },
  ).lean();
};

export const finalizeDirectCallRecord = async ({
  callId,
  callerId,
  receiverId,
  type,
  status,
  startedAt,
  answeredAt = null,
  endedAt = new Date(),
  duration = 0,
  activeDuration = 0,
  holdDuration = 0,
  holdCycles = 0,
  holdOwnerId = null,
  holdStartedAt = null,
  holdStateVersion = 0,
  endedBy = null,
  endedByType = CALL_END_ACTOR_TYPE.USER,
  endReason = "",
  seen = false,
}) => {
  if (!callId) return null;
  const terminalStatus = CALL_TERMINAL_STATUSES.includes(status)
    ? status
    : CALL_STATUS.COMPLETED;
  const endDate = endedAt instanceof Date ? endedAt : new Date(endedAt);
  const startDate = startedAt instanceof Date ? startedAt : new Date(startedAt || endDate);

  const entry = makeTimelineEntry({
    state: terminalStatus,
    actorId: endedBy,
    actorType: endedByType,
    reason: endReason || terminalStatus,
    at: endDate,
  });

  const activeUpdate = await Call.findOneAndUpdate(
    {
      callId: String(callId),
      status: { $in: CALL_ACTIVE_STATUSES },
    },
    {
      $set: {
        status: terminalStatus,
        startedAt: startDate,
        answeredAt: answeredAt || null,
        endedAt: endDate,
        duration: Math.max(0, Number(duration) || 0),
        activeDuration: Math.max(0, Number(activeDuration) || 0),
        holdDuration: Math.max(0, Number(holdDuration) || 0),
        holdCycles: Math.max(0, Number(holdCycles) || 0),
        holdOwnerId: holdOwnerId ? toObjectId(holdOwnerId) : null,
        holdStartedAt: holdStartedAt || null,
        holdStateVersion: Math.max(0, Number(holdStateVersion) || 0),
        endedBy: endedBy ? toObjectId(endedBy) : null,
        endedByType: Object.values(CALL_END_ACTOR_TYPE).includes(endedByType)
          ? endedByType
          : CALL_END_ACTOR_TYPE.USER,
        endReason: String(endReason || "").slice(0, 120),
        seen: Boolean(seen),
        seenAt: seen ? endDate : undefined,
        lastHeartbeatAt: endDate,
      },
      $push: {
        timeline: {
          $each: [entry],
          $slice: -CALL_LIMITS.MAX_TIMELINE_ENTRIES,
        },
      },
    },
    { new: true, runValidators: true },
  );

  if (activeUpdate) {
    if (terminalStatus === CALL_STATUS.COMPLETED && answeredAt) {
      const callKind = type === "video" ? "video_calls_completed" : "voice_calls_completed";
      for (const uid of new Set([String(callerId), String(receiverId)].filter(Boolean))) {
        trackActivity(uid, "calls_completed", 1);
        trackActivity(uid, callKind, 1);
      }
    }
    return activeUpdate;
  }

  const existing = await Call.findOne({ callId: String(callId) });
  if (existing) {
    if (CALL_ACTIVE_STATUSES.includes(existing.status)) {
      const retryUpdate = await Call.findOneAndUpdate(
        { callId: String(callId), status: { $in: CALL_ACTIVE_STATUSES } },
        {
          $set: {
            status: terminalStatus,
            endedAt: endDate,
            duration: Math.max(0, Number(duration) || 0),
            activeDuration: Math.max(0, Number(activeDuration) || 0),
            holdDuration: Math.max(0, Number(holdDuration) || 0),
            endedBy: endedBy ? toObjectId(endedBy) : null,
            endedByType: Object.values(CALL_END_ACTOR_TYPE).includes(endedByType)
              ? endedByType
              : CALL_END_ACTOR_TYPE.USER,
            endReason: String(endReason || "").slice(0, 120),
          },
        },
        { new: true, runValidators: true },
      );
      if (retryUpdate) {
        if (terminalStatus === CALL_STATUS.COMPLETED && answeredAt) {
          const callKind = type === "video" ? "video_calls_completed" : "voice_calls_completed";
          for (const uid of new Set([String(callerId), String(receiverId)].filter(Boolean))) {
            trackActivity(uid, "calls_completed", 1);
            trackActivity(uid, callKind, 1);
          }
        }
        return retryUpdate;
      }
    }
    return existing;
  }

  const callerObjId = toObjectId(callerId);
  const receiverObjId = toObjectId(receiverId);
  if (!callerObjId || !receiverObjId) return null;

  try {
    return await Call.findOneAndUpdate(
      { callId: String(callId) },
      {
        $setOnInsert: {
          callId: String(callId),
          callerId: callerObjId,
          receiverId: receiverObjId,
          type,
          status: terminalStatus,
          startedAt: startDate,
          answeredAt: answeredAt || null,
          endedAt: endDate,
          duration: Math.max(0, Number(duration) || 0),
          activeDuration: Math.max(0, Number(activeDuration) || 0),
          holdDuration: Math.max(0, Number(holdDuration) || 0),
          holdCycles: Math.max(0, Number(holdCycles) || 0),
          holdOwnerId: holdOwnerId ? toObjectId(holdOwnerId) : null,
          holdStartedAt: holdStartedAt || null,
          holdStateVersion: Math.max(0, Number(holdStateVersion) || 0),
          endedBy: endedBy ? toObjectId(endedBy) : null,
          endedByType: Object.values(CALL_END_ACTOR_TYPE).includes(endedByType)
            ? endedByType
            : CALL_END_ACTOR_TYPE.USER,
          endReason: String(endReason || "").slice(0, 120),
          seen: Boolean(seen),
          ...(seen ? { seenAt: endDate } : {}),
          readBy: [callerObjId],
          timeline: [entry],
        },
      },
      { upsert: true, new: true, runValidators: true },
    );
  } catch (err) {
    if (err?.code === 11000) {
      return Call.findOne({ callId: String(callId) });
    }
    throw err;
  }
};

export const persistGroupCallInitiated = async ({
  callId,
  groupId,
  startedBy,
  hostId,
  type,
  status = CALL_LIVE_STATUS.RINGING,
  participants = [],
  startedAt = new Date(),
}) => {
  if (!callId) return null;
  const now = new Date(startedAt);
  const groupObjId = toObjectId(groupId);
  const starterObjId = toObjectId(startedBy);
  const hostObjId = toObjectId(hostId || startedBy);
  const participantIds = [
    ...new Set(participants.map((p) => String(p)).filter(Boolean)),
  ]
    .map(toObjectId)
    .filter(Boolean);

  try {
    return await GroupCall.findOneAndUpdate(
      { callId: String(callId) },
      {
        $setOnInsert: {
          callId: String(callId),
          groupId: groupObjId,
          startedBy: starterObjId,
          hostId: hostObjId,
          type,
          status,
          startedAt: now,
          lastHeartbeatAt: now,
          participants: participantIds,
          maxParticipants: Math.max(1, participantIds.length),
          participantEvents: starterObjId
            ? [{ userId: starterObjId, event: "joined", at: now, reason: "started" }]
            : [],
          timeline: [
            makeTimelineEntry({
              state: status,
              actorId: starterObjId,
              actorType: CALL_END_ACTOR_TYPE.USER,
              reason: "group-call-started",
              at: now,
            }),
          ],
        },
      },
      { upsert: true, new: true, runValidators: true },
    ).lean();
  } catch (err) {
    if (err?.code === 11000) {
      return GroupCall.findOne({ callId: String(callId) }).lean();
    }
    throw err;
  }
};

export const recordGroupParticipantEvent = async ({
  callId,
  userId,
  event,
  reason = "",
  allParticipants = [],
  maxParticipants = 1,
  newHostId = null,
  becameAccepted = false,
}) => {
  if (!callId || !userId) return null;
  const now = new Date();
  const uid = toObjectId(userId);
  if (!uid) return null;

  const setPatch = {
    lastHeartbeatAt: now,
  };
  if (maxParticipants >= 1) {
    setPatch.maxParticipants = maxParticipants;
  }
  if (newHostId) {
    setPatch.hostId = toObjectId(newHostId);
  }
  if (becameAccepted) {
    setPatch.status = CALL_LIVE_STATUS.ACCEPTED;
    setPatch.answeredAt = now;
  }

  const update = {
    $set: setPatch,
    $push: {
      participantEvents: {
        $each: [{ userId: uid, event, at: now, reason: String(reason || "").slice(0, 120) }],
        $slice: -CALL_LIMITS.MAX_PARTICIPANT_EVENTS,
      },
    },
  };

  if (allParticipants.length > 0) {
    update.$addToSet = {
      participants: {
        $each: allParticipants.map(toObjectId).filter(Boolean),
      },
    };
  }

  return GroupCall.findOneAndUpdate(
    { callId: String(callId), status: { $in: CALL_ACTIVE_STATUSES } },
    update,
    { new: true },
  ).lean();
};

export const finalizeGroupCallRecord = async ({
  callId,
  groupId,
  startedBy,
  hostId = null,
  type,
  status,
  startedAt,
  answeredAt = null,
  endedAt = new Date(),
  duration = 0,
  participants = [],
  maxParticipants = 1,
  endedBy = null,
  endedByType = CALL_END_ACTOR_TYPE.USER,
  endReason = "",
  readBy = [],
}) => {
  if (!callId) return null;
  const terminalStatus = CALL_TERMINAL_STATUSES.includes(status)
    ? status
    : CALL_STATUS.COMPLETED;
  const endDate = endedAt instanceof Date ? endedAt : new Date(endedAt);
  const startDate = startedAt instanceof Date ? startedAt : new Date(startedAt || endDate);

  const entry = makeTimelineEntry({
    state: terminalStatus,
    actorId: endedBy,
    actorType: endedByType,
    reason: endReason || terminalStatus,
    at: endDate,
  });

  const participantIds = [...new Set(participants.map((p) => String(p)).filter(Boolean))]
    .map(toObjectId)
    .filter(Boolean);

  const activeUpdate = await GroupCall.findOneAndUpdate(
    {
      callId: String(callId),
      status: { $in: CALL_ACTIVE_STATUSES },
    },
    {
      $set: {
        status: terminalStatus,
        hostId: hostId ? toObjectId(hostId) : null,
        answeredAt: answeredAt || null,
        endedAt: endDate,
        duration: Math.max(0, Number(duration) || 0),
        maxParticipants: Math.max(1, Number(maxParticipants) || 1),
        endedBy: endedBy ? toObjectId(endedBy) : null,
        endedByType: Object.values(CALL_END_ACTOR_TYPE).includes(endedByType)
          ? endedByType
          : CALL_END_ACTOR_TYPE.USER,
        endReason: String(endReason || "").slice(0, 120),
        lastHeartbeatAt: endDate,
      },
      ...(participantIds.length
        ? { $addToSet: { participants: { $each: participantIds } } }
        : {}),
      $push: {
        timeline: {
          $each: [entry],
          $slice: -CALL_LIMITS.MAX_TIMELINE_ENTRIES,
        },
      },
    },
    { new: true, runValidators: true },
  );

  if (activeUpdate) {
    if (terminalStatus === CALL_STATUS.COMPLETED && answeredAt) {
      const uids = new Set([startedBy, ...participantIds].map((id) => String(id)).filter(Boolean));
      for (const uid of uids) {
        trackActivity(uid, "calls_completed", 1);
        trackActivity(uid, "group_calls_completed", 1);
      }
    }
    return activeUpdate;
  }

  const existing = await GroupCall.findOne({ callId: String(callId) });
  if (existing) return existing;

  const groupObjId = toObjectId(groupId);
  const starterObjId = toObjectId(startedBy);
  if (!groupObjId || !starterObjId) return null;

  try {
    return await GroupCall.findOneAndUpdate(
      { callId: String(callId) },
      {
        $setOnInsert: {
          callId: String(callId),
          groupId: groupObjId,
          startedBy: starterObjId,
          hostId: hostId ? toObjectId(hostId) : starterObjId,
          type,
          status: terminalStatus,
          startedAt: startDate,
          answeredAt: answeredAt || null,
          endedAt: endDate,
          duration: Math.max(0, Number(duration) || 0),
          participants: participantIds,
          maxParticipants: Math.max(1, Number(maxParticipants) || 1),
          endedBy: endedBy ? toObjectId(endedBy) : null,
          endedByType: Object.values(CALL_END_ACTOR_TYPE).includes(endedByType)
            ? endedByType
            : CALL_END_ACTOR_TYPE.USER,
          endReason: String(endReason || "").slice(0, 120),
          readBy: readBy.map(toObjectId).filter(Boolean),
          timeline: [entry],
        },
      },
      { upsert: true, new: true, runValidators: true },
    );
  } catch (err) {
    if (err?.code === 11000) {
      return GroupCall.findOne({ callId: String(callId) });
    }
    throw err;
  }
};

export const touchCallHeartbeat = async (callId, kind = "direct") => {
  if (!callId) return null;
  const now = new Date();
  const Model = kind === "group" ? GroupCall : Call;
  return Model.updateOne(
    { callId: String(callId), status: { $in: CALL_ACTIVE_STATUSES } },
    { $set: { lastHeartbeatAt: now } },
  );
};

const clampOptionalMetric = (value, min, max) => {
  if (value === undefined || value === null || value === "") return null;
  const num = Number(value);
  if (!Number.isFinite(num)) return null;
  return Math.min(max, Math.max(min, Math.round(num * 100) / 100));
};

const checkProhibitedKeysDeep = (obj, depth = 0) => {
  if (!obj || typeof obj !== "object" || depth > 3) return null;
  for (const [key, val] of Object.entries(obj)) {
    if (
      ["ip", "address", "candidate", "sdp", "iceCandidate", "localIp", "remoteIp"].includes(
        key,
      )
    ) {
      return `Prohibited field ${key}`;
    }
    if (typeof val === "string" && SENSITIVE_SIGNAL_PATTERN.test(val)) {
      return `Prohibited raw WebRTC detail in ${key}`;
    }
    if (val && typeof val === "object" && !Array.isArray(val)) {
      const nested = checkProhibitedKeysDeep(val, depth + 1);
      if (nested) return nested;
    }
  }
  return null;
};

const cleanShortText = (val, maxLen = 32, fallback = null) => {
  if (typeof val !== "string") return fallback;
  const cleaned = val.replace(/[^a-zA-Z0-9_.\-/]/g, "").slice(0, maxLen);
  return cleaned || fallback;
};

export const sanitizeAndValidateTelemetryPayload = (raw = {}) => {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { valid: false, reason: "Invalid telemetry payload" };
  }

  if (JSON.stringify(raw).length > 8192) {
    return { valid: false, reason: "Telemetry payload exceeds maximum size" };
  }

  const prohibited = checkProhibitedKeysDeep(raw);
  if (prohibited) {
    return { valid: false, reason: prohibited };
  }

  const connRaw = raw.connection && typeof raw.connection === "object" ? raw.connection : {};
  const audioRaw = raw.audio && typeof raw.audio === "object" ? raw.audio : {};
  const videoRaw = raw.video && typeof raw.video === "object" ? raw.video : {};

  const candidateTypeRaw = String(
    raw.candidateType || connRaw.candidateType || "unknown",
  ).toLowerCase();
  const candidateType = Object.values(CALL_CONNECTION_TYPE).includes(candidateTypeRaw)
    ? candidateTypeRaw
    : raw.relayUsed === true || connRaw.relayUsed === true
      ? CALL_CONNECTION_TYPE.RELAYED
      : CALL_CONNECTION_TYPE.UNKNOWN;

  const relayUsed =
    raw.relayUsed === true ||
    connRaw.relayUsed === true ||
    candidateType === CALL_CONNECTION_TYPE.RELAYED;

  const connectionState =
    cleanShortText(
      raw.connectionState || connRaw.peerConnectionState,
      32,
      "unknown",
    ) || "unknown";

  const sampledAtDate = raw.sampledAt ? new Date(raw.sampledAt) : new Date();
  const sampledAt = Number.isNaN(sampledAtDate.getTime()) ? new Date() : sampledAtDate;
  const seq = Number.isInteger(Number(raw.seq)) && Number(raw.seq) >= 0 ? Number(raw.seq) : 0;
  const peerUserId =
    raw.peerUserId && mongoose.Types.ObjectId.isValid(raw.peerUserId)
      ? String(raw.peerUserId)
      : null;

  const incomingBitrateKbps = clampOptionalMetric(raw.incomingBitrateKbps, 0, 50_000);
  const outgoingBitrateKbps = clampOptionalMetric(raw.outgoingBitrateKbps, 0, 50_000);
  const availableOutgoingBitrateKbps = clampOptionalMetric(
    raw.availableOutgoingBitrateKbps,
    0,
    100_000,
  );
  const bitrateKbps =
    clampOptionalMetric(raw.bitrateKbps, 0, 100_000) ??
    (incomingBitrateKbps !== null && outgoingBitrateKbps !== null
      ? incomingBitrateKbps + outgoingBitrateKbps
      : incomingBitrateKbps ?? outgoingBitrateKbps ?? null);

  const rttMs = clampOptionalMetric(raw.rttMs ?? raw.avgRttMs, 0, 15_000);
  const jitterMs = clampOptionalMetric(
    raw.jitterMs ?? raw.avgJitterMs ?? audioRaw.jitterMs,
    0,
    5_000,
  );
  const packetLossPercent = clampOptionalMetric(raw.packetLossPercent, 0, 100);

  const audio = {
    packetsReceived: clampOptionalMetric(audioRaw.packetsReceived, 0, 1e9),
    packetsLost: clampOptionalMetric(audioRaw.packetsLost, 0, 1e9),
    jitterMs: clampOptionalMetric(audioRaw.jitterMs, 0, 5_000),
    bitrateKbps: clampOptionalMetric(audioRaw.bitrateKbps, 0, 20_000),
    codec: cleanShortText(audioRaw.codec, 40, null),
    status: cleanShortText(audioRaw.status, 24, "unknown") || "unknown",
  };

  const video = {
    packetsReceived: clampOptionalMetric(videoRaw.packetsReceived, 0, 1e9),
    packetsLost: clampOptionalMetric(videoRaw.packetsLost, 0, 1e9),
    bitrateKbps: clampOptionalMetric(videoRaw.bitrateKbps, 0, 50_000),
    fps: clampOptionalMetric(videoRaw.fps, 0, 120),
    frameWidth: clampOptionalMetric(videoRaw.frameWidth, 0, 7680),
    frameHeight: clampOptionalMetric(videoRaw.frameHeight, 0, 4320),
    framesDropped: clampOptionalMetric(videoRaw.framesDropped, 0, 1e9),
    codec: cleanShortText(videoRaw.codec, 40, null),
    status: cleanShortText(videoRaw.status, 24, "unknown") || "unknown",
  };

  const connection = {
    iceConnectionState:
      cleanShortText(connRaw.iceConnectionState, 32, "unknown") || "unknown",
    iceGatheringState:
      cleanShortText(connRaw.iceGatheringState, 32, "unknown") || "unknown",
    peerConnectionState: connectionState,
    candidateType,
    relayUsed,
    transportProtocol: cleanShortText(connRaw.transportProtocol, 16, null),
    connectionEstablishmentMs: clampOptionalMetric(
      connRaw.connectionEstablishmentMs,
      0,
      120_000,
    ),
  };

  const hasAny =
    rttMs !== null ||
    jitterMs !== null ||
    packetLossPercent !== null ||
    bitrateKbps !== null ||
    incomingBitrateKbps !== null ||
    outgoingBitrateKbps !== null ||
    audio.bitrateKbps !== null ||
    video.fps !== null;

  if (!hasAny) {
    return { valid: false, reason: "At least one valid numeric metric is required" };
  }

  return {
    valid: true,
    meta: {
      seq,
      sampledAt,
      sessionId: cleanShortText(raw.sessionId, 64, null),
      peerUserId,
    },
    metrics: {
      rttMs,
      jitterMs,
      packetLossPercent,
      bitrateKbps,
      incomingBitrateKbps,
      outgoingBitrateKbps,
      availableOutgoingBitrateKbps,
      candidateType,
      relayUsed,
      connectionState,
      audio,
      video,
      connection,
    },
  };
};

const blendRunningAvg = (prevAvg, prevCount, nextVal) => {
  if (nextVal === null || nextVal === undefined) return prevAvg ?? null;
  if (prevAvg === null || prevAvg === undefined || prevCount <= 0) return nextVal;
  return Math.round(((prevAvg * prevCount + nextVal) / (prevCount + 1)) * 100) / 100;
};

export const recordCallQualityTelemetry = async ({
  callId,
  userId,
  kind = "direct",
  payload = {},
}) => {
  const cfg = getCallRuntimeConfig();
  if (!cfg.telemetryEnabled) {
    return { ok: false, disabled: true, reason: "Telemetry disabled" };
  }

  const sanitized = sanitizeAndValidateTelemetryPayload(payload);
  if (!sanitized.valid) {
    return { ok: false, reason: sanitized.reason };
  }

  const Model = kind === "group" ? GroupCall : Call;
  const callDoc = await Model.findOne({ callId: String(callId) });
  if (!callDoc) {
    return { ok: false, notFound: true, reason: "Call not found" };
  }

  const uid = String(userId || "");
  const isParticipant =
    kind === "group"
      ? String(callDoc.startedBy) === uid ||
        (callDoc.participants || []).some((p) => String(p) === uid)
      : String(callDoc.callerId) === uid || String(callDoc.receiverId) === uid;

  if (!isParticipant) {
    return { ok: false, forbidden: true, reason: "Unauthorized call telemetry reporter" };
  }

  const { seq, sampledAt, sessionId, peerUserId } = sanitized.meta;
  const sampledAtMs = sampledAt.getTime();
  const sampleKey = `${callId}:${uid}:${peerUserId || "self"}`;
  const prevSampleMeta = lastTelemetrySampleMeta.get(sampleKey);
  if (prevSampleMeta) {
    if (
      (seq > 0 && prevSampleMeta.seq > 0 && seq <= prevSampleMeta.seq) ||
      sampledAtMs < prevSampleMeta.sampledAtMs
    ) {
      return {
        ok: false,
        duplicate: true,
        reason: "Out-of-order or duplicate telemetry sample",
      };
    }
  }
  lastTelemetrySampleMeta.set(sampleKey, { seq, sampledAtMs });
  if (lastTelemetrySampleMeta.size > 5000) {
    const oldestKey = lastTelemetrySampleMeta.keys().next().value;
    if (oldestKey) lastTelemetrySampleMeta.delete(oldestKey);
  }

  const prev = callDoc.qualitySummary || {};
  const count = Number(prev.sampleCount) || 0;
  const m = sanitized.metrics;

  const avgRttMs = blendRunningAvg(prev.avgRttMs, count, m.rttMs);
  const maxRttMs =
    m.rttMs !== null
      ? Math.max(Number(prev.maxRttMs) || 0, m.rttMs)
      : prev.maxRttMs ?? null;
  const avgJitterMs = blendRunningAvg(prev.avgJitterMs, count, m.jitterMs);
  const maxJitterMs =
    m.jitterMs !== null
      ? Math.max(Number(prev.maxJitterMs) || 0, m.jitterMs)
      : prev.maxJitterMs ?? null;
  const packetLossPercent = blendRunningAvg(
    prev.packetLossPercent,
    count,
    m.packetLossPercent,
  );
  const bitrateKbps = blendRunningAvg(prev.bitrateKbps, count, m.bitrateKbps);
  const incomingBitrateKbps = blendRunningAvg(
    prev.incomingBitrateKbps,
    count,
    m.incomingBitrateKbps,
  );
  const outgoingBitrateKbps = blendRunningAvg(
    prev.outgoingBitrateKbps,
    count,
    m.outgoingBitrateKbps,
  );
  const availableOutgoingBitrateKbps =
    m.availableOutgoingBitrateKbps ?? prev.availableOutgoingBitrateKbps ?? null;

  const candidateType =
    m.candidateType !== CALL_CONNECTION_TYPE.UNKNOWN
      ? m.candidateType
      : prev.candidateType || CALL_CONNECTION_TYPE.UNKNOWN;
  const relayUsed = Boolean(prev.relayUsed || m.relayUsed);

  const qualityScore = computeCallQualityScore({
    avgRttMs,
    packetLossPercent,
    avgJitterMs,
  });
  const overallQualityBand = classifyCallQualityBand({
    rttMs: avgRttMs,
    jitterMs: avgJitterMs,
    packetLossPercent,
  });
  const audioQualityBand = classifyCallQualityBand({
    rttMs: avgRttMs,
    jitterMs: m.audio.jitterMs ?? avgJitterMs,
    packetLossPercent,
  });
  const videoQualityBand =
    m.video.status === "audio-only"
      ? "unavailable"
      : classifyCallQualityBand({
          rttMs: avgRttMs,
          jitterMs: avgJitterMs,
          packetLossPercent,
        });

  const existingPerUser = Array.isArray(prev.perUserQuality)
    ? prev.perUserQuality.filter((p) => String(p.userId) !== uid)
    : [];
  const userSampleBand = classifyCallQualityBand({
    rttMs: m.rttMs ?? avgRttMs,
    jitterMs: m.jitterMs ?? avgJitterMs,
    packetLossPercent: m.packetLossPercent ?? packetLossPercent,
  });
  const userEntry = {
    userId: toObjectId(uid),
    qualityBand: userSampleBand,
    qualityScore: computeCallQualityScore({
      avgRttMs: m.rttMs ?? avgRttMs,
      packetLossPercent: m.packetLossPercent ?? packetLossPercent,
      avgJitterMs: m.jitterMs ?? avgJitterMs,
    }),
    avgRttMs: m.rttMs ?? avgRttMs,
    avgJitterMs: m.jitterMs ?? avgJitterMs,
    packetLossPercent: m.packetLossPercent ?? packetLossPercent,
    incomingBitrateKbps: m.incomingBitrateKbps,
    outgoingBitrateKbps: m.outgoingBitrateKbps,
    fps: m.video.fps,
    audioCodec: m.audio.codec,
    videoCodec: m.video.codec,
    candidateType,
    updatedAt: sampledAt,
  };
  const perUserQuality = [...existingPerUser, userEntry].slice(-12);

  const nextSummary = {
    sampleCount: count + 1,
    avgJitterMs,
    maxJitterMs,
    packetLossPercent,
    avgRttMs,
    maxRttMs,
    bitrateKbps,
    incomingBitrateKbps,
    outgoingBitrateKbps,
    availableOutgoingBitrateKbps,
    candidateType,
    relayUsed,
    qualityScore,
    overallQualityBand,
    audioQualityBand,
    videoQualityBand,
    connectionState: m.connectionState,
    audio: m.audio,
    video: m.video,
    connection: m.connection,
    perUserQuality,
    lastSampledAt: sampledAt,
    updatedAt: new Date(),
  };

  // Upsert 5-second bucketed time-series sample with TTL retention
  const bucketMs = 5000;
  const bucketStart = new Date(Math.floor(sampledAtMs / bucketMs) * bucketMs);
  const expiresAt = new Date(
    Date.now() + cfg.telemetryRetentionDays * 24 * 60 * 60 * 1000,
  );

  await Promise.all([
    Model.updateOne(
      { _id: callDoc._id },
      {
        $set: {
          qualitySummary: nextSummary,
          connectionType: candidateType,
        },
      },
    ),
    CallTelemetry.findOneAndUpdate(
      {
        callId: String(callId),
        userId: toObjectId(uid),
        peerUserId: peerUserId ? toObjectId(peerUserId) : null,
        bucketStart,
      },
      {
        $set: {
          kind,
          sessionId: sessionId || String(callId),
          seq,
          sampledAt,
          rttMs: m.rttMs,
          jitterMs: m.jitterMs,
          packetLossPercent: m.packetLossPercent,
          incomingBitrateKbps: m.incomingBitrateKbps,
          outgoingBitrateKbps: m.outgoingBitrateKbps,
          availableOutgoingBitrateKbps: m.availableOutgoingBitrateKbps,
          audio: m.audio,
          video: m.video,
          connection: m.connection,
          qualityBand: userSampleBand,
          qualityScore: userEntry.qualityScore,
          expiresAt,
        },
      },
      { upsert: true, new: true },
    ),
  ]);

  emitAdminCallLifecycleEvent("admin:call:quality", {
    callId: String(callId),
    kind,
    qualitySummary: nextSummary,
  });

  return { ok: true, qualitySummary: nextSummary };
};

export const reconcileStaleCallsOnStartup = async () => {
  const locked = await acquireDistributedLock("startup_call_reconciliation", 15_000);
  if (!locked) return { skipped: true, directRecovered: 0, groupRecovered: 0 };

  const now = new Date();
  let directRecovered = 0;
  let groupRecovered = 0;

  const staleDirect = await Call.find({ status: { $in: CALL_ACTIVE_STATUSES } }).lean();
  for (const call of staleDirect) {
    const wasAnswered = Boolean(
      call.answeredAt ||
        call.status === CALL_LIVE_STATUS.ACCEPTED ||
        call.status === CALL_LIVE_STATUS.RECONNECTING,
    );
    const nextStatus = wasAnswered ? CALL_STATUS.FAILED : CALL_STATUS.MISSED;
    const endedAt = call.lastHeartbeatAt || now;
    const baseStart = call.answeredAt || call.startedAt || endedAt;
    const duration = wasAnswered
      ? Math.max(0, Math.round((new Date(endedAt).getTime() - new Date(baseStart).getTime()) / 1000))
      : 0;

    const updated = await finalizeDirectCallRecord({
      callId: call.callId,
      callerId: call.callerId,
      receiverId: call.receiverId,
      type: call.type,
      status: nextStatus,
      startedAt: call.startedAt,
      answeredAt: call.answeredAt,
      endedAt: now,
      duration,
      activeDuration: duration,
      endedBy: null,
      endedByType: CALL_END_ACTOR_TYPE.SYSTEM,
      endReason: "server-restart",
    });
    if (updated) directRecovered += 1;
  }

  const staleGroup = await GroupCall.find({ status: { $in: CALL_ACTIVE_STATUSES } }).lean();
  for (const gc of staleGroup) {
    const wasAnswered = Boolean(
      gc.answeredAt ||
        (gc.participants || []).length >= 2 ||
        gc.status === CALL_LIVE_STATUS.ACCEPTED,
    );
    const nextStatus = wasAnswered ? CALL_STATUS.FAILED : CALL_STATUS.MISSED;
    const endedAt = gc.lastHeartbeatAt || now;
    const baseStart = gc.answeredAt || gc.startedAt || endedAt;
    const duration = wasAnswered
      ? Math.max(0, Math.round((new Date(endedAt).getTime() - new Date(baseStart).getTime()) / 1000))
      : 0;

    const updated = await finalizeGroupCallRecord({
      callId: gc.callId,
      groupId: gc.groupId,
      startedBy: gc.startedBy,
      hostId: gc.hostId,
      type: gc.type,
      status: nextStatus,
      startedAt: gc.startedAt,
      answeredAt: gc.answeredAt,
      endedAt: now,
      duration,
      participants: gc.participants || [],
      maxParticipants: gc.maxParticipants || 1,
      endedBy: null,
      endedByType: CALL_END_ACTOR_TYPE.SYSTEM,
      endReason: "server-restart",
      readBy: gc.readBy || [],
    });
    if (updated) groupRecovered += 1;
  }

  lastReconcileAt = now.toISOString();
  lastReconcileSummary = { directRecovered, groupRecovered };
  return { skipped: false, directRecovered, groupRecovered };
};

export const sweepStaleCalls = async (io = ioRef) => {
  const locked = await acquireDistributedLock("stale_call_sweeper", 12_000);
  if (!locked) return { skipped: true, expiredDirect: 0, expiredGroup: 0 };

  const cfg = getCallRuntimeConfig();
  const now = new Date();
  const ringCutoff = new Date(now.getTime() - cfg.ringTimeoutMs);
  const heartbeatCutoff = new Date(now.getTime() - cfg.heartbeatTimeoutMs);
  let expiredDirect = 0;
  let expiredGroup = 0;

  const staleDirect = await Call.find({
    $or: [
      {
        status: { $in: [CALL_LIVE_STATUS.INITIATED, CALL_LIVE_STATUS.RINGING] },
        startedAt: { $lte: ringCutoff },
      },
      {
        status: { $in: [CALL_LIVE_STATUS.ACCEPTED, CALL_LIVE_STATUS.RECONNECTING] },
        $or: [
          { lastHeartbeatAt: { $lte: heartbeatCutoff } },
          { lastHeartbeatAt: null, startedAt: { $lte: heartbeatCutoff } },
        ],
      },
    ],
  }).lean();

  for (const call of staleDirect) {
    const isRinging = [CALL_LIVE_STATUS.INITIATED, CALL_LIVE_STATUS.RINGING].includes(
      call.status,
    );
    const nextStatus = isRinging ? CALL_STATUS.MISSED : CALL_STATUS.FAILED;
    const endReason = isRinging ? "ring-timeout" : "network-timeout";
    const baseStart = call.answeredAt || call.startedAt || now;
    const duration = isRinging
      ? 0
      : Math.max(0, Math.round((now.getTime() - new Date(baseStart).getTime()) / 1000));

    const updated = await finalizeDirectCallRecord({
      callId: call.callId,
      callerId: call.callerId,
      receiverId: call.receiverId,
      type: call.type,
      status: nextStatus,
      startedAt: call.startedAt,
      answeredAt: call.answeredAt,
      endedAt: now,
      duration,
      activeDuration: duration,
      endedBy: null,
      endedByType: CALL_END_ACTOR_TYPE.SYSTEM,
      endReason,
    });

    if (updated) {
      expiredDirect += 1;
      if (io) {
        io.to(String(call.callerId)).to(String(call.receiverId)).emit("call:ended", {
          callId: call.callId,
          status: nextStatus,
          reason: endReason,
          endedByType: CALL_END_ACTOR_TYPE.SYSTEM,
          duration,
        });
      }
      emitAdminCallLifecycleEvent("admin:call:ended", {
        callId: call.callId,
        kind: "direct",
        status: nextStatus,
        reason: endReason,
        endedByType: CALL_END_ACTOR_TYPE.SYSTEM,
        duration,
      });
    }
  }

  const staleGroups = await GroupCall.find({
    $or: [
      {
        status: { $in: [CALL_LIVE_STATUS.INITIATED, CALL_LIVE_STATUS.RINGING] },
        startedAt: { $lte: ringCutoff },
      },
      {
        status: { $in: [CALL_LIVE_STATUS.ACCEPTED, CALL_LIVE_STATUS.RECONNECTING] },
        $or: [
          { lastHeartbeatAt: { $lte: heartbeatCutoff } },
          { lastHeartbeatAt: null, startedAt: { $lte: heartbeatCutoff } },
        ],
      },
    ],
  }).lean();

  for (const gc of staleGroups) {
    const isRinging = [CALL_LIVE_STATUS.INITIATED, CALL_LIVE_STATUS.RINGING].includes(
      gc.status,
    );
    const nextStatus = isRinging ? CALL_STATUS.MISSED : CALL_STATUS.FAILED;
    const endReason = isRinging ? "ring-timeout" : "network-timeout";
    const baseStart = gc.answeredAt || gc.startedAt || now;
    const duration = isRinging
      ? 0
      : Math.max(0, Math.round((now.getTime() - new Date(baseStart).getTime()) / 1000));

    const updated = await finalizeGroupCallRecord({
      callId: gc.callId,
      groupId: gc.groupId,
      startedBy: gc.startedBy,
      hostId: gc.hostId,
      type: gc.type,
      status: nextStatus,
      startedAt: gc.startedAt,
      answeredAt: gc.answeredAt,
      endedAt: now,
      duration,
      participants: gc.participants || [],
      maxParticipants: gc.maxParticipants || 1,
      endedBy: null,
      endedByType: CALL_END_ACTOR_TYPE.SYSTEM,
      endReason,
      readBy: gc.readBy || [],
    });

    if (updated) {
      expiredGroup += 1;
      if (io) {
        io.to(`group_${gc.groupId}`).emit("gcall:ended", {
          callId: gc.callId,
          groupId: String(gc.groupId),
          status: nextStatus,
          reason: endReason,
          endedByType: CALL_END_ACTOR_TYPE.SYSTEM,
          duration,
        });
      }
      emitAdminCallLifecycleEvent("admin:call:ended", {
        callId: gc.callId,
        kind: "group",
        groupId: String(gc.groupId),
        status: nextStatus,
        reason: endReason,
        endedByType: CALL_END_ACTOR_TYPE.SYSTEM,
        duration,
      });
    }
  }

  lastSweepAt = now.toISOString();
  return { skipped: false, expiredDirect, expiredGroup };
};

export const startCallLifecycleSweeper = (io = null, intervalMs = 15_000) => {
  ioRef = io;
  if (sweeperTimer) return sweeperTimer;
  sweeperTimer = setInterval(() => {
    sweepStaleCalls(ioRef).catch((err) => {
      console.error("[call-lifecycle] sweeper error:", err?.message || err);
    });
  }, intervalMs);
  if (typeof sweeperTimer.unref === "function") {
    sweeperTimer.unref();
  }
  return sweeperTimer;
};

export const stopCallLifecycleSweeper = () => {
  if (sweeperTimer) {
    clearInterval(sweeperTimer);
    sweeperTimer = null;
  }
  ioRef = null;
};

export const getCallSignalingHealthStatus = () => ({
  status: sweeperTimer ? "healthy" : "degraded",
  sweeperRunning: Boolean(sweeperTimer),
  coordinationMode: getDistributedCoordinationMode(),
  instanceId: INSTANCE_ID,
  lastSweepAt,
  lastReconcileAt,
  lastReconcileSummary,
});

export const listPersistedActiveCalls = async () => {
  const [directDocs, groupDocs] = await Promise.all([
    Call.find({ status: { $in: CALL_ACTIVE_STATUSES } })
      .sort({ startedAt: -1 })
      .limit(200)
      .populate("callerId receiverId", "fullName username email avatar status")
      .lean(),
    GroupCall.find({ status: { $in: CALL_ACTIVE_STATUSES } })
      .sort({ startedAt: -1 })
      .limit(200)
      .populate("groupId", "name avatar members")
      .populate("startedBy hostId participants", "fullName username email avatar status")
      .lean(),
  ]);

  return { directDocs, groupDocs };
};
