import { StatusCodes } from "http-status-codes";
import { getPlatformSettings } from "../modules/admin/settings/settings.service.js";

const buildFeatureGuard = (settingKey, fallbackMessage) => async (_req, res, next) => {
  try {
    const settings = await getPlatformSettings();
    if (settings?.[settingKey] === false) {
      return res.status(StatusCodes.SERVICE_UNAVAILABLE).json({
        success: false,
        statusCode: StatusCodes.SERVICE_UNAVAILABLE,
        code: "FEATURE_DISABLED",
        feature: settingKey,
        message: fallbackMessage,
      });
    }
    return next();
  } catch (err) {
    return next(err);
  }
};

export const requireAiEnabled = buildFeatureGuard(
  "aiAssistantEnabled",
  "AI Assistant features are currently disabled by platform administrators.",
);

export const requireStoriesEnabled = buildFeatureGuard(
  "storiesEnabled",
  "24h Stories are temporarily disabled by platform administrators.",
);

export const requireCallsEnabled = buildFeatureGuard(
  "callsEnabled",
  "Audio and video calling is currently disabled by platform administrators.",
);
