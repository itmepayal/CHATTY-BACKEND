import { StatusCodes } from "http-status-codes";
import ApiError from "../shared/errors/api-error.js";
import { getPlatformSettings } from "../modules/admin/settings/settings.service.js";

const FEATURE_DEFINITIONS = Object.freeze({
  ai: Object.freeze({
    alias: "ai",
    key: "aiAssistantEnabled",
    socketReason: "ai-disabled",
    message: "AI Assistant is currently disabled by the administrator.",
  }),
  stories: Object.freeze({
    alias: "stories",
    key: "storiesEnabled",
    socketReason: "stories-disabled",
    message: "24h Stories is currently disabled by the administrator.",
  }),
  calling: Object.freeze({
    alias: "calling",
    key: "callsEnabled",
    socketReason: "calls-disabled",
    message: "Audio & Video Calling is currently disabled by the administrator.",
  }),
});

export function resolveFeatureDefinition(featureName) {
  const raw = String(featureName || "").trim();
  if (FEATURE_DEFINITIONS[raw]) return FEATURE_DEFINITIONS[raw];
  return (
    Object.values(FEATURE_DEFINITIONS).find((def) => def.key === raw) || null
  );
}

export const requireFeature = (featureName) => {
  const def = resolveFeatureDefinition(featureName);
  if (!def) {
    throw new Error(`Unknown platform feature flag: ${featureName}`);
  }

  return async (_req, res, next) => {
    try {
      const settings = await getPlatformSettings();
      if (settings?.[def.key] === false) {
        return res.status(StatusCodes.FORBIDDEN).json({
          success: false,
          statusCode: StatusCodes.FORBIDDEN,
          code: "FEATURE_DISABLED",
          feature: def.key,
          message: def.message,
        });
      }
      return next();
    } catch (err) {
      return next(err);
    }
  };
};

export async function assertServiceFeatureEnabled(featureName) {
  const def = resolveFeatureDefinition(featureName);
  if (!def) return;
  const settings = await getPlatformSettings();
  if (settings?.[def.key] === false) {
    throw new ApiError(StatusCodes.FORBIDDEN, def.message, "FEATURE_DISABLED");
  }
}

export async function assertSocketFeatureEnabled(
  socket,
  featureName,
  ack = null,
  { errorEvent = null } = {},
) {
  const def = resolveFeatureDefinition(featureName);
  if (!def) return true;

  const settings = await getPlatformSettings().catch(() => null);
  if (settings?.[def.key] !== false) {
    return true;
  }

  const errPayload = {
    ok: false,
    code: "FEATURE_DISABLED",
    feature: def.key,
    reason: def.socketReason,
    message: def.message,
  };

  if (typeof ack === "function") {
    try {
      ack(errPayload);
    } catch {}
  }

  if (errorEvent && socket && typeof socket.emit === "function") {
    try {
      socket.emit(errorEvent, {
        code: errPayload.code,
        feature: errPayload.feature,
        reason: errPayload.reason,
        message: errPayload.message,
      });
    } catch {}
  }

  return false;
}

export const requireAiEnabled = requireFeature("ai");
export const requireStoriesEnabled = requireFeature("stories");
export const requireCallsEnabled = requireFeature("calling");

export const requireRegistrationEnabled = async (_req, res, next) => {
  try {
    const settings = await getPlatformSettings({
      fresh: true,
      failClosedSecurity: true,
    });
    if (!settings || settings.registrationEnabled !== true) {
      return res.status(StatusCodes.FORBIDDEN).json({
        success: false,
        statusCode: StatusCodes.FORBIDDEN,
        code: "REGISTRATION_DISABLED",
        message: "New user registration is currently disabled.",
      });
    }
    return next();
  } catch (err) {
    return next(err);
  }
};
