import AdminAuditLog from "../models/admin-audit-log.model.js";
import { getIp } from "../../../../shared/utils/device-info.js";
import { resolveAdminRole } from "../../permissions/permissions.constants.js";

const REDACTED_KEYS = new Set([
  "password",
  "token",
  "accessToken",
  "refreshToken",
  "challengeToken",
  "invitationToken",
  "bootstrapSecret",
  "secret",
  "twoFactorSecret",
  "twoFactorPendingSecret",
  "recoveryCodes",
  "privateKey",
  "encryptedPrivateKey",
  "keyEnvelopes",
  "wrappedKey",
  "encryptedPayload",
  "appLockPinHash",
]);

/**
 * Recursively strips sensitive credentials and E2EE secrets from audit metadata.
 */
export const sanitizeAuditMetadata = (value, depth = 0) => {
  if (depth > 4) return "[truncated]";
  if (value === null || value === undefined) return value;
  if (typeof value !== "object") return value;
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) {
    return value.slice(0, 50).map((item) => sanitizeAuditMetadata(item, depth + 1));
  }

  const clean = {};
  for (const [key, val] of Object.entries(value)) {
    if (REDACTED_KEYS.has(key)) {
      clean[key] = "[REDACTED]";
    } else {
      clean[key] = sanitizeAuditMetadata(val, depth + 1);
    }
  }
  return clean;
};

/**
 * Appends an immutable admin audit log entry.
 */
export const recordAuditLog = async ({
  req = null,
  actor = null,
  actorLabel = null,
  action,
  targetType,
  targetId = null,
  reason = null,
  metadata = {},
  previousState = null,
  newState = null,
  failureCode = null,
  status = "success",
}) => {
  const actorUser = actor || req?.user || null;
  const actorId = actorUser?._id || actorUser?.id || null;
  const actorEmail = actorUser?.email || actorLabel || null;
  const actorRole = actorLabel
    ? String(actorLabel)
    : actorUser
      ? resolveAdminRole(actorUser) || actorUser.role || null
      : "system";

  return AdminAuditLog.create({
    actorId,
    actorEmail,
    actorRole,
    requestId: req?.headers?.["x-request-id"] || null,
    action,
    targetType,
    targetId: targetId !== null && targetId !== undefined ? String(targetId) : null,
    reason: reason ? String(reason).slice(0, 500) : null,
    previousState: previousState ? sanitizeAuditMetadata(previousState) : null,
    newState: newState ? sanitizeAuditMetadata(newState) : null,
    failureCode: failureCode ? String(failureCode).slice(0, 100) : null,
    metadata: sanitizeAuditMetadata(metadata),
    ip: req ? getIp(req) : null,
    userAgent: req?.headers?.["user-agent"] || null,
    status,
  });
};
