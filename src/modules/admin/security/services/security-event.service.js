import SecurityEvent from "../models/security-event.model.js";
import { getIp } from "../../../../shared/utils/device-info.js";
import { sanitizeAuditMetadata } from "../../audit/services/admin-audit.service.js";

/**
 * Records a security telemetry event without throwing into request flow.
 */
export const recordSecurityEvent = async ({
  req = null,
  type,
  severity = "medium",
  userId = null,
  email = null,
  details = {},
}) => {
  try {
    return await SecurityEvent.create({
      type,
      severity,
      userId: userId || req?.user?._id || req?.user?.id || null,
      email: email || req?.user?.email || null,
      ip: req ? getIp(req) : null,
      userAgent: req?.headers?.["user-agent"] || null,
      path: req?.originalUrl || null,
      details: sanitizeAuditMetadata(details),
    });
  } catch (err) {
    console.error("[admin:security] Failed to persist security event:", err?.message || err);
    return null;
  }
};
