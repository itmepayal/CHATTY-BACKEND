import { StatusCodes } from "http-status-codes";
import { getPlatformSettings } from "../modules/admin/settings/settings.service.js";

/**
 * Exempt path prefixes (relative to /api or /api/v1 mount) that remain reachable
 * during maintenance mode for uptime checks, public status inspection, session logout,
 * and administrative recovery.
 */
export const MAINTENANCE_EXEMPT_PREFIXES = Object.freeze([
  "/health",
  "/healthz",
  "/ready",
  "/readyz",
  "/live",
  "/livez",
  "/admin",
  "/settings/public",
  "/auth/logout",
]);

export const isMaintenanceExemptPath = (pathStr = "") => {
  const clean = String(pathStr || "").split("?")[0] || "/";
  return MAINTENANCE_EXEMPT_PREFIXES.some(
    (prefix) => clean === prefix || clean.startsWith(`${prefix}/`),
  );
};

export const enforceMaintenanceMode = async (req, res, next) => {
  try {
    if (isMaintenanceExemptPath(req.path)) {
      return next();
    }

    const settings = await getPlatformSettings();
    if (!settings?.maintenanceMode) {
      return next();
    }

    let maintenanceEndAtIso = null;
    if (settings.maintenanceEndAt) {
      const endDate = new Date(settings.maintenanceEndAt);
      const endMs = endDate.getTime();
      if (Number.isFinite(endMs)) {
        maintenanceEndAtIso = endDate.toISOString();
        const remainingSec = Math.ceil((endMs - Date.now()) / 1000);
        if (remainingSec > 0) {
          res.set("Retry-After", String(remainingSec));
        }
      }
    }

    const payload = {
      success: false,
      statusCode: StatusCodes.SERVICE_UNAVAILABLE,
      code: "MAINTENANCE_MODE",
      maintenanceMode: true,
      message:
        settings.maintenanceMessage ||
        "Chatty is temporarily unavailable due to scheduled maintenance.",
    };
    if (maintenanceEndAtIso) {
      payload.maintenanceEndAt = maintenanceEndAtIso;
    }

    return res.status(StatusCodes.SERVICE_UNAVAILABLE).json(payload);
  } catch (err) {
    return next(err);
  }
};
