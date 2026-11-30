import { recordAuditLog } from "../audit/services/admin-audit.service.js";

/**
 * Middleware that records an immutable AdminAuditLog entry when a mutating
 * endpoint finishes with a 2xx HTTP status code.
 */
export const auditOnSuccess = (action, targetType, resolveTargetId = null) => (req, res, next) => {
  res.on("finish", () => {
    if (res.statusCode < 200 || res.statusCode >= 300) return;
    const targetId =
      typeof resolveTargetId === "function"
        ? resolveTargetId(req)
        : req.params?.id ||
          req.params?.packId ||
          req.params?.badgeId ||
          req.body?.userId ||
          req.body?.badgeId ||
          null;

    recordAuditLog({
      req,
      action,
      targetType,
      targetId: targetId ? String(targetId) : null,
      reason: req.body?.reason || null,
      metadata: {
        method: req.method,
        path: req.originalUrl,
        bodyKeys: req.body ? Object.keys(req.body) : [],
      },
    }).catch(() => {});
  });
  next();
};
