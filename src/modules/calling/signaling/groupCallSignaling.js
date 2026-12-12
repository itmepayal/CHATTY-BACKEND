import crypto from "crypto";
import mongoose from "mongoose";
import Group from "../../groups/models/group.model.js";
import User from "../../users/models/users.model.js";
import { isUserInCall } from "./callSignaling.js";
import { canViewProfilePhoto } from "../../privacy/services/privacy-visibility.service.js";
import {
  CALL_END_ACTOR_TYPE,
  CALL_LIVE_STATUS,
  CALL_STATUS,
  CALL_SOCKET_EVENTS,
  CALL_LIMITS,
  CALL_REACTIONS,
  getCallRuntimeConfig,
} from "../constants/call.constants.js";
import {
  validateSdp,
  validateIceCandidate,
  validateMediaPayload,
} from "./webrtc-validator.js";
import { socketLimiter } from "../../../infrastructure/socket/socket-rate-limit.js";
import { SOCKET_RATE_LIMITS } from "../../../shared/constants/rate-limit.constants.js";
import { getPlatformSettings } from "../../admin/settings/settings.service.js";
import GroupCall from "../models/group-call.model.js";
import {
  emitAdminCallLifecycleEvent,
  finalizeGroupCallRecord,
  persistGroupCallInitiated,
  recordCallQualityTelemetry,
  recordGroupParticipantEvent,
  touchCallHeartbeat,
} from "../services/call-lifecycle.service.js";

const MAX_PARTICIPANTS = CALL_LIMITS.MAX_GROUP_CALL_PARTICIPANTS;
const RING_TIMEOUT_MS = CALL_LIMITS.GROUP_RING_TIMEOUT_MS;

const calls = new Map();
const userGroup = new Map();

export const isUserInGroupCall = (userId) => userGroup.has(String(userId));

export const getActiveGroupCall = (groupId) =>
  calls.get(String(groupId)) || null;

export const getActiveGroupCallsSnapshot = () =>
  Array.from(calls.values()).map((c) => ({
    callId: c.callId,
    groupId: String(c.groupId),
    type: c.type,
    startedBy: String(c.startedBy),
    hostId: String(c.hostId || c.startedBy),
    startedAt: c.startedAt ? new Date(c.startedAt).toISOString() : null,
    answeredAt: c.connectedAt ? new Date(c.connectedAt).toISOString() : null,
    participantCount: c.participants ? c.participants.size : 0,
    participants: Array.from(c.participants?.keys?.() || []),
  }));

const isId = (id) => mongoose.Types.ObjectId.isValid(id);

const getProfile = async (userId, fallbackName) => {
  try {
    const u = await User.findById(userId).select("fullName avatar").lean();
    return {
      userId: String(userId),
      fullName: u?.fullName || fallbackName || "User",
      avatar: u?.avatar?.url || "",
    };
  } catch {
    return {
      userId: String(userId),
      fullName: fallbackName || "User",
      avatar: "",
    };
  }
};

async function finishCall(
  io,
  call,
  {
    status,
    reason = "",
    endedBy = null,
    endedByType = CALL_END_ACTOR_TYPE.USER,
  },
) {
  if (!call || calls.get(call.groupId) !== call) return;

  if (call.timer) {
    clearTimeout(call.timer);
    call.timer = null;
  }

  calls.delete(call.groupId);
  for (const uid of call.participants.keys()) {
    userGroup.delete(uid);
  }

  const endedAt = new Date();
  const duration = call.connectedAt
    ? Math.max(0, Math.round((endedAt - call.connectedAt) / 1000))
    : 0;
  const finalStatus = call.everMulti ? CALL_STATUS.COMPLETED : status;
  const actorType = Object.values(CALL_END_ACTOR_TYPE).includes(endedByType)
    ? endedByType
    : endedBy
      ? CALL_END_ACTOR_TYPE.USER
      : CALL_END_ACTOR_TYPE.SYSTEM;

  const payload = {
    callId: call.callId,
    groupId: call.groupId,
    status: finalStatus,
    reason,
    duration,
    endedBy: endedBy ? String(endedBy) : null,
    endedByType: actorType,
  };

  try {
    await finalizeGroupCallRecord({
      callId: call.callId,
      groupId: call.groupId,
      startedBy: call.startedBy,
      hostId: call.hostId || call.startedBy,
      type: call.type,
      status: finalStatus,
      startedAt: call.startedAt,
      answeredAt: call.connectedAt || null,
      endedAt,
      duration,
      participants: [...call.everJoined],
      maxParticipants: call.maxParticipants,
      endedBy,
      endedByType: actorType,
      endReason: reason,
      readBy: [call.startedBy],
    });
  } catch (err) {
    console.error("[gcall] history save failed:", err?.message || err);
  }

  for (const memberId of call.memberIds) {
    io.to(memberId).emit(CALL_SOCKET_EVENTS.GCALL_ENDED, payload);
  }

  emitAdminCallLifecycleEvent("admin:call:ended", {
    callId: call.callId,
    kind: "group",
    groupId: call.groupId,
    type: call.type,
    status: finalStatus,
    reason: reason || finalStatus,
    duration,
    endedByType: actorType,
  });
}

function removeParticipant(io, call, userId, reason = "left") {
  if (!call || !call.participants.has(userId)) return;

  // If this participant was sharing their screen, clear state and notify others
  if (call.screenSharingUserId && String(call.screenSharingUserId) === String(userId)) {
    call.screenSharingUserId = null;
    for (const p of call.participants.values()) {
      if (p.socketId) {
        io.to(p.socketId).emit(CALL_SOCKET_EVENTS.GCALL_SCREENSHARE, {
          callId: call.callId,
          userId,
          isSharing: false,
        });
      }
    }
  }

  call.participants.delete(userId);
  userGroup.delete(userId);

  let nextHostId = null;
  if (
    String(call.hostId || call.startedBy) === String(userId) &&
    call.participants.size >= 2
  ) {
    const [firstRemainingId] = call.participants.keys();
    if (firstRemainingId) {
      call.hostId = firstRemainingId;
      nextHostId = firstRemainingId;
      for (const p of call.participants.values()) {
        if (p.socketId) {
          io.to(p.socketId).emit(CALL_SOCKET_EVENTS.GCALL_HOST_CHANGED, {
            callId: call.callId,
            groupId: call.groupId,
            hostId: nextHostId,
            previousHostId: userId,
          });
        }
      }
    }
  }

  const leaveEvent =
    reason === "removed-by-host"
      ? "kicked"
      : reason === "disconnected"
        ? "disconnected"
        : "left";

  recordGroupParticipantEvent({
    callId: call.callId,
    userId,
    event: leaveEvent,
    reason,
    newHostId: nextHostId,
  }).catch(() => {});

  emitAdminCallLifecycleEvent("admin:call:participant_left", {
    callId: call.callId,
    kind: "group",
    groupId: call.groupId,
    participantCount: call.participants.size,
    reason,
  });

  for (const p of call.participants.values()) {
    io.to(p.socketId).emit(CALL_SOCKET_EVENTS.GCALL_PEER_LEFT, {
      callId: call.callId,
      userId,
      reason,
      hostId: call.hostId || call.startedBy,
    });
  }

  if (call.participants.size === 0) {
    finishCall(io, call, {
      status: CALL_STATUS.CANCELLED,
      reason: "empty",
      endedBy: userId,
      endedByType: CALL_END_ACTOR_TYPE.USER,
    });
  } else if (call.participants.size === 1 && call.everMulti) {
    finishCall(io, call, {
      status: CALL_STATUS.COMPLETED,
      reason: "everyone-left",
      endedBy: userId,
      endedByType: CALL_END_ACTOR_TYPE.USER,
    });
  }
}

export const terminateGroupCallByGroup = (
  io,
  groupId,
  reason = "group-deleted",
) => {
  const call = calls.get(String(groupId));
  if (call && io) {
    finishCall(io, call, {
      status: CALL_STATUS.CANCELLED,
      reason,
      endedByType: CALL_END_ACTOR_TYPE.SYSTEM,
    });
  }
};

export const terminateActiveGroupCallByAdmin = async (
  io,
  callIdOrGroupId,
  reason = "terminated-by-admin",
  adminUserId = null,
) => {
  const targetKey = String(callIdOrGroupId);
  const call =
    calls.get(targetKey) ||
    Array.from(calls.values()).find((c) => c.callId === targetKey);

  if (call) {
    const finalStatus = call.everMulti
      ? CALL_STATUS.COMPLETED
      : CALL_STATUS.CANCELLED;
    await finishCall(io, call, {
      status: finalStatus,
      reason,
      endedBy: adminUserId || null,
      endedByType: CALL_END_ACTOR_TYPE.ADMIN,
    });
    return true;
  }

  const existing = await GroupCall.findOne({ callId: targetKey }).lean();
  if (
    !existing ||
    !["initiated", "ringing", "accepted", "reconnecting"].includes(existing.status)
  ) {
    return false;
  }

  const endedAt = new Date();
  const wasConnected = Boolean(
    existing.answeredAt || (existing.participants || []).length >= 2,
  );
  const finalStatus = wasConnected
    ? CALL_STATUS.COMPLETED
    : CALL_STATUS.CANCELLED;
  const baseStart = existing.answeredAt || existing.startedAt || endedAt;
  const duration = wasConnected
    ? Math.max(0, Math.round((endedAt.getTime() - new Date(baseStart).getTime()) / 1000))
    : 0;

  const updated = await finalizeGroupCallRecord({
    callId: existing.callId,
    groupId: existing.groupId,
    startedBy: existing.startedBy,
    hostId: existing.hostId,
    type: existing.type,
    status: finalStatus,
    startedAt: existing.startedAt,
    answeredAt: existing.answeredAt,
    endedAt,
    duration,
    participants: existing.participants || [],
    maxParticipants: existing.maxParticipants || 1,
    endedBy: adminUserId || null,
    endedByType: CALL_END_ACTOR_TYPE.ADMIN,
    endReason: reason,
    readBy: existing.readBy || [],
  });

  if (!updated) return false;
  if (io) {
    const groupDoc = await Group.findById(existing.groupId)
      .select("members.userId")
      .lean();
    const payload = {
      callId: existing.callId,
      groupId: String(existing.groupId),
      status: finalStatus,
      reason,
      endedByType: CALL_END_ACTOR_TYPE.ADMIN,
      duration,
    };
    if (groupDoc?.members?.length) {
      for (const m of groupDoc.members) {
        io.to(String(m.userId)).emit(CALL_SOCKET_EVENTS.GCALL_ENDED, payload);
      }
    } else {
      io.to(`group_${existing.groupId}`).emit(
        CALL_SOCKET_EVENTS.GCALL_ENDED,
        payload,
      );
    }
  }
  emitAdminCallLifecycleEvent("admin:call:ended", {
    callId: existing.callId,
    kind: "group",
    groupId: String(existing.groupId),
    status: finalStatus,
    reason,
    endedByType: CALL_END_ACTOR_TYPE.ADMIN,
    duration,
  });
  return true;
};

export const terminateAllActiveGroupCalls = async (
  io,
  reason = "calls-disabled-by-admin",
) => {
  const snapshot = Array.from(calls.values());
  let terminated = 0;
  for (const call of snapshot) {
    if (io) {
      await finishCall(io, call, {
        status: CALL_STATUS.CANCELLED,
        reason,
        endedByType: CALL_END_ACTOR_TYPE.ADMIN,
      });
      terminated += 1;
    }
  }
  return terminated;
};

export const evictMemberFromGroupCall = (
  io,
  groupId,
  userId,
  reason = "member-removed",
) => {
  const call = calls.get(String(groupId));
  if (call && io) {
    removeParticipant(io, call, String(userId), reason);
  }
};

export function registerGroupCallHandlers(io, socket) {
  const userId = socket.data?.userId ? String(socket.data.userId) : null;
  if (!userId) return;

  const myCall = (callId) => {
    const gid = userGroup.get(userId);
    const call = gid && calls.get(gid);
    if (!call || call.callId !== callId) return null;
    if (call.participants.get(userId)?.socketId !== socket.id) return null;
    return call;
  };

  socket.on(CALL_SOCKET_EVENTS.GCALL_START, async (payload, ack) => {
    const reply = typeof ack === "function" ? ack : () => {};
    try {
      const platformSettings = await getPlatformSettings();
      if (platformSettings?.callsEnabled === false) {
        return reply({
          ok: false,
          code: "CALLING_DISABLED",
          reason: "calls-disabled",
          message: "Audio & Video Calling is currently disabled by the administrator.",
        });
      }

      const { groupId, type } = payload || {};
      if (!isId(groupId) || !["audio", "video"].includes(type)) {
        return reply({ ok: false, reason: "invalid" });
      }
      const gid = String(groupId);

      const starterUser = await User.findById(userId).select("status").lean();
      if (!starterUser || starterUser.status !== "active") {
        return reply({ ok: false, reason: "not-allowed" });
      }

      const group = await Group.findOne({
        _id: gid,
        "members.userId": userId,
      })
        .select("name members.userId")
        .lean();
      if (!group) return reply({ ok: false, reason: "not-member" });

      const existing = calls.get(gid);
      if (existing) {
        return reply({
          ok: false,
          reason: "active",
          callId: existing.callId,
          type: existing.type,
        });
      }

      if (isUserInCall(userId) || isUserInGroupCall(userId)) {
        return reply({ ok: false, reason: "busy" });
      }

      const profile = await getProfile(userId, socket.data?.fullName);

      // Re-check atomic room lock after awaits to prevent concurrent start race
      if (calls.has(gid)) {
        const raced = calls.get(gid);
        return reply({
          ok: false,
          reason: "active",
          callId: raced.callId,
          type: raced.type,
        });
      }

      const callId = crypto.randomUUID();
      const startedAt = new Date();
      const ringTimeoutMs = getCallRuntimeConfig().ringTimeoutMs || RING_TIMEOUT_MS;
      const call = {
        callId,
        groupId: gid,
        groupName: group.name,
        type,
        startedBy: userId,
        hostId: userId,
        startedAt,
        connectedAt: null,
        everMulti: false,
        everJoined: new Set([userId]),
        maxParticipants: 1,
        memberIds: group.members.map((m) => String(m.userId)),
        participants: new Map([
          [
            userId,
            {
              socketId: socket.id,
              fullName: profile.fullName,
              avatar: profile.avatar,
              audio: true,
              video: type === "video",
            },
          ],
        ]),
        timer: null,
      };

      call.timer = setTimeout(() => {
        finishCall(io, call, {
          status: CALL_STATUS.MISSED,
          reason: "no-answer",
          endedByType: CALL_END_ACTOR_TYPE.SYSTEM,
        });
      }, ringTimeoutMs);

      calls.set(gid, call);
      userGroup.set(userId, gid);

      persistGroupCallInitiated({
        callId,
        groupId: gid,
        startedBy: userId,
        hostId: userId,
        type,
        status: CALL_LIVE_STATUS.RINGING,
        participants: [userId],
        startedAt,
      }).catch((err) =>
        console.error("[gcall] persist init failed:", err?.message || err),
      );

      emitAdminCallLifecycleEvent("admin:call:created", {
        callId,
        kind: "group",
        groupId: gid,
        type,
        status: CALL_LIVE_STATUS.RINGING,
      });

      const incoming = {
        callId,
        groupId: gid,
        groupName: group.name,
        type,
        hostId: userId,
        starter: profile,
      };

      for (const memberId of call.memberIds) {
        if (memberId !== userId) {
          const canView = await canViewProfilePhoto(memberId, userId);
          io.to(memberId).emit(CALL_SOCKET_EVENTS.GCALL_INCOMING, {
            ...incoming,
            starter: {
              ...profile,
              avatar: canView ? profile.avatar : "",
            },
          });
        }
      }

      reply({ ok: true, callId, hostId: userId, me: profile });
    } catch (err) {
      console.error("[gcall] start failed:", err?.message || err);
      reply({ ok: false, reason: "error" });
    }
  });

  socket.on(CALL_SOCKET_EVENTS.GCALL_JOIN, async (payload, ack) => {
    const reply = typeof ack === "function" ? ack : () => {};
    try {
      const platformSettings = await getPlatformSettings();
      if (platformSettings?.callsEnabled === false) {
        return reply({
          ok: false,
          code: "CALLING_DISABLED",
          reason: "calls-disabled",
          message: "Audio & Video Calling is currently disabled by the administrator.",
        });
      }

      const gid = String(payload?.groupId || "");
      if (!isId(gid)) return reply({ ok: false, reason: "invalid" });

      const call = calls.get(gid);
      if (!call) return reply({ ok: false, reason: "no-call" });

      const joinerUser = await User.findById(userId).select("status").lean();
      if (!joinerUser || joinerUser.status !== "active") {
        return reply({ ok: false, reason: "not-allowed" });
      }

      const isMember = await Group.exists({
        _id: gid,
        "members.userId": userId,
      });
      if (!isMember) {
        return reply({ ok: false, reason: "not-member" });
      }

      const maxAllowed = getCallRuntimeConfig().maxGroupParticipants || MAX_PARTICIPANTS;

      if (call.participants.has(userId)) {
        const currentP = call.participants.get(userId);
        if (currentP.socketId === socket.id) {
          return reply({ ok: false, reason: "already-joined" });
        }
        const previousSocketId = currentP.socketId;
        currentP.socketId = socket.id;
        if (previousSocketId) {
          io.to(previousSocketId).emit(CALL_SOCKET_EVENTS.GCALL_JOINED_ELSEWHERE, {
            callId: call.callId,
          });
        }
      } else {
        if (isUserInCall(userId) || isUserInGroupCall(userId)) {
          return reply({ ok: false, reason: "busy" });
        }
        if (call.participants.size >= maxAllowed) {
          return reply({ ok: false, reason: "full" });
        }

        const profile = await getProfile(userId, socket.data?.fullName);

        if (call.participants.size >= maxAllowed) {
          return reply({ ok: false, reason: "unavailable" });
        }

        const peers = [...call.participants.entries()].map(([uid, p]) => ({
          userId: uid,
          fullName: p.fullName,
          avatar: p.avatar,
          audio: p.audio !== false,
          video: typeof p.video === "boolean" ? p.video : call.type === "video",
        }));

        call.participants.set(userId, {
          socketId: socket.id,
          fullName: profile.fullName,
          avatar: profile.avatar,
          audio: true,
          video: call.type === "video",
        });
        userGroup.set(userId, gid);
        call.everJoined.add(userId);
        call.maxParticipants = Math.max(
          call.maxParticipants,
          call.participants.size,
        );

        let becameAccepted = false;
        if (!call.everMulti) {
          call.everMulti = true;
          call.connectedAt = new Date();
          becameAccepted = true;
          if (call.timer) {
            clearTimeout(call.timer);
            call.timer = null;
          }
        }

        recordGroupParticipantEvent({
          callId: call.callId,
          userId,
          event: "joined",
          reason: "joined",
          allParticipants: [...call.everJoined],
          maxParticipants: call.maxParticipants,
          becameAccepted,
        }).catch(() => {});

        emitAdminCallLifecycleEvent("admin:call:participant_joined", {
          callId: call.callId,
          kind: "group",
          groupId: call.groupId,
          participantCount: call.participants.size,
        });

        socket.to(userId).emit(CALL_SOCKET_EVENTS.GCALL_JOINED_ELSEWHERE, {
          callId: call.callId,
        });

        for (const p of peers) {
          const canView = await canViewProfilePhoto(p.userId, userId);
          const targetSocket = call.participants.get(p.userId)?.socketId;
          if (targetSocket) {
            io.to(targetSocket).emit(CALL_SOCKET_EVENTS.GCALL_PEER_JOINED, {
              callId: call.callId,
              hostId: call.hostId || call.startedBy,
              ...profile,
              avatar: canView ? profile.avatar : "",
              audio: true,
              video: call.type === "video",
            });
          }
        }

        const safePeers = await Promise.all(
          peers.map(async (p) => {
            const canView = await canViewProfilePhoto(userId, p.userId);
            return {
              ...p,
              avatar: canView ? p.avatar : "",
            };
          }),
        );

        return reply({
          ok: true,
          callId: call.callId,
          type: call.type,
          hostId: call.hostId || call.startedBy,
          peers: safePeers,
          screenSharingUserId: call.screenSharingUserId || null,
        });
      }

      const peers = [...call.participants.entries()]
        .filter(([uid]) => uid !== userId)
        .map(([uid, p]) => ({
          userId: uid,
          fullName: p.fullName,
          avatar: p.avatar,
          audio: p.audio !== false,
          video: typeof p.video === "boolean" ? p.video : call.type === "video",
        }));

      reply({
        ok: true,
        callId: call.callId,
        type: call.type,
        peers,
        screenSharingUserId: call.screenSharingUserId || null,
      });
    } catch (err) {
      console.error("[gcall] join failed:", err?.message || err);
      reply({ ok: false, reason: "error" });
    }
  });

  socket.on(CALL_SOCKET_EVENTS.GCALL_STATUS, ({ groupId } = {}, ack) => {
    const reply = typeof ack === "function" ? ack : () => {};
    const call = calls.get(String(groupId || ""));
    if (!call || !call.memberIds.includes(userId)) {
      return reply({ active: false });
    }
    reply({
      active: true,
      callId: call.callId,
      type: call.type,
      count: call.participants.size,
      joined: call.participants.has(userId),
    });
  });

  socket.on(CALL_SOCKET_EVENTS.GCALL_SIGNAL, async ({ callId, to, data } = {}) => {
    const platformSettings = await getPlatformSettings().catch(() => null);
    if (platformSettings?.callsEnabled === false) return;
    const call = myCall(callId);
    if (!call || !data || !to || String(to) === userId) return;

    if (
      !socketLimiter.consume(
        userId,
        CALL_SOCKET_EVENTS.GCALL_SIGNAL,
        SOCKET_RATE_LIMITS.GCALL_SIGNAL,
      )
    ) {
      return;
    }

    const target = call.participants.get(String(to));
    if (!target) return;

    let validatedData = null;
    if (data.description) {
      const sdp = validateSdp(data.description);
      if (sdp) validatedData = { description: sdp };
    } else if (data.candidate) {
      const cand = validateIceCandidate(data.candidate);
      if (cand) validatedData = { candidate: cand };
    }

    if (!validatedData) return;

    io.to(target.socketId).emit(CALL_SOCKET_EVENTS.GCALL_SIGNAL, {
      callId,
      from: userId,
      data: validatedData,
    });
  });

  socket.on(CALL_SOCKET_EVENTS.GCALL_MEDIA, ({ callId, audio, video } = {}) => {
    const call = myCall(callId);
    if (!call) return;

    if (
      !socketLimiter.consume(
        userId,
        CALL_SOCKET_EVENTS.GCALL_MEDIA,
        SOCKET_RATE_LIMITS.GCALL_MEDIA,
      )
    ) {
      return;
    }

    const media = validateMediaPayload({ audio, video });
    const participant = call.participants.get(userId);
    if (participant) {
      participant.audio = media.audio;
      participant.video = media.video;
    }
    for (const [uid, p] of call.participants) {
      if (uid !== userId) {
        io.to(p.socketId).emit(CALL_SOCKET_EVENTS.GCALL_MEDIA, {
          callId,
          userId,
          audio: media.audio,
          video: media.video,
        });
      }
    }
  });

  socket.on(CALL_SOCKET_EVENTS.GCALL_LEAVE, ({ callId } = {}) => {
    const call = myCall(callId);
    if (call) removeParticipant(io, call, userId, "left");
  });

  socket.on(CALL_SOCKET_EVENTS.GCALL_REACTION, ({ callId, reaction } = {}, ack) => {
    const reply = typeof ack === "function" ? ack : () => {};
    const call = myCall(callId);
    if (!call) return reply({ ok: false, reason: "not-found" });

    if (
      !socketLimiter.consume(
        userId,
        CALL_SOCKET_EVENTS.GCALL_REACTION,
        SOCKET_RATE_LIMITS.GCALL_REACTION,
      )
    ) {
      return reply({ ok: false, reason: "rate_limited" });
    }

    if (!CALL_REACTIONS.includes(reaction)) {
      return reply({ ok: false, reason: "invalid-reaction" });
    }

    const payload = {
      callId,
      senderId: userId,
      reaction,
      timestamp: Date.now(),
    };

    for (const [uid, p] of call.participants) {
      io.to(p.socketId).emit(CALL_SOCKET_EVENTS.GCALL_REACTION, payload);
    }

    reply({ ok: true });
  });

  socket.on(CALL_SOCKET_EVENTS.GCALL_CAPTION, async ({ callId, text, isFinal, sourceLang } = {}, ack) => {
    const reply = typeof ack === "function" ? ack : () => {};
    const platformSettings = await getPlatformSettings().catch(() => null);
    if (platformSettings?.callsEnabled === false) {
      return reply({
        ok: false,
        code: "CALLING_DISABLED",
        reason: "calls-disabled",
        message: "Audio & Video Calling is currently disabled by the administrator.",
      });
    }
    if (platformSettings?.aiAssistantEnabled === false) {
      return reply({
        ok: false,
        reason: "ai-disabled",
        message: "AI Assistant features are currently disabled by platform administrators.",
      });
    }
    const call = myCall(callId);
    if (!call) return reply({ ok: false, reason: "not-found" });

    if (
      !socketLimiter.consume(
        userId,
        CALL_SOCKET_EVENTS.GCALL_CAPTION,
        SOCKET_RATE_LIMITS.GCALL_CAPTION,
      )
    ) {
      return reply({ ok: false, reason: "rate_limited" });
    }

    if (typeof text !== "string" || !text.trim()) {
      return reply({ ok: false, reason: "invalid-text" });
    }

    const payload = {
      callId,
      senderId: userId,
      text: text.trim().slice(0, 500),
      isFinal: Boolean(isFinal),
      sourceLang: typeof sourceLang === "string" ? sourceLang.slice(0, 10) : "en",
      timestamp: Date.now(),
    };

    for (const [uid, p] of call.participants) {
      if (uid !== userId) {
        io.to(p.socketId).emit(CALL_SOCKET_EVENTS.GCALL_CAPTION, payload);
      }
    }

    reply({ ok: true });
  });

  socket.on(CALL_SOCKET_EVENTS.GCALL_SCREENSHARE, ({ callId, isSharing } = {}, ack) => {
    const reply = typeof ack === "function" ? ack : () => {};
    const call = myCall(callId);
    if (!call) return reply({ ok: false, reason: "not-found" });

    if (
      !socketLimiter.consume(
        userId,
        CALL_SOCKET_EVENTS.GCALL_SCREENSHARE,
        SOCKET_RATE_LIMITS.GCALL_SCREENSHARE,
      )
    ) {
      return reply({ ok: false, reason: "rate_limited" });
    }

    if (!call.participants.has(userId)) {
      return reply({ ok: false, reason: "not-participant" });
    }

    // Host or active sharer authorization:
    // If stopping, only the active sharer or the host can stop it
    if (
      !isSharing &&
      call.screenSharingUserId &&
      String(call.screenSharingUserId) !== String(userId) &&
      String(call.hostId || call.startedBy) !== String(userId)
    ) {
      return reply({ ok: false, reason: "not-authorized" });
    }

    call.screenSharingUserId = isSharing ? userId : null;

    const payload = {
      callId,
      userId,
      isSharing: Boolean(isSharing),
    };

    for (const [uid, p] of call.participants) {
      if (uid !== userId) {
        io.to(p.socketId).emit(CALL_SOCKET_EVENTS.GCALL_SCREENSHARE, payload);
      }
    }

    reply({ ok: true, isSharing: Boolean(isSharing), screenSharingUserId: call.screenSharingUserId });
  });

  // Host Control: Kick participant from group call
  socket.on(CALL_SOCKET_EVENTS.GCALL_KICK, ({ callId, targetUserId } = {}, ack) => {
    const reply = typeof ack === "function" ? ack : () => {};
    const call = myCall(callId);
    if (!call) return reply({ ok: false, reason: "not-found" });

    if (
      !socketLimiter.consume(
        userId,
        CALL_SOCKET_EVENTS.GCALL_KICK,
        SOCKET_RATE_LIMITS.GCALL_KICK,
      )
    ) {
      return reply({ ok: false, reason: "rate_limited" });
    }

    // Authorization: Only the current host can kick participants
    if (String(call.hostId || call.startedBy) !== String(userId)) {
      return reply({ ok: false, reason: "unauthorized", message: "Only the call host can remove participants." });
    }

    const targetIdStr = String(targetUserId);
    if (targetIdStr === userId) {
      return reply({ ok: false, reason: "invalid-target", message: "Host cannot kick themselves." });
    }

    const targetP = call.participants.get(targetIdStr);
    if (!targetP) {
      return reply({ ok: false, reason: "peer-not-in-call" });
    }

    io.to(targetP.socketId).emit(CALL_SOCKET_EVENTS.GCALL_KICK, {
      callId,
      kickedBy: userId,
      reason: "removed-by-host",
    });

    removeParticipant(io, call, targetIdStr, "removed-by-host");
    reply({ ok: true });
  });

  // Host / Self Control: Request peer mute
  socket.on(CALL_SOCKET_EVENTS.GCALL_MUTE_PEER, ({ callId, targetUserId } = {}, ack) => {
    const reply = typeof ack === "function" ? ack : () => {};
    const call = myCall(callId);
    if (!call) return reply({ ok: false, reason: "not-found" });

    if (
      !socketLimiter.consume(
        userId,
        CALL_SOCKET_EVENTS.GCALL_MUTE_PEER,
        SOCKET_RATE_LIMITS.GCALL_MUTE_PEER,
      )
    ) {
      return reply({ ok: false, reason: "rate_limited" });
    }

    // Only current host can mute others
    if (String(call.hostId || call.startedBy) !== String(userId)) {
      return reply({ ok: false, reason: "unauthorized" });
    }

    const targetP = call.participants.get(String(targetUserId));
    if (targetP) {
      io.to(targetP.socketId).emit(CALL_SOCKET_EVENTS.GCALL_MUTE_PEER, {
        callId,
        requestedBy: userId,
      });
    }

    reply({ ok: true });
  });

  socket.on(CALL_SOCKET_EVENTS.GCALL_HEARTBEAT, ({ callId } = {}, ack) => {
    const reply = typeof ack === "function" ? ack : () => {};
    if (
      !socketLimiter.consume(
        userId,
        CALL_SOCKET_EVENTS.CALL_HEARTBEAT,
        SOCKET_RATE_LIMITS.CALL_HEARTBEAT,
      )
    ) {
      return reply({ ok: false, reason: "rate_limited" });
    }
    const call = myCall(callId);
    if (!call) return reply({ ok: false, reason: "not-found" });
    call.lastHeartbeatAt = new Date();
    touchCallHeartbeat(callId, "group").catch(() => {});
    reply({ ok: true, serverTime: Date.now() });
  });

  socket.on(CALL_SOCKET_EVENTS.GCALL_QUALITY_STATS, async (payload = {}, ack) => {
    const reply = typeof ack === "function" ? ack : () => {};
    if (
      !socketLimiter.consume(
        userId,
        CALL_SOCKET_EVENTS.CALL_QUALITY_STATS,
        SOCKET_RATE_LIMITS.CALL_QUALITY_STATS,
      )
    ) {
      return reply({ ok: false, reason: "rate_limited" });
    }

    const { callId, ...metrics } = payload || {};
    const call = myCall(callId);
    if (!call) return reply({ ok: false, reason: "not-found" });

    const result = await recordCallQualityTelemetry({
      callId,
      userId,
      kind: "group",
      payload: metrics,
    });
    if (!result.ok) {
      return reply({ ok: false, reason: result.reason || "rejected" });
    }
    reply({ ok: true, qualitySummary: result.qualitySummary });
  });

  socket.on("disconnect", () => {
    socketLimiter.reset(userId);
    const gid = userGroup.get(userId);
    const call = gid && calls.get(gid);
    if (call && call.participants.get(userId)?.socketId === socket.id) {
      removeParticipant(io, call, userId, "disconnected");
    }
  });
}
