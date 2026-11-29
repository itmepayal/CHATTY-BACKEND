import { z } from "zod";
import {
  GROUP_CAP_MIN,
  GROUP_CAP_MAX,
  MAINTENANCE_BANNER_MAX_LENGTH,
  SCHEDULE_MAX_DAYS,
  SCHEDULE_MAX_MS,
} from "./settings.constants.js";
import { LEGACY_UNSET_FIELDS } from "./settings.service.js";

const ISO_DATE_RE =
  /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;

const optionalFutureScheduleDateSchema = (label) =>
  z
    .union([z.string().trim(), z.date(), z.null()])
    .optional()
    .transform((val, ctx) => {
      if (val === undefined) return undefined;
      if (val === null || val === "") return null;
      if (typeof val === "string" && !ISO_DATE_RE.test(val)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `${label} must be a valid ISO date.`,
        });
        return z.NEVER;
      }
      const parsed = val instanceof Date ? new Date(val.getTime()) : new Date(val);
      if (Number.isNaN(parsed.getTime())) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `${label} must be a valid date.`,
        });
        return z.NEVER;
      }
      const now = Date.now();
      if (parsed.getTime() <= now) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `${label} must be in the future.`,
        });
        return z.NEVER;
      }
      if (parsed.getTime() > now + SCHEDULE_MAX_MS) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `${label} cannot be more than ${SCHEDULE_MAX_DAYS} days in the future.`,
        });
        return z.NEVER;
      }
      return parsed;
    });

export function sanitizeBannerText(input) {
  return String(input ?? "")
    .replace(/<[^>]*>/g, "")
    .replace(/[\u0000-\u001F\u007F]/g, " ")
    .replace(/[<>]/g, "")
    .trim();
}

const rawSettingsPatchSchema = z
  .object({
    maintenanceMode: z.boolean().optional(),
    maintenanceMessage: z
      .string({ invalid_type_error: "Maintenance message must be a string." })
      .transform(sanitizeBannerText)
      .refine((v) => v.length <= MAINTENANCE_BANNER_MAX_LENGTH, {
        message: `Maintenance message cannot exceed ${MAINTENANCE_BANNER_MAX_LENGTH} characters.`,
      })
      .optional(),
    maintenanceEndAt: optionalFutureScheduleDateSchema("Maintenance end time"),
    registrationEnabled: z.boolean().optional(),
    registrationReopenAt: optionalFutureScheduleDateSchema(
      "Registration reopen time",
    ),
    aiAssistantEnabled: z.boolean().optional(),
    storiesEnabled: z.boolean().optional(),
    callsEnabled: z.boolean().optional(),
    requireAdmin2FA: z.boolean().optional(),
    maxGroupSize: z
      .number({ invalid_type_error: "Max group member cap must be an integer." })
      .int("Max group member cap must be a whole integer (no decimals).")
      .min(GROUP_CAP_MIN, `Max group member cap must be at least ${GROUP_CAP_MIN}.`)
      .max(GROUP_CAP_MAX, `Max group member cap cannot exceed ${GROUP_CAP_MAX}.`)
      .optional(),
    defaultAiMonthlyQuota: z
      .object({
        text: z.number().int().min(0).max(100000).optional(),
        images: z.number().int().min(0).max(50000).optional(),
        voiceMinutes: z.number().int().min(0).max(50000).optional(),
        analysis: z.number().int().min(0).max(100000).optional(),
      })
      .strict()
      .optional(),
    configVersion: z.number().int().min(1).optional(),
    version: z.number().int().min(1).optional(),
    maintenance: z
      .object({
        enabled: z.boolean().optional(),
        message: z
          .string({ invalid_type_error: "Maintenance message must be a string." })
          .transform(sanitizeBannerText)
          .refine((v) => v.length <= MAINTENANCE_BANNER_MAX_LENGTH, {
            message: `Maintenance message cannot exceed ${MAINTENANCE_BANNER_MAX_LENGTH} characters.`,
          })
          .optional(),
        endAt: optionalFutureScheduleDateSchema("Maintenance end time"),
      })
      .strict()
      .optional(),
    registration: z
      .object({
        open: z.boolean().optional(),
        reopenAt: optionalFutureScheduleDateSchema("Registration reopen time"),
      })
      .strict()
      .optional(),
    reason: z.string().trim().max(500).optional(),
  })
  .strict();

function stripLegacyRemovedKeys(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const copy = { ...raw };
  for (const legacyKey of Object.keys(LEGACY_UNSET_FIELDS)) {
    delete copy[legacyKey];
  }
  return copy;
}

export const updateSettingsSchema = z
  .preprocess(stripLegacyRemovedKeys, rawSettingsPatchSchema)
  .transform((data) => {
    const normalized = { ...data };
    if (data.maintenance) {
      if (data.maintenance.enabled !== undefined && normalized.maintenanceMode === undefined) {
        normalized.maintenanceMode = data.maintenance.enabled;
      }
      if (data.maintenance.message !== undefined && normalized.maintenanceMessage === undefined) {
        normalized.maintenanceMessage = data.maintenance.message;
      }
      if (
        data.maintenance.endAt !== undefined &&
        normalized.maintenanceEndAt === undefined
      ) {
        normalized.maintenanceEndAt = data.maintenance.endAt;
      }
      delete normalized.maintenance;
    }
    if (data.registration) {
      if (data.registration.open !== undefined && normalized.registrationEnabled === undefined) {
        normalized.registrationEnabled = data.registration.open;
      }
      if (
        data.registration.reopenAt !== undefined &&
        normalized.registrationReopenAt === undefined
      ) {
        normalized.registrationReopenAt = data.registration.reopenAt;
      }
      delete normalized.registration;
    }
    if (data.version !== undefined && normalized.configVersion === undefined) {
      normalized.configVersion = data.version;
    }
    delete normalized.version;
    return normalized;
  });
