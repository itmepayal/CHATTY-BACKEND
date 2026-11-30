import jwt from "jsonwebtoken";
import { accessToken as accessTokenSecret } from "../../auth/constants/auth.constants.js";
import { PERMISSIONS } from "../rbac/permissions.registry.js";
import { userHasAnyPermission } from "../rbac/permission.service.js";
import { authorizeAdminRequest } from "../rbac/authorization.service.js";

let adminNamespaceRef = null;
let healthTimer = null;

const CHANNEL_PERMISSIONS = Object.freeze({
  "admin:global": PERMISSIONS.DASHBOARD_READ,
  "admin:users": PERMISSIONS.USERS_READ,
  "admin:moderation": PERMISSIONS.REPORTS_READ,
  "admin:calls": PERMISSIONS.CALLS_READ,
  "admin:security": [PERMISSIONS.SECURITY_READ, PERMISSIONS.SECURITY_MANAGE],
  "admin:audit": PERMISSIONS.AUDIT_READ,
  "admin:health": PERMISSIONS.SYSTEM_HEALTH_READ,
  "admin:badges": PERMISSIONS.BADGES_MANAGE,
  "admin:ai": [PERMISSIONS.AI_ANALYTICS_READ, PERMISSIONS.AI_QUOTAS_READ],
  "admin:notifications": [PERMISSIONS.NOTIFICATIONS_READ, PERMISSIONS.NOTIFICATIONS_BROADCAST],
  "admin:stories": PERMISSIONS.STORIES_READ,
});

const parseCookies = (cookieHeader) => {
  if (!cookieHeader || typeof cookieHeader !== "string") return {};
  return Object.fromEntries(
    cookieHeader
      .split(";")
      .map((chunk) => {
        const idx = chunk.indexOf("=");
        if (idx === -1) return null;
        const k = chunk.slice(0, idx).trim();
        const v = chunk.slice(idx + 1).trim();
        try {
          return [k, decodeURIComponent(v)];
        } catch {
          return [k, v];
        }
      })
      .filter(Boolean),
  );
};

/**
 * Registers the isolated /admin Socket.IO namespace with strict Zero-Trust RBAC auth.
 */
export const registerAdminSocketNamespace = (io, onlineUsersMap) => {
  if (!io) return null;

  const adminNsp = io.of("/admin");
  adminNamespaceRef = adminNsp;

  adminNsp.use(async (socket, next) => {
    try {
      const cookies = parseCookies(socket.handshake.headers?.cookie);
      const authHeader = socket.handshake.headers?.authorization;
      const token =
        socket.handshake.auth?.token ||
        (authHeader?.startsWith("Bearer ") ? authHeader.slice(7) : authHeader) ||
        cookies.accessToken;

      if (!token) {
        return next(new Error("Unauthorized: Admin token required"));
      }

      let decoded;
      try {
        decoded = jwt.verify(token, accessTokenSecret);
      } catch (err) {
        return next(new Error(`Unauthorized: Invalid token (${err.message})`));
      }

      if (decoded.tokenVersion === undefined) {
        return next(new Error("Unauthorized: Invalid token format"));
      }

      const authCtx = await authorizeAdminRequest({
        userId: decoded.id,
        sessionId: decoded.sessionId || null,
      });

      socket.data.userId = String(authCtx.user._id);
      socket.data.email = authCtx.user.email;
      socket.data.adminRole = authCtx.primaryRole;
      socket.data.adminRoles = authCtx.adminRoles;
      socket.data.adminUser = authCtx.user;
      socket.data.adminPermissions = authCtx.permissions;
      socket.data.sessionId = decoded.sessionId || null;
      return next();
    } catch (err) {
      return next(new Error(err?.message || "Unauthorized"));
    }
  });

  adminNsp.on("connection", (socket) => {
    const user = socket.data.adminUser;
    socket.join("admin:global");

    for (const [channel, requiredPerm] of Object.entries(CHANNEL_PERMISSIONS)) {
      if (channel === "admin:global") continue;
      if (userHasAnyPermission(user, requiredPerm)) {
        socket.join(channel);
      }
    }

    socket.emit("admin:connected", {
      userId: socket.data.userId,
      adminRole: socket.data.adminRole,
      adminRoles: socket.data.adminRoles,
      permissions: socket.data.adminPermissions,
      onlineUsersCount: onlineUsersMap?.size ?? 0,
      timestamp: new Date().toISOString(),
    });

    socket.on("admin:subscribe", (payload = {}, ack) => {
      const channel = typeof payload === "string" ? payload : payload?.channel;
      const requiredPerm = CHANNEL_PERMISSIONS[channel];
      if (!requiredPerm) {
        const errPayload = {
          code: "INVALID_CHANNEL",
          message: "Unknown admin channel requested.",
          channel,
        };
        socket.emit("admin:error", errPayload);
        if (typeof ack === "function") ack({ ok: false, ...errPayload });
        return;
      }

      if (!userHasAnyPermission(user, requiredPerm)) {
        const errPayload = {
          code: "FORBIDDEN_CHANNEL",
          message: `Missing permission (${[].concat(requiredPerm).join(" / ")}) for channel ${channel}.`,
          channel,
        };
        socket.emit("admin:error", errPayload);
        if (typeof ack === "function") ack({ ok: false, ...errPayload });
        return;
      }

      socket.join(channel);
      if (typeof ack === "function") ack({ ok: true, channel });
    });

    socket.on("admin:unsubscribe", (payload = {}, ack) => {
      const channel = typeof payload === "string" ? payload : payload?.channel;
      if (channel && channel !== "admin:global") {
        socket.leave(channel);
      }
      if (typeof ack === "function") ack({ ok: true, channel });
    });
  });

  if (!healthTimer) {
    healthTimer = setInterval(async () => {
      if (!adminNamespaceRef || adminNamespaceRef.sockets.size === 0) return;
      try {
        const { collectSystemMetrics } = await import(
          "../system/system-health.service.js"
        );
        const metrics = collectSystemMetrics();
        adminNamespaceRef.to("admin:health").emit("system:health:heartbeat", {
          timestamp: new Date().toISOString(),
          uptimeSec: metrics.uptimeSec,
          onlineUsersCount: onlineUsersMap?.size ?? 0,
          heapUsedMb: metrics.memory.heapUsedMb,
          heapLimitMb: metrics.memory.heapLimitMb,
          heapUsagePct: metrics.memory.heapUsagePct,
          rssMb: metrics.memory.rssMb,
          cpuPercent: metrics.cpu.utilizationPct,
          loadAvg1m: metrics.cpu.loadAvg1m,
          eventLoopMeanMs: metrics.eventLoop.meanMs,
        });
      } catch {}
    }, 15000);
    if (typeof healthTimer.unref === "function") {
      healthTimer.unref();
    }
  }

  return adminNsp;
};

export const emitAdminEvent = (channel, eventName, payload = {}) => {
  try {
    if (!adminNamespaceRef) return;
    adminNamespaceRef.to(channel).emit(eventName, {
      ...payload,
      timestamp: payload?.timestamp || new Date().toISOString(),
    });
  } catch (err) {
    console.error(`[admin:socket] emit ${eventName} failed:`, err?.message || err);
  }
};

export const disconnectAdminSockets = async (userId, sessionId = null) => {
  try {
    if (!adminNamespaceRef) return;
    const sockets = await adminNamespaceRef.fetchSockets();
    for (const sock of sockets) {
      if (String(sock.data?.userId) !== String(userId)) continue;
      if (sessionId && String(sock.data?.sessionId) !== String(sessionId)) continue;
      sock.disconnect(true);
    }
  } catch (err) {
    console.error("[admin:socket] disconnectAdminSockets error:", err?.message || err);
  }
};
