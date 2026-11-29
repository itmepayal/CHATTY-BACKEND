import crypto from "crypto";
import SecurityEvent from "../models/security-event.model.js";
import {
  getIp,
  normalizeIp,
  summarizeUserAgent,
} from "../../../../shared/utils/device-info.js";
import {
  getNormalizedUserAdminRoles,
  isAdminAccount,
  resolveEffectivePermissions,
} from "../../rbac/permission.service.js";
import {
  getSecurityEventDefinition,
  SAFE_METADATA_ALLOWLIST,
  SECURITY_SEVERITIES,
} from "../security-event.registry.js";

const DEDUPE_WINDOW_MS = Number(process.env.SECURITY_EVENT_DEDUPE_WINDOW_MS || 60_000);
const ESCALATION_WINDOW_MS = Number(
  process.env.SECURITY_EVENT_ESCALATION_WINDOW_MS || 10 * 60_000,
);
const ESCALATION_THRESHOLD = Number(
  process.env.SECURITY_EVENT_ESCALATION_THRESHOLD || 5,
);

const SECRET_KEY_PATTERN =
  /password|token|jwt|secret|cookie|authorization|totp|recovery|apikey|api_key|connectionstring|mongouri|mongo_uri|privatekey|wrappedkey|encrypted|pinhash|credential/i;
const JWT_VALUE_PATTERN = /^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const MONGO_URI_PATTERN = /mongodb(\+srv)?:\/\/\S+/i;

export function redactSensitiveValue(key, value, depth = 0) {
  if (depth > 4) return "[truncated]";
  if (key && SECRET_KEY_PATTERN.test(String(key))) {
    return "[REDACTED]";
  }
  if (value === null || value === undefined) return value;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string") {
    if (JWT_VALUE_PATTERN.test(value.trim()) || MONGO_URI_PATTERN.test(value)) {
      return "[REDACTED]";
    }
    return value.length > 500 ? `${value.slice(0, 500)}…` : value;
  }
  if (typeof value !== "object") return value;
  if (Array.isArray(value)) {
    return value
      .slice(0, 30)
      .map((item) => redactSensitiveValue(key, item, depth + 1));
  }

  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (SECRET_KEY_PATTERN.test(k)) {
      out[k] = "[REDACTED]";
    } else {
      out[k] = redactSensitiveValue(k, v, depth + 1);
    }
  }
  return out;
}

export function sanitizeSecurityMetadata(details = {}) {
  if (!details || typeof details !== "object" || Array.isArray(details)) {
    return {};
  }
  const clean = {};
  for (const [key, val] of Object.entries(details)) {
    if (SECRET_KEY_PATTERN.test(key)) continue;
    if (!SAFE_METADATA_ALLOWLIST.has(key)) continue;
    if (val === undefined) continue;
    clean[key] = redactSensitiveValue(key, val, 0);
  }
  return clean;
}

const SEVERITY_RANK = Object.freeze({
  info: 0,
  low: 1,
  medium: 2,
  high: 3,
  critical: 4,
});

export function maxSeverity(a, b) {
  const rankA = SEVERITY_RANK[a] ?? 1;
  const rankB = SEVERITY_RANK[b] ?? 1;
  return rankA >= rankB ? a : b;
}

export function buildDedupeKey({ type, actorKey, ip, endpoint, targetId }) {
  const raw = [
    type || "unknown",
    actorKey || "anon",
    ip || "no-ip",
    endpoint || "no-path",
    targetId || "no-target",
  ].join("|");
  return crypto.createHash("sha256").update(raw).digest("hex");
}

async function computeEscalatedSeverity({
  type,
  baseSeverity,
  dedupeKey,
  userId,
  ip,
}) {
  if (
    type !== "unauthorized_admin_attempt" &&
    type !== "admin_login_failed" &&
    type !== "admin_2fa_failed"
  ) {
    return baseSeverity;
  }

  const since = new Date(Date.now() - ESCALATION_WINDOW_MS);
  const match = { type, lastSeen: { $gte: since } };
  if (dedupeKey) {
    match.dedupeKey = dedupeKey;
  } else if (userId) {
    match.userId = userId;
  } else if (ip) {
    match.ip = ip;
  }

  const agg = await SecurityEvent.aggregate([
    { $match: match },
    { $group: { _id: null, total: { $sum: "$count" } } },
  ]).catch(() => []);

  const recentTotal = Number(agg?.[0]?.total || 0) + 1;
  if (recentTotal >= ESCALATION_THRESHOLD) {
    return maxSeverity(baseSeverity, "high");
  }
  return baseSeverity;
}

/**
 * Centralized Security Event Engine.
 * Normalizes actor roles, IP/UA, redacts secrets, deduplicates atomically,
 * escalates repeated attempts, and notifies authorized /admin socket clients.
 */
export const recordSecurityEvent = async ({
  req = null,
  actor = null,
  type,
  severity = null,
  userId = null,
  email = null,
  ip = null,
  userAgent = null,
  path = null,
  method = null,
  targetId = null,
  targetType = null,
  details = {},
  deduplicate = undefined,
}) => {
  try {
    const def = getSecurityEventDefinition(type);
    const resolvedActor = actor || req?.user || null;
    const resolvedUserId = userId || resolvedActor?._id || resolvedActor?.id || null;
    const resolvedEmail = email || resolvedActor?.email || null;

    let actorType = "anonymous";
    if (resolvedActor) {
      actorType = isAdminAccount(resolvedActor) ? "admin" : "user";
    } else if (resolvedUserId) {
      actorType = "user";
    }

    const adminRoles = resolvedActor
      ? getNormalizedUserAdminRoles(resolvedActor)
      : Array.isArray(details?.adminRoles)
        ? details.adminRoles
        : [];
    const permissionCount = resolvedActor
      ? resolveEffectivePermissions(resolvedActor).length
      : details?.permissionCount;

    const resolvedIp = normalizeIp(ip || (req ? getIp(req) : null));
    const rawUa = userAgent || req?.headers?.["user-agent"] || null;
    const uaSummary = rawUa ? summarizeUserAgent(rawUa) : null;
    const resolvedPath = path || req?.originalUrl?.split("?")[0] || null;
    const resolvedMethod = method || req?.method || null;

    const enrichedDetails = sanitizeSecurityMetadata({
      ...details,
      ...(resolvedUserId ? { actorId: String(resolvedUserId) } : {}),
      actorType,
      ...(adminRoles.length > 0 ? { adminRoles } : {}),
      ...(typeof permissionCount === "number" ? { permissionCount } : {}),
      ...(uaSummary ? { userAgentSummary: uaSummary } : {}),
      ...(resolvedPath ? { endpoint: resolvedPath } : {}),
      ...(resolvedMethod ? { method: resolvedMethod } : {}),
      ...(targetId ? { targetId: String(targetId) } : {}),
      ...(targetType ? { targetType } : {}),
    });

    const baseSeverity = SECURITY_SEVERITIES.includes(severity)
      ? severity
      : def.defaultSeverity;

    const shouldDedupe =
      typeof deduplicate === "boolean" ? deduplicate : Boolean(def.deduplicate);
    const actorKey = resolvedUserId
      ? String(resolvedUserId)
      : resolvedEmail
        ? String(resolvedEmail).toLowerCase()
        : "anon";
    const dedupeKey = buildDedupeKey({
      type: def.key,
      actorKey,
      ip: resolvedIp,
      endpoint: resolvedPath,
      targetId: targetId ? String(targetId) : null,
    });

    const finalSeverity = await computeEscalatedSeverity({
      type: def.key,
      baseSeverity,
      dedupeKey: shouldDedupe ? dedupeKey : null,
      userId: resolvedUserId,
      ip: resolvedIp,
    });

    const now = new Date();
    let savedEvent;

    if (shouldDedupe) {
      const windowStart = new Date(now.getTime() - DEDUPE_WINDOW_MS);
      savedEvent = await SecurityEvent.findOneAndUpdate(
        {
          dedupeKey,
          lastSeen: { $gte: windowStart },
        },
        {
          $inc: { count: 1 },
          $set: {
            lastSeen: now,
            severity: finalSeverity,
            label: def.label,
            category: def.category,
            userAgentSummary: uaSummary,
            details: enrichedDetails,
          },
          $setOnInsert: {
            type: def.key,
            actorType,
            userId: resolvedUserId,
            email: resolvedEmail,
            ip: resolvedIp,
            userAgent: rawUa ? String(rawUa).slice(0, 256) : null,
            path: resolvedPath,
            method: resolvedMethod,
            targetId: targetId ? String(targetId) : null,
            targetType: targetType || null,
            dedupeKey,
            firstSeen: now,
            createdAt: now,
          },
        },
        {
          upsert: true,
          new: true,
          setDefaultsOnInsert: true,
        },
      );
    } else {
      savedEvent = await SecurityEvent.create({
        type: def.key,
        label: def.label,
        category: def.category,
        severity: finalSeverity,
        actorType,
        userId: resolvedUserId,
        email: resolvedEmail,
        ip: resolvedIp,
        userAgent: rawUa ? String(rawUa).slice(0, 256) : null,
        userAgentSummary: uaSummary,
        path: resolvedPath,
        method: resolvedMethod,
        targetId: targetId ? String(targetId) : null,
        targetType: targetType || null,
        dedupeKey,
        count: 1,
        firstSeen: now,
        lastSeen: now,
        details: enrichedDetails,
      });
    }

    const shouldNotify =
      def.notifyRealtime ||
      finalSeverity === "high" ||
      finalSeverity === "critical";

    if (shouldNotify && savedEvent) {
      try {
        const { emitAdminEvent } = await import("../../socket/admin.socket.js");
        emitAdminEvent("admin:security", "security:event:new", {
          id: String(savedEvent._id),
          type: savedEvent.type,
          label: savedEvent.label || def.label,
          category: savedEvent.category,
          severity: savedEvent.severity,
          actorType: savedEvent.actorType,
          email: savedEvent.email,
          ip: savedEvent.ip,
          path: savedEvent.path,
          count: savedEvent.count,
          firstSeen: savedEvent.firstSeen,
          lastSeen: savedEvent.lastSeen,
          createdAt: savedEvent.createdAt,
        });
      } catch {
        // Never block security telemetry if socket emit fails
      }
    }

    return savedEvent;
  } catch (err) {
    console.error("[admin:security] Failed to persist security event:", err?.message || err);
    return null;
  }
};
