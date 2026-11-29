import mongoose from "mongoose";
import {
  SETTINGS_DEFAULTS,
  GROUP_CAP_MIN,
  GROUP_CAP_MAX,
  MAINTENANCE_BANNER_MAX_LENGTH,
} from "./settings.constants.js";

const SystemSettingSchema = new mongoose.Schema(
  {
    key: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },
    maintenanceMode: {
      type: Boolean,
      default: SETTINGS_DEFAULTS.maintenanceMode,
    },
    maintenanceMessage: {
      type: String,
      maxlength: MAINTENANCE_BANNER_MAX_LENGTH,
      default: SETTINGS_DEFAULTS.maintenanceMessage,
    },
    maintenanceEndAt: {
      type: Date,
      default: null,
    },
    registrationEnabled: {
      type: Boolean,
      default: SETTINGS_DEFAULTS.registrationEnabled,
    },
    registrationReopenAt: {
      type: Date,
      default: null,
    },
    aiAssistantEnabled: {
      type: Boolean,
      default: SETTINGS_DEFAULTS.aiAssistantEnabled,
    },
    storiesEnabled: {
      type: Boolean,
      default: SETTINGS_DEFAULTS.storiesEnabled,
    },
    callsEnabled: {
      type: Boolean,
      default: SETTINGS_DEFAULTS.callsEnabled,
    },
    requireAdmin2FA: {
      type: Boolean,
      default: SETTINGS_DEFAULTS.requireAdmin2FA,
    },
    maxGroupSize: {
      type: Number,
      min: GROUP_CAP_MIN,
      max: GROUP_CAP_MAX,
      default: SETTINGS_DEFAULTS.maxGroupSize,
    },
    defaultAiMonthlyQuota: {
      text: { type: Number, default: 500 },
      images: { type: Number, default: 50 },
      voiceMinutes: { type: Number, default: 60 },
      analysis: { type: Number, default: 200 },
    },
    configVersion: {
      type: Number,
      default: 1,
      min: 1,
    },
    updatedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
  },
  { timestamps: true },
);

const SystemSetting =
  mongoose.models.SystemSetting ||
  mongoose.model("SystemSetting", SystemSettingSchema);

export default SystemSetting;
