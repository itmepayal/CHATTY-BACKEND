import { StatusCodes } from "http-status-codes";
import { getPlatformSettings } from "../modules/admin/settings/settings.service.js";

/**
 * Exempt path prefixes (relative to /api or /api/v1 mount) that remain reachable
 * during maintenance mode for uptime checks, public status inspection, session logout,
 * and administrative recovery.
 */
export const MAINTENANCE_EXEMPT_PREFIXES = Object.freeze([
  "/health",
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

    return res.status(StatusCodes.SERVICE_UNAVAILABLE).json({
      success: false,
      statusCode: StatusCodes.SERVICE_UNAVAILABLE,
      code: "MAINTENANCE_MODE",
      maintenanceMode: true,
      message:
        settings.maintenanceMessage ||
        "Chatty is undergoing scheduled maintenance. Please try again shortly.",
    });
  } catch (err) {
    return next(err);
  }
};
