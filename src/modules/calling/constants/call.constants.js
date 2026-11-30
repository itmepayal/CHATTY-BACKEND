/**
 * Call Module Constants
 * Defines statuses, lifecycle states, types, socket events, limits, and error messages
 * for One-to-One and Group Audio/Video calling.
 */

export const CALL_STATUS = Object.freeze({
  MISSED: "missed",
  REJECTED: "rejected",
  CANCELLED: "cancelled",
  COMPLETED: "completed",
  FAILED: "failed",
  BUSY: "busy",
});

export const CALL_LIVE_STATUS = Object.freeze({
  INITIATED: "initiated",
  RINGING: "ringing",
  ACCEPTED: "accepted",
  RECONNECTING: "reconnecting",
});

export const CALL_ACTIVE_STATUSES = Object.freeze(
  Object.values(CALL_LIVE_STATUS),
);

export const CALL_TERMINAL_STATUSES = Object.freeze(
  Object.values(CALL_STATUS),
);

export const CALL_ALL_STATUSES = Object.freeze([
  ...CALL_ACTIVE_STATUSES,
  ...CALL_TERMINAL_STATUSES,
]);

export const CALL_END_ACTOR_TYPE = Object.freeze({
  USER: "user",
  ADMIN: "admin",
  SYSTEM: "system",
});

export const CALL_CONNECTION_TYPE = Object.freeze({
  DIRECT: "direct",
  RELAYED: "relayed",
  UNKNOWN: "unknown",
});

/**
 * Valid state machine transitions for persisted 1:1 and group call records.
 * Terminal statuses have empty sets so CAS updates never overwrite finished calls.
 */
export const CALL_VALID_TRANSITIONS = Object.freeze({
  [CALL_LIVE_STATUS.INITIATED]: Object.freeze([
    CALL_LIVE_STATUS.RINGING,
    CALL_LIVE_STATUS.ACCEPTED,
    CALL_STATUS.MISSED,
    CALL_STATUS.REJECTED,
    CALL_STATUS.CANCELLED,
    CALL_STATUS.BUSY,
    CALL_STATUS.FAILED,
    CALL_STATUS.COMPLETED,
  ]),
  [CALL_LIVE_STATUS.RINGING]: Object.freeze([
    CALL_LIVE_STATUS.ACCEPTED,
    CALL_STATUS.MISSED,
    CALL_STATUS.REJECTED,
    CALL_STATUS.CANCELLED,
    CALL_STATUS.BUSY,
    CALL_STATUS.FAILED,
    CALL_STATUS.COMPLETED,
  ]),
  [CALL_LIVE_STATUS.ACCEPTED]: Object.freeze([
    CALL_LIVE_STATUS.RECONNECTING,
    CALL_STATUS.COMPLETED,
    CALL_STATUS.FAILED,
    CALL_STATUS.CANCELLED,
  ]),
  [CALL_LIVE_STATUS.RECONNECTING]: Object.freeze([
    CALL_LIVE_STATUS.ACCEPTED,
    CALL_STATUS.COMPLETED,
    CALL_STATUS.FAILED,
    CALL_STATUS.CANCELLED,
  ]),
});

export const CALL_LIFECYCLE_STATE = Object.freeze({
  IDLE: "idle",
  INITIATING: "initiating",
  RINGING: "ringing",
  ACCEPTING: "accepting",
  ACCEPTED: "accepted",
  CONNECTING: "connecting",
  CONNECTED: "connected",
  ACTIVE: "active",
  HELD: "held",
  ON_HOLD: "on_hold",
  RECONNECTING: "reconnecting",
  ENDED: "ended",
  REJECTED: "rejected",
  BUSY: "busy",
  FAILED: "failed",
  MISSED: "missed",
  CANCELLED: "cancelled",
});

export const CALL_TYPES = Object.freeze({
  AUDIO: "audio",
  VIDEO: "video",
});

export const CALL_SOCKET_EVENTS = Object.freeze({
  // One-to-one calling
  CALL_INVITE: "call:invite",
  CALL_INCOMING: "call:incoming",
  CALL_ACCEPT: "call:accept",
  CALL_ACCEPTED: "call:accepted",
  CALL_REJECT: "call:reject",
  CALL_CANCEL: "call:cancel",
  CALL_END: "call:end",
  CALL_ENDED: "call:ended",
  CALL_ANSWERED_ELSEWHERE: "call:answered-elsewhere",
  CALL_OFFER: "call:offer",
  CALL_ANSWER: "call:answer",
  CALL_ICE: "call:ice",
  CALL_MEDIA: "call:media",
  CALL_HOLD: "call:hold",
  CALL_HELD: "call:held",
  CALL_RESUME: "call:resume",
  CALL_RESUMED: "call:resumed",
  CALL_STATE: "call:state",
  CALL_GET_STATE: "call:get-state",
  CALL_WAITING: "call:waiting",
  CALL_RECONNECT: "call:reconnect",
  CALL_RECONNECTED: "call:reconnected",
  CALL_QUALITY: "call:quality",
  CALL_QUALITY_STATS: "call:quality-stats",
  CALL_HEARTBEAT: "call:heartbeat",
  CALL_RECONNECTING: "call:reconnecting",
  CALLS_READ: "calls:read",
  CALL_MISSED_CLEARED: "call:missed:cleared",
  CALL_REACTION: "call:reaction",
  CALL_CAPTION: "call:caption",
  CALL_SCREENSHARE: "call:screenshare",

  // Group calling
  GCALL_START: "gcall:start",
  GCALL_JOIN: "gcall:join",
  GCALL_STATUS: "gcall:status",
  GCALL_SIGNAL: "gcall:signal",
  GCALL_MEDIA: "gcall:media",
  GCALL_LEAVE: "gcall:leave",
  GCALL_INCOMING: "gcall:incoming",
  GCALL_PEER_JOINED: "gcall:peer-joined",
  GCALL_PEER_LEFT: "gcall:peer-left",
  GCALL_ENDED: "gcall:ended",
  GCALL_JOINED_ELSEWHERE: "gcall:joined-elsewhere",
  GCALL_HOST_CHANGED: "gcall:host-changed",
  GCALL_HEARTBEAT: "gcall:heartbeat",
  GCALL_QUALITY_STATS: "gcall:quality-stats",
  GCALL_REACTION: "gcall:reaction",
  GCALL_CAPTION: "gcall:caption",
  GCALL_SCREENSHARE: "gcall:screenshare",
  GCALL_KICK: "gcall:kick",
  GCALL_MUTE_PEER: "gcall:mute-peer",
});

export const CALL_REACTIONS = Object.freeze([
  "❤️",
  "😂",
  "👍",
  "👏",
  "🎉",
  "😮",
  "😢",
  "🔥",
]);

export const CALL_VIDEO_RESOLUTIONS = Object.freeze({
  RES_360P: "360p",
  RES_480P: "480p",
  RES_720P: "720p",
  RES_1080P: "1080p",
});

const clampNumber = (val, min, max, fallback) => {
  const num = Number(val);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, num));
};

export const getCallRuntimeConfig = () => {
  const ringTimeoutSeconds = clampNumber(
    process.env.CALL_RING_TIMEOUT_SECONDS,
    10,
    180,
    45,
  );
  const heartbeatTimeoutSeconds = clampNumber(
    process.env.CALL_HEARTBEAT_TIMEOUT_SECONDS,
    15,
    300,
    60,
  );
  const reconnectGraceSeconds = clampNumber(
    process.env.CALL_RECONNECT_GRACE_SECONDS,
    5,
    heartbeatTimeoutSeconds,
    20,
  );
  const maxGroupParticipants = clampNumber(
    process.env.CALL_GROUP_MAX_PARTICIPANTS,
    2,
    24,
    6,
  );
  const turnCredentialTtlSeconds = clampNumber(
    process.env.TURN_CREDENTIAL_TTL,
    60,
    86400,
    3600,
  );
  const telemetryEnabled =
    String(process.env.CALL_QUALITY_TELEMETRY_ENABLED ?? "true").toLowerCase() !==
    "false";
  const telemetryIntervalMs = clampNumber(
    process.env.CALL_QUALITY_INTERVAL_MS,
    2000,
    30000,
    5000,
  );
  const telemetryStaleMs = clampNumber(
    process.env.CALL_QUALITY_STALE_MS,
    10000,
    120000,
    20000,
  );
  const telemetryRetentionDays = clampNumber(
    process.env.CALL_TELEMETRY_RETENTION_DAYS,
    1,
    365,
    30,
  );
  const qualityThresholds = {
    rttExcellentMaxMs: clampNumber(process.env.CALL_QUALITY_RTT_EXCELLENT_MS, 20, 500, 100),
    rttGoodMaxMs: clampNumber(process.env.CALL_QUALITY_RTT_GOOD_MS, 50, 1500, 200),
    jitterExcellentMaxMs: clampNumber(process.env.CALL_QUALITY_JITTER_EXCELLENT_MS, 5, 200, 20),
    jitterGoodMaxMs: clampNumber(process.env.CALL_QUALITY_JITTER_GOOD_MS, 10, 500, 30),
    lossExcellentMaxPct: clampNumber(process.env.CALL_QUALITY_LOSS_EXCELLENT_PCT, 0.1, 10, 1),
    lossGoodMaxPct: clampNumber(process.env.CALL_QUALITY_LOSS_GOOD_PCT, 0.5, 25, 3),
  };

  return {
    ringTimeoutSeconds,
    ringTimeoutMs: ringTimeoutSeconds * 1000,
    heartbeatTimeoutSeconds,
    heartbeatTimeoutMs: heartbeatTimeoutSeconds * 1000,
    reconnectGraceMs: reconnectGraceSeconds * 1000,
    maxGroupParticipants,
    turnCredentialTtlSeconds,
    telemetryEnabled,
    telemetryIntervalMs,
    telemetryStaleMs,
    telemetryRetentionDays,
    qualityThresholds,
  };
};

export const CALL_RING_TIMEOUT_MS = getCallRuntimeConfig().ringTimeoutMs;
export const GROUP_CALL_RING_TIMEOUT_MS = getCallRuntimeConfig().ringTimeoutMs;
export const MAX_CALL_PARTICIPANTS = getCallRuntimeConfig().maxGroupParticipants;

export const CALL_LIMITS = Object.freeze({
  RING_TIMEOUT_MS: CALL_RING_TIMEOUT_MS,
  GROUP_RING_TIMEOUT_MS: GROUP_CALL_RING_TIMEOUT_MS,
  MAX_GROUP_CALL_PARTICIPANTS: MAX_CALL_PARTICIPANTS,
  MAX_SDP_SIZE: 65536, // 64 KB
  MAX_CANDIDATE_SIZE: 4096, // 4 KB
  DEFAULT_PAGE_LIMIT: 50,
  MAX_PAGE_LIMIT: 100,
  MAX_TIMELINE_ENTRIES: 25,
  MAX_PARTICIPANT_EVENTS: 60,
});

/**
 * Documented deterministic WebRTC quality score (0-100):
 * - RTT penalty:    min(40, max(0, avgRttMs) / 12)       (0 at 0ms, 40 at >= 480ms)
 * - Loss penalty:   min(35, max(0, packetLossPct) * 4)   (0 at 0%, 35 at >= 8.75%)
 * - Jitter penalty: min(25, max(0, avgJitterMs) / 4)     (0 at 0ms, 25 at >= 100ms)
 */
export const computeCallQualityScore = ({
  avgRttMs = null,
  packetLossPercent = null,
  avgJitterMs = null,
} = {}) => {
  const hasMetric =
    Number.isFinite(avgRttMs) ||
    Number.isFinite(packetLossPercent) ||
    Number.isFinite(avgJitterMs);
  if (!hasMetric) return null;

  const rttPenalty = Number.isFinite(avgRttMs)
    ? Math.min(40, Math.max(0, avgRttMs) / 12)
    : 0;
  const lossPenalty = Number.isFinite(packetLossPercent)
    ? Math.min(35, Math.max(0, packetLossPercent) * 4)
    : 0;
  const jitterPenalty = Number.isFinite(avgJitterMs)
    ? Math.min(25, Math.max(0, avgJitterMs) / 4)
    : 0;

  return Math.round(
    Math.min(100, Math.max(0, 100 - rttPenalty - lossPenalty - jitterPenalty)),
  );
};

/**
 * Transparent quality classification:
 * - Excellent: RTT < 100ms, Jitter < 20ms, Packet Loss < 1% (all required metrics present)
 * - Good:      RTT 100-200ms, Jitter 20-30ms, Packet Loss 1-3%
 * - Poor:      RTT > 200ms, Jitter > 30ms, or Packet Loss > 3%
 * Never classifies as "excellent" when required measurements are unavailable.
 */
export const classifyCallQualityBand = ({
  rttMs = null,
  jitterMs = null,
  packetLossPercent = null,
} = {}) => {
  const { qualityThresholds } = getCallRuntimeConfig();
  const hasRtt = Number.isFinite(rttMs);
  const hasJitter = Number.isFinite(jitterMs);
  const hasLoss = Number.isFinite(packetLossPercent);

  if (!hasRtt && !hasJitter && !hasLoss) return "unavailable";

  if (
    (hasRtt && rttMs > qualityThresholds.rttGoodMaxMs) ||
    (hasJitter && jitterMs > qualityThresholds.jitterGoodMaxMs) ||
    (hasLoss && packetLossPercent > qualityThresholds.lossGoodMaxPct)
  ) {
    return "poor";
  }

  if (!hasRtt || !hasJitter || !hasLoss) {
    return "good";
  }

  if (
    rttMs < qualityThresholds.rttExcellentMaxMs &&
    jitterMs < qualityThresholds.jitterExcellentMaxMs &&
    packetLossPercent < qualityThresholds.lossExcellentMaxPct
  ) {
    return "excellent";
  }

  return "good";
};

export const CALL_ERROR_MESSAGES = Object.freeze({
  INVALID_USER_ID: "Invalid user ID.",
  INVALID_GROUP_ID: "Invalid group ID.",
  CANNOT_CALL_SELF: "You cannot call yourself.",
  USER_NOT_FOUND: "User not found or inactive.",
  USER_OFFLINE: "User is offline.",
  USER_BUSY: "User is busy on another call.",
  CALL_NOT_ALLOWED: "You cannot call this user.",
  CALL_NOT_FOUND: "Call not found or already terminated.",
  CALL_ALREADY_ANSWERED: "Call is already answered.",
  CALL_FORBIDDEN: "You are not authorized to participate in this call.",
  NOT_A_GROUP_MEMBER: "You are not a member of this group.",
  GROUP_NOT_FOUND: "Group not found.",
  GROUP_CALL_ALREADY_ACTIVE: "A call is already running in this group.",
  GROUP_CALL_FULL: `This call is full (max ${MAX_CALL_PARTICIPANTS} participants).`,
  INVALID_CALL_TYPE: "Call type must be 'audio' or 'video'.",
  MALFORMED_SDP: "Malformed SDP description.",
  MALFORMED_CANDIDATE: "Malformed ICE candidate.",
  RATE_LIMITED: "Rate limit exceeded. Please wait a moment.",
  CALLING_DISABLED: "Calling is currently disabled by administrator.",
});
