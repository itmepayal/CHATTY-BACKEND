export const MAINTENANCE_BANNER_MAX_LENGTH = 300;
export const GROUP_CAP_MIN = 2;
export const GROUP_CAP_MAX = 1000;

export const SETTINGS_CACHE_TTL_MS = 1500;

export const SETTINGS_DEFAULTS = Object.freeze({
  maintenanceMode: false,
  maintenanceMessage: "Chatty is undergoing scheduled maintenance.",
  registrationEnabled: true,
  aiAssistantEnabled: true,
  storiesEnabled: true,
  callsEnabled: true,
  requireAdmin2FA: true,
  maxGroupSize: 256,
  defaultAiMonthlyQuota: Object.freeze({
    text: 500,
    images: 50,
    voiceMinutes: 60,
    analysis: 200,
  }),
  configVersion: 1,
});

export const ALLOWED_SETTING_KEYS = Object.freeze([
  "maintenanceMode",
  "maintenanceMessage",
  "registrationEnabled",
  "aiAssistantEnabled",
  "storiesEnabled",
  "callsEnabled",
  "requireAdmin2FA",
  "maxGroupSize",
  "defaultAiMonthlyQuota",
]);

export const PUBLIC_SETTING_KEYS = Object.freeze([
  "maintenanceMode",
  "maintenanceMessage",
  "registrationEnabled",
  "aiAssistantEnabled",
  "storiesEnabled",
  "callsEnabled",
  "maxGroupSize",
  "configVersion",
  "updatedAt",
]);
