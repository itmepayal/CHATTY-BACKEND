import { z } from "zod";
import {
  GROUP_CAP_MIN,
  GROUP_CAP_MAX,
  MAINTENANCE_BANNER_MAX_LENGTH,
} from "./settings.constants.js";

export function sanitizeBannerText(input) {
  return String(input ?? "")
    .replace(/[\u0000-\u001F\u007F]/g, " ")
    .replace(/[<>]/g, "")
    .trim();
}

export const updateSettingsSchema = z
  .object({
    maintenanceMode: z.boolean().optional(),
    maintenanceMessage: z
      .string({ invalid_type_error: "Maintenance message must be a string." })
      .transform(sanitizeBannerText)
      .refine((v) => v.length <= MAINTENANCE_BANNER_MAX_LENGTH, {
        message: `Maintenance message cannot exceed ${MAINTENANCE_BANNER_MAX_LENGTH} characters.`,
      })
      .optional(),
    registrationEnabled: z.boolean().optional(),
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
    reason: z.string().trim().max(500).optional(),
  })
  .strict();
