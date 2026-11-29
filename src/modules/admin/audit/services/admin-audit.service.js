import AdminAuditLog from "../models/admin-audit-log.model.js";
import {
  getIp,
  normalizeIp,
  summarizeUserAgent,
} from "../../../../shared/utils/device-info.js";
import { getNormalizedUserAdminRoles } from "../../rbac/permission.service.js";

const SECRET_KEY_PATTERN =
  /password|token|jwt|secret|cookie|authorization|totp|recovery|apikey|api_key|connectionstring|mongouri|mongo_uri|privatekey|wrappedkey|encrypted|pinhash|credential/i;
const JWT_VALUE_PATTERN = /^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const MONGO_URI_PATTERN = /mongodb(\+srv)?:\/\/\S+/i;

/**
 * Recursively strips sensitive credentials, tokens, URIs, and E2EE secrets from audit metadata.
 */
export const sanitizeAuditMetadata = (value, depth = 0, currentKey = "") => {
  if (depth > 4) return "[truncated]";
  if (currentKey && SECRET_KEY_PATTERN.test(String(currentKey))) {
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
      .slice(0, 50)
      .map((item) => sanitizeAuditMetadata(item, depth + 1, currentKey));
  }

  const clean = {};
  for (const [key, val] of Object.entries(value)) {
    if (SECRET_KEY_PATTERN.test(key)) {
      clean[key] = "[REDACTED]";
    } else {
      clean[key] = sanitizeAuditMetadata(val, depth + 1, key);
    }
  }
  return clean;
};

/**
 * Appends an immutable admin audit log entry with optional idempotencyKey and realtime broadcast.
 */
export const recordAuditLog = async ({
  req = null,
  actor = null,
  actorLabel = null,
  action,
  targetType,
  targetId = null,
  reason = null,
  description = null,
  metadata = {},
  previousState = null,
  newState = null,
  failureCode = null,
  status = "success",
  idempotencyKey = null,
  ip = null,
  userAgent = null,
}) => {
  const actorUser = actor || req?.user || null;
  const actorId = actorUser?._id || actorUser?.id || null;
  const actorEmail =
    actorUser?.email || (actorLabel ? String(actorLabel) : "system@chatty");

  let actorRole = "system";
  if (actorLabel) {
    actorRole = String(actorLabel);
  } else if (actorUser) {
    const roles = getNormalizedUserAdminRoles(actorUser);
    actorRole = roles[0] || actorUser.role || "admin";
  }

  const resolvedIp = normalizeIp(ip || (req ? getIp(req) : null));
  const rawUa = userAgent || req?.headers?.["user-agent"] || null;
  const uaSummary = rawUa ? summarizeUserAgent(rawUa) : null;

  const normalizedStatus = ["success", "failure", "denied"].includes(status)
    ? status
    : "success";

  const payload = {
    actorId,
    actorEmail,
    actorRole,
    requestId: req?.headers?.["x-request-id"] || null,
    ...(idempotencyKey ? { idempotencyKey: String(idempotencyKey).slice(0, 128) } : {}),
    action,
    targetType,
    targetId: targetId !== null && targetId !== undefined ? String(targetId) : null,
    reason: reason ? String(reason).slice(0, 500) : null,
    description: description ? String(description).slice(0, 500) : null,
    previousState: previousState ? sanitizeAuditMetadata(previousState) : null,
    newState: newState ? sanitizeAuditMetadata(newState) : null,
    failureCode: failureCode ? String(failureCode).slice(0, 100) : null,
    metadata: sanitizeAuditMetadata(metadata),
    ip: resolvedIp,
    userAgent: rawUa ? String(rawUa).slice(0, 256) : null,
    userAgentSummary: uaSummary,
    status: normalizedStatus,
  };

  let created;
  try {
    created = await AdminAuditLog.create(payload);
  } catch (err) {
    if (err?.code === 11000 && idempotencyKey) {
      return AdminAuditLog.findOne({ idempotencyKey }).lean();
    }
    throw err;
  }

  try {
    const { emitAdminEvent } = await import("../../socket/admin.socket.js");
    emitAdminEvent("admin:audit", "audit:log:new", {
      id: String(created._id),
      _id: String(created._id),
      actorId: created.actorId ? String(created.actorId) : null,
      actorEmail: created.actorEmail,
      actorRole: created.actorRole,
      action: created.action,
      targetType: created.targetType,
      targetId: created.targetId,
      reason: created.reason,
      description: created.description,
      metadata: created.metadata,
      previousState: created.previousState,
      newState: created.newState,
      failureCode: created.failureCode,
      ip: created.ip,
      userAgentSummary: created.userAgentSummary,
      status: created.status,
      createdAt: created.createdAt,
    });
  } catch {
    // Never fail audit write if realtime socket emit fails
  }

  return created;
};
