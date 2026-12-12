import express from "express";
import { Server } from "socket.io";
import http from "http";
import jwt from "jsonwebtoken";
import Message from "../../modules/messaging/models/message.model.js";
import Group from "../../modules/groups/models/group.model.js";
import User from "../../modules/users/models/users.model.js";
import Contact from "../../modules/contacts/models/contact.model.js";
import Session from "../../modules/auth/models/session.model.js";
import DeviceKey from "../../modules/e2ee/models/device-key.model.js";
import { accessToken as accessTokenSecret } from "../../modules/auth/constants/auth.constants.js";
import { corsOriginValidator } from "../../shared/constants/app.constants.js";
import httpCorsOptions from "../../config/http-cors.config.js";
import {
  BLOCK_CACHE_TTL_MS,
  SOCKET_THROTTLE_MS,
} from "../../modules/messaging/constants/messages.constants.js";
import { registerCallHandlers } from "../../modules/calling/signaling/callSignaling.js";
import { safeHandler } from "./socket-safe.js";
import { socketLimiter } from "./socket-rate-limit.js";
import { SOCKET_RATE_LIMITS } from "../../shared/constants/rate-limit.constants.js";
import {
  registerGroupCallHandlers,
  isUserInGroupCall,
} from "../../modules/calling/signaling/groupCallSignaling.js";
import { registerLocationHandlers } from "../../modules/messaging/utils/locationSharing.js";
import { registerAdminSocketNamespace } from "../../modules/admin/socket/admin.socket.js";
import { getPlatformSettings } from "../../modules/admin/settings/settings.service.js";
import {
  isAdminAccount,
  validateUserRoleInvariants,
} from "../../modules/admin/rbac/permission.service.js";

const app = express();
const server = http.createServer(app);

const io = new Server(server, {
  cors: {
    origin: corsOriginValidator,
    credentials: true,
    methods: httpCorsOptions.methods,
    allowedHeaders: httpCorsOptions.allowedHeaders,
  },
  transports: ["websocket", "polling"],
  pingTimeout: 60000,
  pingInterval: 25000,
});

import {
  groupRoom,
  settingsRoom,
  onlineUsers,
  DEFAULT_PRIVACY,
  privacyByUser,
  cleanPrivacy,
  getPrivacy,
  getOrFetchPrivacy,
  loadPrivacy,
  isUserOnline,
} from "./socket-state.js";

export {
  groupRoom,
  settingsRoom,
  onlineUsers,
  DEFAULT_PRIVACY,
  privacyByUser,
  cleanPrivacy,
  getPrivacy,
  getOrFetchPrivacy,
  loadPrivacy,
  isUserOnline,
};

const isObjectId = (v) => typeof v === "string" && /^[a-f\d]{24}$/i.test(v);

const blockCache = new Map();

export const invalidateBlockCacheForUser = (userId) => {
  const uid = String(userId || "");
  if (!uid) {
    blockCache.clear();
    return;
  }
  for (const key of blockCache.keys()) {
    const [a, b] = key.split(":");
    if (a === uid || b === uid) blockCache.delete(key);
  }
};

const isBlockedEitherWay = async (a, b) => {
  const key = a < b ? `${a}:${b}` : `${b}:${a}`;
  const hit = blockCache.get(key);

  if (hit && hit.exp > Date.now()) return hit.value;

  let value = false;
  try {
    const found = await User.exists({
      $or: [
        { _id: a, blockedUsers: b },
        { _id: b, blockedUsers: a },
      ],
    });
    value = Boolean(found);
  } catch (e) {
    console.error("[socket] block check failed:", e?.message || e);
  }

  blockCache.set(key, { value, exp: Date.now() + BLOCK_CACHE_TTL_MS });

  if (blockCache.size > 5000) {
    const now = Date.now();
    for (const [k, v] of blockCache) if (v.exp <= now) blockCache.delete(k);
  }

  return value;
};

export const isUserViewingChat = async (receiverId, senderId) => {
  const sockets = await io.in(receiverId.toString()).fetchSockets();

  return sockets.some((s) => s.data.activeChatId === senderId.toString());
};

export const isUserViewingGroup = async (userId, groupId) => {
  if (!userId || !groupId) return false;
  const sockets = await io.in(String(userId)).fetchSockets();
  return sockets.some((s) => String(s.data.activeGroupId || "") === String(groupId));
};

export const emitToChatViewers = async (targetUserId, eventName, payload) => {
  if (!targetUserId || !eventName) return;
  try {
    const targetStr = String(targetUserId);
    const sockets = await io.fetchSockets();
    for (const s of sockets) {
      if (s.data?.activeChatId && String(s.data.activeChatId) === targetStr) {
        s.emit(eventName, payload);
      }
    }
  } catch (err) {
    console.warn(`[socket] emitToChatViewers(${eventName}) failed:`, err?.message);
  }
};

export const disconnectUser = (userId) => {
  if (!userId) return;
  io.in(String(userId)).disconnectSockets(true);
};

export const disconnectUserSession = async (userId, sessionId) => {
  if (!userId || !sessionId) return;
  try {
    const sockets = await io.in(String(userId)).fetchSockets();
    for (const s of sockets) {
      if (s.data?.sessionId && String(s.data.sessionId) === String(sessionId)) {
        s.disconnect(true);
      }
    }
  } catch (err) {
    console.error("[socket] disconnectUserSession error:", err?.message || err);
  }
};

export const emitToUserSession = async (userId, sessionId, event, payload) => {
  if (!userId || !sessionId || !event) return;
  try {
    const sockets = await io.in(String(userId)).fetchSockets();
    for (const socket of sockets) {
      if (String(socket.data?.sessionId || "") === String(sessionId)) {
        socket.emit(event, payload);
      }
    }
  } catch (err) {
    console.error("[socket] emitToUserSession error:", err?.message || err);
  }
};

export const emitToTrustedDevices = async (
  userId,
  trustedDeviceIds,
  event,
  payload,
  { excludeSessionId = null, excludeDeviceId = null } = {},
) => {
  if (!userId || !event) return 0;
  try {
    const trustedSet = new Set((trustedDeviceIds || []).map(String).filter(Boolean));
    if (trustedSet.size === 0) return 0;

    const sockets = await io.in(String(userId)).fetchSockets();
    let delivered = 0;
    for (const sock of sockets) {
      if (sock.data?.deviceVerified !== true) {
        continue;
      }
      if (
        excludeSessionId &&
        sock.data?.sessionId &&
        String(sock.data.sessionId) === String(excludeSessionId)
      ) {
        continue;
      }
      if (
        excludeDeviceId &&
        sock.data?.deviceId &&
        String(sock.data.deviceId) === String(excludeDeviceId)
      ) {
        continue;
      }
      // Strict requirement: socket must have an authenticated, verified trusted deviceId
      if (!sock.data?.deviceId || !trustedSet.has(String(sock.data.deviceId))) {
        continue;
      }
      sock.emit(event, payload);
      delivered += 1;
    }
    return delivered;
  } catch (err) {
    console.error("[socket] emitToTrustedDevices error:", err?.message || err);
    return 0;
  }
};

export const emitToRequestingDevice = async (
  userId,
  { sessionId = null, deviceId = null } = {},
  event,
  payload,
) => {
  if (!userId || !event) return 0;
  try {
    const candidateRooms = [];
    if (sessionId) candidateRooms.push(`device-session:${String(sessionId)}`);
    if (deviceId) candidateRooms.push(`device:${String(userId)}:${String(deviceId)}`);
    if (candidateRooms.length === 0) return 0;

    const seenSocketIds = new Set();
    let delivered = 0;
    for (const roomName of candidateRooms) {
      const sockets = await io.in(roomName).fetchSockets();
      for (const sock of sockets) {
        if (String(sock.data?.userId || "") !== String(userId)) continue;
        if (seenSocketIds.has(sock.id)) continue;
        seenSocketIds.add(sock.id);
        sock.emit(event, payload);
        delivered += 1;
      }
    }
    return delivered;
  } catch (err) {
    console.error("[socket] emitToRequestingDevice error:", err?.message || err);
    return 0;
  }
};

export const disconnectUserDevice = async (userId, deviceId) => {
  if (!userId || !deviceId) return;
  try {
    const cleanDeviceId = String(deviceId);
    const rooms = [String(userId), `device:${String(userId)}:${cleanDeviceId}`];
    const seen = new Set();
    for (const room of rooms) {
      const sockets = await io.in(room).fetchSockets();
      for (const s of sockets) {
        if (seen.has(s.id)) continue;
        if (
          String(s.data?.userId || "") === String(userId) &&
          String(s.data?.deviceId || "") === cleanDeviceId
        ) {
          seen.add(s.id);
          s.disconnect(true);
        }
      }
    }
  } catch (err) {
    console.error("[socket] disconnectUserDevice error:", err?.message || err);
  }
};

export const emitToUserDevice = async (userId, deviceId, event, payload) => {
  if (!userId || !deviceId || !event) return 0;
  try {
    const cleanDeviceId = String(deviceId);
    const sockets = await io.in(`device:${String(userId)}:${cleanDeviceId}`).fetchSockets();
    let delivered = 0;
    for (const sock of sockets) {
      if (String(sock.data?.userId || "") !== String(userId)) continue;
      sock.emit(event, payload);
      delivered += 1;
    }
    return delivered;
  } catch (err) {
    console.error("[socket] emitToUserDevice error:", err?.message || err);
    return 0;
  }
};

export const promoteSessionSocketTrust = async (userId, sessionId, deviceId = null) => {
  if (!userId || !sessionId) return 0;
  try {
    const sockets = await io.in(`device-session:${String(sessionId)}`).fetchSockets();
    let promoted = 0;
    const uid = String(userId);
    for (const sock of sockets) {
      if (String(sock.data?.userId || "") !== uid) continue;
      const wasVerified = sock.data.deviceVerified === true;
      sock.data.deviceVerified = true;
      sock.data.deviceTrustStatus = "verified";
      if (deviceId) {
        sock.data.deviceId = String(deviceId);
        sock.join(`device:${uid}:${String(deviceId)}`);
      }
      sock.join(uid);
      if (!wasVerified) {
        try {
          const groups = await Group.find({ "members.userId": uid })
            .select("_id")
            .lean();
          for (const g of groups) {
            sock.join(groupRoom(g._id));
          }
          if (!onlineUsers.has(uid)) onlineUsers.set(uid, new Set());
          onlineUsers.get(uid).add(sock.id);
          registerCallHandlers(io, sock, {
            isUserOnline,
            isBusy: isUserInGroupCall,
          });
          registerGroupCallHandlers(io, sock);
          registerLocationHandlers(io, sock, { isBlockedEitherWay });
          sock.emit("device:trust:verified", {
            deviceId: sock.data.deviceId || null,
            trustStatus: "verified",
          });
        } catch {}
      }
      promoted += 1;
    }
    return promoted;
  } catch (err) {
    console.error("[socket] promoteSessionSocketTrust error:", err?.message || err);
    return 0;
  }
};

export const disconnectOtherUserSessions = async (userId, keepSessionId) => {
  if (!userId) return;
  try {
    const sockets = await io.in(String(userId)).fetchSockets();
    for (const s of sockets) {
      if (
        !keepSessionId ||
        (s.data?.sessionId &&
          String(s.data.sessionId) !== String(keepSessionId))
      ) {
        s.disconnect(true);
      }
    }
  } catch (err) {
    console.error(
      "[socket] disconnectOtherUserSessions error:",
      err?.message || err,
    );
  }
};

const parseCookies = (header = "") => {
  if (!header || typeof header !== "string") return {};
  try {
    return Object.fromEntries(
      header
        .split(";")
        .map((c) => {
          const i = c.indexOf("=");

          if (i < 0) return null;

          const rawKey = c.slice(0, i).trim();
          const rawVal = c.slice(i + 1).trim();
          try {
            return [rawKey, decodeURIComponent(rawVal)];
          } catch {
            return [rawKey, rawVal];
          }
        })
        .filter(Boolean),
    );
  } catch {
    return {};
  }
};

io.use(async (socket, next) => {
  try {
    const platformSettings = await getPlatformSettings();

    const cookies = parseCookies(socket.handshake.headers?.cookie);
    const authHeader = socket.handshake.headers?.authorization;
    const token =
      socket.handshake.auth?.token ||
      (authHeader?.startsWith("Bearer ") ? authHeader.slice(7) : authHeader) ||
      cookies.accessToken ||
      socket.handshake.query?.token;

    if (!token) {
      if (platformSettings?.maintenanceMode) {
        return next(new Error("MAINTENANCE_MODE"));
      }
      console.error(
        `[socket] Connection rejected: No auth token provided in handshake auth, headers, or cookies. Remote: ${socket.handshake.address}`,
      );
      return next(new Error("Unauthorized: No token provided"));
    }

    let decoded;
    try {
      decoded = jwt.verify(token, accessTokenSecret);
    } catch (err) {
      if (platformSettings?.maintenanceMode) {
        return next(new Error("MAINTENANCE_MODE"));
      }
      console.error(
        `[socket] Connection rejected: Token verification failed (${err.message})`,
      );
      return next(new Error(`Unauthorized: Invalid token (${err.message})`));
    }

    let sessionDoc = null;
    if (decoded.sessionId) {
      sessionDoc = await Session.findById(decoded.sessionId)
        .select("revoked expiresAt userId deviceId deviceTrustStatus")
        .lean();

      if (!sessionDoc || sessionDoc.revoked || sessionDoc.expiresAt < new Date()) {
        if (platformSettings?.maintenanceMode) {
          return next(new Error("MAINTENANCE_MODE"));
        }
        console.error(
          `[socket] Connection rejected: Session ${decoded.sessionId} revoked or expired`,
        );
        return next(new Error("Unauthorized: Session revoked or expired"));
      }

      if (String(sessionDoc.userId) !== String(decoded.id)) {
        console.error(
          `[socket] Connection rejected: Session user mismatch (${sessionDoc.userId} !== ${decoded.id})`,
        );
        return next(new Error("Unauthorized: Invalid session owner"));
      }
    }

    const user = await User.findById(decoded.id)
      .select("fullName avatar tokenVersion status role adminRole adminRoles")
      .lean();

    if (!user) {
      console.error(`[socket] Connection rejected: User ${decoded.id} not found`);
      return next(new Error("Unauthorized: User not found"));
    }

    if (user.status && user.status !== "active") {
      console.error(
        `[socket] Connection rejected: User ${decoded.id} account ${user.status}`,
      );
      return next(new Error(`Forbidden: Account ${user.status}`));
    }

    if (decoded.tokenVersion === undefined) {
      console.error(
        `[socket] Connection rejected: Missing tokenVersion in token for user ${decoded.id}`,
      );
      return next(new Error("Unauthorized: Missing token version"));
    }

    if (
      user.tokenVersion !== undefined &&
      decoded.tokenVersion < user.tokenVersion
    ) {
      console.error(
        `[socket] Connection rejected: Token version invalidated for user ${decoded.id}`,
      );
      return next(new Error("Unauthorized: Token version invalidated"));
    }

    const isAdmin =
      isAdminAccount(user) && validateUserRoleInvariants(user).valid;

    if (platformSettings?.maintenanceMode && !isAdmin) {
      return next(new Error("MAINTENANCE_MODE"));
    }

    const rawDeviceId =
      socket.handshake.auth?.deviceId ||
      socket.handshake.headers?.["x-device-id"] ||
      socket.handshake.query?.deviceId ||
      null;
    const handshakeDeviceId =
      typeof rawDeviceId === "string" &&
      rawDeviceId.trim() &&
      rawDeviceId.trim() !== "device-session-fallback"
        ? rawDeviceId.trim().slice(0, 128)
        : null;

    if (
      sessionDoc?.deviceId &&
      handshakeDeviceId &&
      String(sessionDoc.deviceId) !== String(handshakeDeviceId)
    ) {
      return next(new Error("Forbidden: Device session mismatch"));
    }

    if (sessionDoc?.deviceTrustStatus === "revoked") {
      return next(new Error("Unauthorized: Device revoked"));
    }

    const effectiveDeviceId = sessionDoc?.deviceId || handshakeDeviceId || null;
    let deviceTrustStatus = sessionDoc?.deviceTrustStatus || null;
    let deviceVerified = true;

    if (effectiveDeviceId) {
      const dev = await DeviceKey.findOne({
        userId: decoded.id,
        deviceId: effectiveDeviceId,
      })
        .select("isRevoked trusted trustStatus")
        .lean();

      if (dev?.isRevoked || dev?.trustStatus === "revoked") {
        if (sessionDoc?.deviceTrustStatus !== "pending_verification") {
          return next(new Error("Unauthorized: Device revoked"));
        }
        deviceTrustStatus = "pending_verification";
        deviceVerified = false;
      } else if (sessionDoc?.deviceTrustStatus === "pending_verification") {
        deviceTrustStatus = "pending_verification";
        deviceVerified = false;
      } else if (dev) {
        deviceVerified = dev.trustStatus === "verified" && dev.trusted !== false;
        deviceTrustStatus =
          dev.trustStatus ||
          (deviceVerified ? "verified" : "pending_verification");
      } else {
        const hasVerifiedDevices = await DeviceKey.exists({
          userId: decoded.id,
          isRevoked: false,
          trusted: { $ne: false },
          trustStatus: { $in: ["verified", null] },
        });
        if (hasVerifiedDevices) {
          deviceTrustStatus = "pending_verification";
          deviceVerified = false;
        }
      }
    } else if (
      sessionDoc?.deviceTrustStatus === "pending_verification" ||
      sessionDoc?.deviceTrustStatus === "expired"
    ) {
      deviceVerified = false;
    }

    socket.data.userId = String(decoded.id);
    socket.data.fullName = user.fullName || decoded.fullName;
    socket.data.avatar = user.avatar?.url || "";
    socket.data.sessionId = decoded.sessionId || null;
    socket.data.deviceId = effectiveDeviceId;
    socket.data.deviceVerified = Boolean(deviceVerified);
    socket.data.deviceTrustStatus = deviceTrustStatus || "legacy_untracked";
    socket.data.isAdmin = isAdmin;

    next();
  } catch (err) {
    console.error(
      "[socket] Auth middleware unexpected error:",
      err?.message || err,
    );
    return next(new Error(`Unauthorized: ${err?.message || "Server error"}`));
  }
});

async function markPendingAsDelivered(userId) {
  try {
    const pending = await Message.find({
      receiverId: userId,
      status: "sent",
      isDeleted: false,
      $or: [{ expiresAt: null }, { expiresAt: { $gt: new Date() } }],
    }).select("_id senderId");

    if (!pending.length) return;

    const now = new Date();
    const ids = pending.map((m) => m._id);

    await Message.updateMany(
      { _id: { $in: ids }, status: "sent" },
      { $set: { status: "delivered", deliveredAt: now } },
    );

    const bySender = {};

    for (const m of pending) {
      const sid = m.senderId.toString();
      (bySender[sid] ||= []).push(m._id);
    }

    for (const [senderId, messageIds] of Object.entries(bySender)) {
      io.to(senderId).emit("messagesDelivered", {
        messageIds,
        deliveredAt: now,
      });
    }
  } catch (error) {
    console.error("markPendingAsDelivered failed:", error?.message || error);
  }
}

export const getAuthorizedOnlineUsersForViewer = async (viewerId) => {
  const vId = String(viewerId);
  const activeIds = Array.from(onlineUsers.keys());
  if (!activeIds.length) return [];

  const candidates = [];
  const contactsCheckIds = [];

  for (const id of activeIds) {
    if (id === vId) {
      candidates.push(id);
      continue;
    }
    const priv = getPrivacy(id);
    let onlineVis =
      priv.showOnlineStatus === false
        ? "nobody"
        : (priv.onlineStatusVisibility ?? "everyone");
    if (onlineVis === "same_as_last_seen") {
      onlineVis = priv.lastSeenVisibility ?? "everyone";
    }

    if (onlineVis === "nobody") {
      continue;
    }
    if (onlineVis === "everyone") {
      candidates.push(id);
    } else if (onlineVis === "contacts" || onlineVis === "contacts_except") {
      contactsCheckIds.push(id);
    }
  }

  const allToCheck = [
    ...candidates.filter((id) => id !== vId),
    ...contactsCheckIds,
  ];
  if (!allToCheck.length) return candidates.filter((id) => id === vId);

  const [savedContacts, blockers, meDoc] = await Promise.all([
    contactsCheckIds.length
      ? Contact.find({ ownerId: { $in: contactsCheckIds }, contactId: vId })
          .select("ownerId")
          .lean()
      : Promise.resolve([]),
    User.find({ _id: { $in: allToCheck }, blockedUsers: vId })
      .select("_id")
      .lean(),
    User.findById(vId).select("blockedUsers").lean(),
  ]);

  const savedSet = new Set(savedContacts.map((c) => String(c.ownerId)));
  const blockedMe = new Set(blockers.map((b) => String(b._id)));
  const blockedByMe = new Set((meDoc?.blockedUsers || []).map(String));

  const authorized = [];
  for (const id of activeIds) {
    if (id === vId) {
      authorized.push(id);
      continue;
    }
    if (blockedMe.has(id) || blockedByMe.has(id)) {
      continue;
    }
    const priv = getPrivacy(id);
    let onlineVis =
      priv.showOnlineStatus === false
        ? "nobody"
        : (priv.onlineStatusVisibility ?? "everyone");
    let exceptions = priv.lastSeenExceptions || [];
    if (onlineVis === "same_as_last_seen") {
      onlineVis = priv.lastSeenVisibility ?? "everyone";
      exceptions = priv.lastSeenExceptions || [];
    }

    if (onlineVis === "nobody") {
      continue;
    }
    if (onlineVis === "everyone") {
      authorized.push(id);
    } else if (onlineVis === "contacts" && savedSet.has(id)) {
      authorized.push(id);
    } else if (onlineVis === "contacts_except" && savedSet.has(id)) {
      const isExcluded = (exceptions || []).some((ex) => String(ex) === vId);
      if (!isExcluded) authorized.push(id);
    }
  }

  return authorized;
};

export const sendAuthorizedOnlineList = async (userId) => {
  try {
    const list = await getAuthorizedOnlineUsersForViewer(userId);
    io.to(String(userId)).emit("getOnlineUsers", { online: list, hidden: [] });
  } catch (err) {
    console.error(
      `[socket] sendAuthorizedOnlineList error for ${userId}:`,
      err?.message || err,
    );
  }
};

export const notifyUserPresenceChange = async (
  userId,
  isOnline,
  lastSeen = null,
) => {
  const uId = String(userId);
  const priv = await getOrFetchPrivacy(uId);

  io.to(uId).emit("presence:updated", {
    userId: uId,
    isOnline,
    lastSeen: isOnline ? null : lastSeen,
  });

  let onlineVis =
    priv.showOnlineStatus === false
      ? "nobody"
      : (priv.onlineStatusVisibility ?? "everyone");
  let onlineExceptions = priv.lastSeenExceptions || [];
  if (onlineVis === "same_as_last_seen") {
    onlineVis = priv.lastSeenVisibility ?? "everyone";
    onlineExceptions = priv.lastSeenExceptions || [];
  }

  const lastSeenVis = priv.lastSeenVisibility ?? "everyone";
  const lastSeenExceptions = priv.lastSeenExceptions || [];

  const activeViewerIds = Array.from(onlineUsers.keys()).filter(
    (id) => id !== uId,
  );
  if (!activeViewerIds.length) return;

  const contactsOfU = await Contact.find({
    ownerId: uId,
    contactId: { $in: activeViewerIds },
  })
    .select("contactId")
    .lean();
  const contactViewerIds = new Set(contactsOfU.map((c) => String(c.contactId)));

  const [blockers, uDoc] = await Promise.all([
    User.find({ _id: { $in: activeViewerIds }, blockedUsers: uId })
      .select("_id")
      .lean(),
    User.findById(uId).select("blockedUsers").lean(),
  ]);
  const blockerSet = new Set(blockers.map((b) => String(b._id)));
  const myBlockedSet = new Set((uDoc?.blockedUsers || []).map(String));

  for (const viewerId of activeViewerIds) {
    if (blockerSet.has(viewerId) || myBlockedSet.has(viewerId)) continue;

    const isContact = contactViewerIds.has(viewerId);
    const isExcludedFromOnline = (onlineExceptions || []).some(
      (ex) => String(ex) === viewerId,
    );
    const isExcludedFromLastSeen = (lastSeenExceptions || []).some(
      (ex) => String(ex) === viewerId,
    );

    const canSeeOnline =
      onlineVis === "everyone" ||
      (onlineVis === "contacts" && isContact) ||
      (onlineVis === "contacts_except" && isContact && !isExcludedFromOnline);

    const canSeeLastSeen =
      lastSeenVis === "everyone" ||
      (lastSeenVis === "contacts" && isContact) ||
      (lastSeenVis === "contacts_except" &&
        isContact &&
        !isExcludedFromLastSeen);

    if (isOnline) {
      io.to(viewerId).emit("presence:updated", {
        userId: uId,
        isOnline: canSeeOnline,
        lastSeen: !canSeeOnline && canSeeLastSeen ? lastSeen : null,
      });
    } else {
      if (canSeeOnline || canSeeLastSeen) {
        io.to(viewerId).emit("presence:updated", {
          userId: uId,
          isOnline: false,
          lastSeen: canSeeLastSeen ? lastSeen : null,
        });
      }
    }
  }

  for (const viewerId of activeViewerIds) {
    sendAuthorizedOnlineList(viewerId);
  }
};

const emitToAuthorizedOnlineViewers = async (userId, emitFn) => {
  const uId = String(userId);
  const activeViewerIds = Array.from(onlineUsers.keys()).filter(
    (id) => id !== uId,
  );
  if (!activeViewerIds.length) return;

  try {
    const [blockers, uDoc] = await Promise.all([
      User.find({ _id: { $in: activeViewerIds }, blockedUsers: uId })
        .select("_id")
        .lean(),
      User.findById(uId).select("blockedUsers").lean(),
    ]);
    const blockerSet = new Set(blockers.map((b) => String(b._id)));
    const myBlockedSet = new Set((uDoc?.blockedUsers || []).map(String));

    for (const vId of activeViewerIds) {
      if (!blockerSet.has(vId) && !myBlockedSet.has(vId)) {
        emitFn(vId);
      }
    }
  } catch {
    // non-fatal
  }
};

export const emitProfileUpdatedToAuthorized = async (userId) => {
  const uId = String(userId);
  io.to(uId).emit("user:profile-updated", { userId: uId });
  await emitToAuthorizedOnlineViewers(uId, (vId) => {
    io.to(vId).emit("user:profile-updated", { userId: uId });
  });
};

/**
 * Broadcasts a viewer-safe badge visibility invalidation to non-blocked online viewers
 * without exposing the owner's private visibility policy (`contacts` vs `private`).
 */
export const emitBadgeVisibilityToAuthorized = async (
  userId,
  { version, updatedAt } = {},
) => {
  const uId = String(userId);
  const viewerPayload = {
    userId: uId,
    ...(typeof version === "number" ? { version } : {}),
    updatedAt: updatedAt || new Date().toISOString(),
  };
  await emitToAuthorizedOnlineViewers(uId, (vId) => {
    io.to(vId).emit("badge:visibility:updated", viewerPayload);
    io.to(vId).emit("badge:visibility-updated", viewerPayload);
  });
};

/**
 * Broadcasts a viewer-safe featured-badge invalidation to non-blocked online viewers.
 * Viewers verify visibility rules via GET /badges/user/:userId.
 */
export const emitBadgeFeaturedToAuthorized = async (
  userId,
  { updatedAt } = {},
) => {
  const uId = String(userId);
  const viewerPayload = {
    userId: uId,
    updatedAt: updatedAt || new Date().toISOString(),
  };
  await emitToAuthorizedOnlineViewers(uId, (vId) => {
    io.to(vId).emit("badge:featured:updated", viewerPayload);
  });
};

export const broadcastOnline = async () => {
  for (const id of onlineUsers.keys()) {
    sendAuthorizedOnlineList(id);
  }
};

const directTypingSockets = new Map();
const TYPING_IDLE_TIMEOUT_MS = 6000;

const clearDirectTyping = (socket, to) => {
  const userId = String(socket?.data?.userId || "");
  const targetId = String(to || "");
  if (!userId || !targetId) return;

  const timeout = socket.data?.typingTimeouts?.get(targetId);
  if (timeout) clearTimeout(timeout);
  socket.data?.typingTimeouts?.delete(targetId);
  socket.data?.typingTo?.delete(targetId);

  const key = `${userId}:${targetId}`;
  const activeSockets = directTypingSockets.get(key);
  if (!activeSockets) return;
  activeSockets.delete(socket.id);
  if (activeSockets.size) return;

  directTypingSockets.delete(key);
  io.to(targetId).emit("typing", { from: userId, isTyping: false });
};

const startDirectTyping = (socket, to) => {
  const userId = String(socket.data.userId);
  const targetId = String(to);
  const key = `${userId}:${targetId}`;
  let activeSockets = directTypingSockets.get(key);
  if (!activeSockets) {
    activeSockets = new Set();
    directTypingSockets.set(key, activeSockets);
  }
  const wasTyping = activeSockets.size > 0;
  activeSockets.add(socket.id);
  socket.data.typingTo.add(targetId);

  const previousTimeout = socket.data.typingTimeouts.get(targetId);
  if (previousTimeout) clearTimeout(previousTimeout);
  const timeout = setTimeout(() => clearDirectTyping(socket, targetId), TYPING_IDLE_TIMEOUT_MS);
  timeout.unref?.();
  socket.data.typingTimeouts.set(targetId, timeout);

  if (!wasTyping) {
    io.to(targetId).emit("typing", { from: userId, isTyping: true });
  }
};

export const refreshPrivacy = async (userId) => {
  const uId = String(userId);
  invalidateBlockCacheForUser(uId);
  await loadPrivacy(uId);
  const priv = getPrivacy(uId);
  const updatedAt = priv.updatedAt || new Date().toISOString();
  const version = Number(priv.version || 1);
  const envelope = {
    type: "privacy",
    version,
    updatedAt,
    settings: priv,
  };
  const ownerBadgeVisPayload = {
    userId: uId,
    badgeVisibility: priv.badgeVisibility || "public",
    visibility: priv.badgeVisibility || "public",
    version,
    updatedAt,
  };

  io.to(uId).to(settingsRoom(uId)).emit("privacy:settings-updated", priv);
  io.to(uId).to(settingsRoom(uId)).emit("privacy:update", priv);
  io.to(uId).to(settingsRoom(uId)).emit("privacy:updated", envelope);
  io.to(uId).to(settingsRoom(uId)).emit("settings:updated", envelope);
  io.to(uId).to(settingsRoom(uId)).emit("badge:visibility:updated", ownerBadgeVisPayload);
  io.to(uId).to(settingsRoom(uId)).emit("badge:visibility-updated", ownerBadgeVisPayload);
  io.to(uId).to(settingsRoom(uId)).emit("security:updated", {
    type: "security",
    version,
    updatedAt,
    security: {
      chatLockEnabled: Boolean(priv.chatLockEnabled),
      lockedChatsCount: Array.isArray(priv.lockedChats)
        ? priv.lockedChats.length
        : 0,
    },
  });
  await Promise.all([
    emitProfileUpdatedToAuthorized(uId),
    emitBadgeVisibilityToAuthorized(uId, { version, updatedAt }),
  ]);

  try {
    const isOnline = isUserOnline(uId);
    const uDoc = await User.findById(uId).select("lastSeen").lean();
    await notifyUserPresenceChange(uId, isOnline, uDoc?.lastSeen || null);
    await broadcastOnline();
  } catch (err) {
    console.error(
      `[socket] refreshPrivacy presence update error for ${uId}:`,
      err?.message || err,
    );
  }

  if (priv.typingIndicator === false) {
    const socketIds = onlineUsers.get(uId);
    if (socketIds) {
      for (const sId of socketIds) {
        const sock = io.sockets.sockets.get(sId);
        if (sock) {
          if (sock.data?.typingTo?.size) {
            for (const to of sock.data.typingTo) {
              clearDirectTyping(sock, to);
            }
          }
          if (sock.data?.typingGroups?.size) {
            for (const gId of sock.data.typingGroups) {
              const room = groupRoom(gId);
              io.to(room).emit("group:typing", {
                groupId: gId,
                userId: uId,
                fullName: sock.data?.fullName,
                isTyping: false,
              });
            }
            sock.data.typingGroups.clear();
          }
        }
      }
    }
  }
};

io.on("connection", (socket) => {
  const userId = socket.data.userId;

  socket.use(async (packet, next) => {
    try {
      const eventName = Array.isArray(packet) ? packet[0] : "";
      if (socket.data?.deviceVerified !== true && eventName !== "device:identify") {
        return next(new Error("DEVICE_VERIFICATION_REQUIRED"));
      }
      if (socket.data?.isAdmin === true) {
        return next();
      }
      const platformSettings = await getPlatformSettings();
      if (platformSettings?.maintenanceMode) {
        socket.emit("platform:settings_updated", {
          maintenanceMode: true,
          maintenanceMessage: platformSettings.maintenanceMessage,
          maintenanceEndAt: platformSettings.maintenanceEndAt
            ? new Date(platformSettings.maintenanceEndAt).toISOString()
            : null,
        });
        const err = new Error("MAINTENANCE_MODE");
        socket.disconnect(false);
        return next(err);
      }
      return next();
    } catch {
      return next();
    }
  });

  console.log("[socket] connected:", userId, socket.id, "verified:", socket.data.deviceVerified);

  if (socket.data.sessionId) {
    socket.join(`device-session:${String(socket.data.sessionId)}`);
  }
  if (socket.data.deviceId) {
    socket.join(`device:${userId}:${String(socket.data.deviceId)}`);
  }

  if (socket.data.deviceVerified) {
    socket.join(userId);
    socket.join(settingsRoom(userId));
    console.log(`[socket] socket ${socket.id} joined user room ${userId}`);
  } else {
    console.log(`[socket] socket ${socket.id} isolated in pending verification state`);
  }

  if (socket.data.deviceVerified) {
    registerCallHandlers(io, socket, {
      isUserOnline,
      isBusy: isUserInGroupCall,
    });
    registerGroupCallHandlers(io, socket);
    registerLocationHandlers(io, socket, { isBlockedEitherWay });
  }

  socket.data.typingTo = new Set();
  socket.data.typingTimeouts = new Map();
  socket.data.typingGroups = new Set();

  const lastEmit = { groupTyping: 0 };
  const THROTTLE_MS = SOCKET_THROTTLE_MS;

  socket.on(
    "device:identify",
    safeHandler("device:identify", async (payload) => {
      const devId =
        typeof payload === "string" ? payload : payload?.deviceId;
      if (typeof devId !== "string" || !devId.trim() || devId.trim() === "device-session-fallback") {
        return;
      }
      const cleanId = devId.trim().slice(0, 128);
      // Never allow spoofing or reassigning a socket already bound to a different deviceId
      if (socket.data.deviceId && socket.data.deviceId !== cleanId) {
        return;
      }
      socket.data.deviceId = cleanId;
      socket.join(`device:${userId}:${cleanId}`);

      const dev = await DeviceKey.findOne({ userId, deviceId: cleanId })
        .select("isRevoked trusted trustStatus")
        .lean()
        .catch(() => null);
      if (dev?.isRevoked || dev?.trustStatus === "revoked") {
        if (socket.data.deviceTrustStatus !== "pending_verification") {
          socket.emit("device:revoked", { deviceId: cleanId });
          socket.disconnect(true);
        }
        return;
      }
      // Never escalate deviceVerified if session is pending_verification or unverified device
      if (
        dev &&
        (dev.trustStatus !== "verified" || dev.trusted === false) &&
        socket.data.deviceVerified
      ) {
        socket.data.deviceVerified = false;
        socket.leave(userId);
        socket.leave(settingsRoom(userId));
      }
    }),
  );

  socket.on(
    "chat:open",
    safeHandler("chat:open", async (otherUserId) => {
      if (!isObjectId(otherUserId)) {
        socket.data.activeChatId = null;
        return;
      }
      const isMutual = await Contact.isMutualContact(userId, otherUserId);
      if (!isMutual) {
        socket.data.activeChatId = null;
        return;
      }
      socket.data.activeChatId = otherUserId;
      console.log(`[socket] user ${userId} opened chat with ${otherUserId}`);
    }),
  );

  socket.on(
    "chat:close",
    safeHandler("chat:close", () => {
      console.log(`[socket] user ${userId} closed active chat`);
      if (socket.data.activeChatId) {
        clearDirectTyping(socket, socket.data.activeChatId);
      }
      socket.data.activeChatId = null;
    }),
  );

  socket.on(
    "group:open",
    safeHandler("group:open", async (groupId) => {
      if (!isObjectId(groupId)) {
        socket.data.activeGroupId = null;
        return;
      }
      const isMember = await Group.exists({
        _id: groupId,
        "members.userId": userId,
      });
      socket.data.activeGroupId = isMember ? String(groupId) : null;
    }),
  );

  socket.on(
    "group:close",
    safeHandler("group:close", () => {
      socket.data.activeGroupId = null;
    }),
  );

  socket.on(
    "settings:subscribe",
    safeHandler("settings:subscribe", async (_payload, ack) => {
      const reply = typeof ack === "function" ? ack : () => {};
      if (socket.data?.deviceVerified !== true) {
        return reply({ ok: false, code: "DEVICE_VERIFICATION_REQUIRED" });
      }
      socket.join(settingsRoom(userId));
      const priv = await getOrFetchPrivacy(userId);
      const syncPayload = {
        type: "privacy",
        version: Number(priv.version || 1),
        updatedAt: priv.updatedAt || new Date().toISOString(),
        settings: priv,
      };
      socket.emit("settings:sync", syncPayload);
      return reply({ ok: true, ...syncPayload });
    }),
  );

  socket.on(
    "settings:unsubscribe",
    safeHandler("settings:unsubscribe", () => {
      socket.leave(settingsRoom(userId));
    }),
  );

  socket.on(
    "privacy:update",
    safeHandler("privacy:update", async () => {
      if (
        !socketLimiter.consume(
          userId,
          "privacy:update",
          SOCKET_RATE_LIMITS.PRIVACY_UPDATE,
        )
      ) {
        return;
      }
      await refreshPrivacy(userId);
    }),
  );

  socket.on(
    "ai:call:caption",
    safeHandler("ai:call:caption", async (payload, ack) => {
      const reply = typeof ack === "function" ? ack : () => {};
      const platformSettings = await getPlatformSettings();
      if (platformSettings?.aiAssistantEnabled === false) {
        const errPayload = {
          code: "FEATURE_DISABLED",
          feature: "aiAssistantEnabled",
          message: "AI Assistant features are currently disabled by platform administrators.",
        };
        socket.emit("ai:error", errPayload);
        return reply({ ok: false, ...errPayload });
      }
      const { callId, text, isFinal } = payload || {};
      if (!callId || !text) return;
      io.to(`call:${callId}`).emit("ai:call:caption", {
        callId,
        speakerId: userId,
        speakerName: socket.data.fullName,
        text,
        isFinal: Boolean(isFinal),
        timestamp: new Date().toISOString(),
      });
      reply({ ok: true });
    }),
  );

  socket.on(
    "typing",
    safeHandler("typing", async (payload) => {
      const to = payload?.to;

      if (!isObjectId(to) || to === userId) return;

      if (!socketLimiter.consume(userId, "typing", SOCKET_RATE_LIMITS.TYPING)) {
        return;
      }

      // If sender or recipient has disabled typing indicator, DROP event completely
      const senderPrivacy = await getOrFetchPrivacy(userId);
      if (senderPrivacy?.typingIndicator === false) return;
      const targetPrivacy = await getOrFetchPrivacy(to);
      if (targetPrivacy?.typingIndicator === false) return;

      if (await isBlockedEitherWay(userId, to)) return;

      if (!(await Contact.isMutualContact(userId, to))) return;

      const isTyping = Boolean(payload.isTyping);

      if (isTyping) {
        startDirectTyping(socket, to);
      } else {
        clearDirectTyping(socket, to);
      }
    }),
  );

  socket.on(
    "group:typing",
    safeHandler("group:typing", async (payload) => {
      const groupId = payload?.groupId;

      if (!isObjectId(groupId)) return;

      const room = groupRoom(groupId);

      if (!socket.rooms.has(room)) return;

      // If user has disabled typing indicator, DROP event completely
      const senderPrivacy = await getOrFetchPrivacy(userId);
      if (senderPrivacy?.typingIndicator === false) return;

      if (
        !socketLimiter.consume(
          userId,
          "group:typing",
          SOCKET_RATE_LIMITS.TYPING,
        )
      ) {
        return;
      }

      const isTyping = Boolean(payload.isTyping);

      if (isTyping) {
        const now = Date.now();

        if (now - lastEmit.groupTyping < THROTTLE_MS) return;
        lastEmit.groupTyping = now;

        socket.data.typingGroups.add(groupId);
      } else {
        socket.data.typingGroups.delete(groupId);
      }

      try {
        const group = await Group.findById(groupId)
          .select("members.userId")
          .lean();
        if (!group) return;

        const memberIds = group.members
          .map((m) => String(m.userId))
          .filter((id) => id !== userId);

        if (!memberIds.length) return;

        const [blockers, meDoc] = await Promise.all([
          User.find({ _id: { $in: memberIds }, blockedUsers: userId })
            .select("_id")
            .lean(),
          User.findById(userId).select("blockedUsers").lean(),
        ]);

        const blockerSet = new Set(blockers.map((b) => String(b._id)));
        const myBlockedSet = new Set((meDoc?.blockedUsers || []).map(String));

        const typingPayload = {
          groupId,
          userId,
          fullName: socket.data.fullName,
          isTyping,
        };

        for (const mId of memberIds) {
          if (!blockerSet.has(mId) && !myBlockedSet.has(mId)) {
            io.to(mId).emit("group:typing", typingPayload);
          }
        }
      } catch (e) {
        console.error("[socket] group:typing failed:", e?.message || e);
      }
    }),
  );

  socket.on(
    "disconnect",
    safeHandler("disconnect", async () => {
      console.log(`[socket] disconnected: user ${userId}, socket ${socket.id}`);
      for (const to of [...(socket.data.typingTo || [])]) {
        clearDirectTyping(socket, to);
      }

      if (socket.data.typingGroups?.size) {
        const groupIds = Array.from(socket.data.typingGroups);
        for (const groupId of groupIds) {
          try {
            const group = await Group.findById(groupId)
              .select("members.userId")
              .lean();
            if (!group) continue;

            const memberIds = group.members
              .map((m) => String(m.userId))
              .filter((id) => id !== userId);

            if (!memberIds.length) continue;

            const [blockers, meDoc] = await Promise.all([
              User.find({ _id: { $in: memberIds }, blockedUsers: userId })
                .select("_id")
                .lean(),
              User.findById(userId).select("blockedUsers").lean(),
            ]);

            const blockerSet = new Set(blockers.map((b) => String(b._id)));
            const myBlockedSet = new Set(
              (meDoc?.blockedUsers || []).map(String),
            );

            const typingPayload = {
              groupId,
              userId,
              fullName: socket.data.fullName,
              isTyping: false,
            };

            for (const mId of memberIds) {
              if (!blockerSet.has(mId) && !myBlockedSet.has(mId)) {
                io.to(mId).emit("group:typing", typingPayload);
              }
            }
          } catch {}
        }
      }

      const set = onlineUsers.get(userId);

      if (set) {
        set.delete(socket.id);

        if (set.size === 0) {
          onlineUsers.delete(userId);

          const lastSeen = new Date();
          User.findByIdAndUpdate(userId, {
            lastSeen,
          }).catch(() => {});
          await notifyUserPresenceChange(userId, false, lastSeen);
        }
      }
    }),
  );

  (async () => {
    try {
      if (!socket.data.deviceVerified) {
        return;
      }
      await loadPrivacy(userId);
      if (!socket.connected) return;

      const isFirstConnection =
        !onlineUsers.has(userId) || onlineUsers.get(userId).size === 0;
      if (!onlineUsers.has(userId)) {
        onlineUsers.set(userId, new Set());
      }
      onlineUsers.get(userId).add(socket.id);

      try {
        const groups = await Group.find({
          "members.userId": userId,
        })
          .select("_id")
          .lean();

        groups.forEach((g) => {
          socket.join(groupRoom(g._id));
          console.log(
            `[socket] socket ${socket.id} joined group room ${groupRoom(g._id)}`,
          );
        });
      } catch (e) {
        console.error("join group rooms failed:", e?.message || e);
      }

      if (!socket.connected) return;

      if (isFirstConnection) {
        await notifyUserPresenceChange(userId, true);
      }
      await sendAuthorizedOnlineList(userId);
      markPendingAsDelivered(userId);
    } catch (err) {
      console.error("[socket] Connection setup error:", err?.message || err);
    }
  })();
});

registerAdminSocketNamespace(io, onlineUsers);

export { app, server, io };
