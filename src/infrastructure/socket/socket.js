import express from "express";
import { Server } from "socket.io";
import http from "http";
import jwt from "jsonwebtoken";
import Message from "../../modules/messaging/models/message.model.js";
import Group from "../../modules/groups/models/group.model.js";
import User from "../../modules/users/models/users.model.js";
import Contact from "../../modules/contacts/models/contact.model.js";
import Session from "../../modules/auth/models/session.model.js";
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
      // If the socket declared a deviceId, enforce trusted membership strictly.
      if (sock.data?.deviceId && !trustedSet.has(String(sock.data.deviceId))) {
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
    const sockets = await io.in(String(userId)).fetchSockets();
    let delivered = 0;
    for (const sock of sockets) {
      const matchesSession =
        sessionId &&
        sock.data?.sessionId &&
        String(sock.data.sessionId) === String(sessionId);
      const matchesDevice =
        deviceId &&
        sock.data?.deviceId &&
        String(sock.data.deviceId) === String(deviceId);
      if (matchesSession || matchesDevice) {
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

    if (decoded.sessionId) {
      const session = await Session.findById(decoded.sessionId)
        .select("revoked expiresAt userId")
        .lean();

      if (!session || session.revoked || session.expiresAt < new Date()) {
        if (platformSettings?.maintenanceMode) {
          return next(new Error("MAINTENANCE_MODE"));
        }
        console.error(
          `[socket] Connection rejected: Session ${decoded.sessionId} revoked or expired`,
        );
        return next(new Error("Unauthorized: Session revoked or expired"));
      }

      if (String(session.userId) !== String(decoded.id)) {
        console.error(
          `[socket] Connection rejected: Session user mismatch (${session.userId} !== ${decoded.id})`,
        );
        return next(new Error("Unauthorized: Invalid session owner"));
      }
    }

    const user = await User.findById(decoded.id)
      .select("fullName tokenVersion status role adminRole adminRoles")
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

    socket.data.userId = String(decoded.id);
    socket.data.fullName = user.fullName || decoded.fullName;
    socket.data.sessionId = decoded.sessionId || null;
    socket.data.deviceId =
      typeof rawDeviceId === "string" && rawDeviceId.trim()
        ? rawDeviceId.trim().slice(0, 128)
        : null;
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
      if (canSeeOnline) {
        io.to(viewerId).emit("presence:updated", {
          userId: uId,
          isOnline: true,
          lastSeen: null,
        });
      }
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

export const broadcastOnline = async () => {
  for (const id of onlineUsers.keys()) {
    sendAuthorizedOnlineList(id);
  }
};

export const refreshPrivacy = async (userId) => {
  const uId = String(userId);
  await loadPrivacy(uId);
  const priv = getPrivacy(uId);

  io.to(uId).emit("privacy:settings-updated", priv);
  io.to(uId).emit("privacy:update", priv);
  io.emit("user:profile-updated", { userId: uId });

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
              io.to(to).emit("typing", { from: uId, isTyping: false });
            }
            sock.data.typingTo.clear();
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

  const isOnline = (onlineUsers.get(uId)?.size || 0) > 0;
  const onlineVis =
    priv.showOnlineStatus === false
      ? "nobody"
      : (priv.onlineStatusVisibility ?? "everyone");

  const otherActiveViewers = Array.from(onlineUsers.keys()).filter(
    (id) => id !== uId,
  );

  if (isOnline && otherActiveViewers.length) {
    if (onlineVis === "nobody") {
      for (const vId of otherActiveViewers) {
        io.to(vId).emit("presence:updated", {
          userId: uId,
          isOnline: false,
          lastSeen: null,
        });
      }
    } else {
      let allowedViewerIds = otherActiveViewers;
      if (onlineVis === "contacts") {
        const contactsOfU = await Contact.find({
          ownerId: uId,
          contactId: { $in: otherActiveViewers },
        })
          .select("contactId")
          .lean();
        allowedViewerIds = contactsOfU.map((c) => String(c.contactId));
      }

      const [blockers, uDoc] = await Promise.all([
        User.find({ _id: { $in: otherActiveViewers }, blockedUsers: uId })
          .select("_id")
          .lean(),
        User.findById(uId).select("blockedUsers").lean(),
      ]);

      const blockerSet = new Set(blockers.map((b) => String(b._id)));
      const myBlockedSet = new Set((uDoc?.blockedUsers || []).map(String));
      const allowedSet = new Set(allowedViewerIds);

      for (const vId of otherActiveViewers) {
        const canSee =
          allowedSet.has(vId) && !blockerSet.has(vId) && !myBlockedSet.has(vId);

        io.to(vId).emit("presence:updated", {
          userId: uId,
          isOnline: canSee,
          lastSeen: null,
        });
      }
    }
  }

  for (const activeId of onlineUsers.keys()) {
    await sendAuthorizedOnlineList(activeId);
  }
};

io.on("connection", (socket) => {
  const userId = socket.data.userId;

  socket.use(async (_packet, next) => {
    try {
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

  console.log("[socket] connected:", userId, socket.id);

  socket.join(userId);
  console.log(`[socket] socket ${socket.id} joined user room ${userId}`);

  const isFirstConnection =
    !onlineUsers.has(userId) || onlineUsers.get(userId).size === 0;

  if (!onlineUsers.has(userId)) {
    onlineUsers.set(userId, new Set());
  }

  onlineUsers.get(userId).add(socket.id);

  registerCallHandlers(io, socket, {
    isUserOnline,
    isBusy: isUserInGroupCall,
  });
  registerGroupCallHandlers(io, socket);
  registerLocationHandlers(io, socket, { isBlockedEitherWay });

  socket.data.typingTo = new Set();
  socket.data.typingGroups = new Set();

  const lastEmit = { typing: 0, groupTyping: 0 };
  const THROTTLE_MS = SOCKET_THROTTLE_MS;

  socket.on(
    "device:identify",
    safeHandler("device:identify", (payload) => {
      const devId =
        typeof payload === "string" ? payload : payload?.deviceId;
      if (typeof devId === "string" && devId.trim()) {
        socket.data.deviceId = devId.trim().slice(0, 128);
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
      if (getPrivacy(userId).typingIndicator === false) return;
      const targetPrivacy = await getOrFetchPrivacy(to);
      if (targetPrivacy?.typingIndicator === false) return;

      if (await isBlockedEitherWay(userId, to)) return;

      if (!(await Contact.isMutualContact(userId, to))) return;

      const isTyping = Boolean(payload.isTyping);

      if (isTyping) {
        const now = Date.now();

        if (now - lastEmit.typing < THROTTLE_MS) return;
        lastEmit.typing = now;

        socket.data.typingTo.add(to);
      } else {
        socket.data.typingTo.delete(to);
      }

      io.to(to).emit("typing", { from: userId, isTyping });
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
      if (!getPrivacy(userId).typingIndicator) return;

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
      socket.data.typingTo?.forEach((to) =>
        io.to(to).emit("typing", {
          from: userId,
          isTyping: false,
        }),
      );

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
      await loadPrivacy(userId);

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
