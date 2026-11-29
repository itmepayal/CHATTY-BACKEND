export const MAINTENANCE_BANNER_MAX_LENGTH = 300;
export const GROUP_CAP_MIN = 2;
export const GROUP_CAP_MAX = 1000;
export const SCHEDULE_MAX_DAYS = 30;
export const SCHEDULE_MAX_MS = SCHEDULE_MAX_DAYS * 24 * 60 * 60 * 1000;
export const SCHEDULER_MAX_TIMEOUT_MS = 24 * 60 * 60 * 1000;
export const SCHEDULER_POLL_INTERVAL_MS = 30 * 1000;

export const SETTINGS_CACHE_TTL_MS = 1500;

export const SETTINGS_DEFAULTS = Object.freeze({
  maintenanceMode: false,
  maintenanceMessage:
    "Chatty is temporarily unavailable due to scheduled maintenance.",
  maintenanceEndAt: null,
  registrationEnabled: true,
  registrationReopenAt: null,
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
  "maintenanceEndAt",
  "registrationEnabled",
  "registrationReopenAt",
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
  "maintenanceEndAt",
  "registrationEnabled",
  "registrationReopenAt",
  "aiAssistantEnabled",
  "storiesEnabled",
  "callsEnabled",
  "maxGroupSize",
  "configVersion",
  "updatedAt",
]);
