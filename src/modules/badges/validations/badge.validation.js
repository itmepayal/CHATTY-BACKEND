import { z } from "zod";
import {
  BADGE_CATEGORIES,
  BADGE_RARITIES,
  BADGE_STATUSES,
  BADGE_VISIBILITIES,
} from "../models/badge.model.js";
import { SUPPORTED_CRITERIA_TYPES } from "../data/achievement-rules.data.js";

const SLUG_RE = /^[a-z0-9][a-z0-9_-]{1,62}[a-z0-9]$/;
const OBJECT_ID_RE = /^[0-9a-fA-F]{24}$/;
const HEX_COLOR_RE = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

const cleanString = (val) =>
  typeof val === "string"
    ? val.replace(/[\u0000-\u001F\u007F]/g, "").trim()
    : val;

const categoryValues = Object.values(BADGE_CATEGORIES);
const rarityValues = Object.values(BADGE_RARITIES);
const statusValues = Object.values(BADGE_STATUSES);
const visibilityValues = Object.values(BADGE_VISIBILITIES);

const criteriaSchema = z
  .object({
    type: z
      .string()
      .trim()
      .min(1, "Criteria type is required.")
      .max(64)
      .transform((v) => (v === "admin_grant" ? "manual" : v.toLowerCase()))
      .refine((v) => SUPPORTED_CRITERIA_TYPES.includes(v), {
        message: "Unsupported criteria type.",
      }),
    threshold: z.coerce
      .number()
      .int("Threshold must be a whole number.")
      .min(1, "Threshold must be at least 1.")
      .max(10_000_000, "Threshold is too large.")
      .default(1),
    description: z
      .string()
      .trim()
      .max(300, "Criteria description cannot exceed 300 characters.")
      .optional()
      .default(""),
  })
  .optional();

const rewardsSchema = z
  .object({
    coins: z.coerce
      .number()
      .int("Reward coins must be an integer.")
      .min(0, "Reward coins cannot be negative.")
      .max(1_000_000, "Reward coins exceed limit.")
      .default(0),
    title: z
      .string()
      .trim()
      .max(60, "Reward title cannot exceed 60 characters.")
      .optional()
      .default(""),
  })
  .optional();

const safeUrlOrEmpty = z
  .string()
  .trim()
  .max(500)
  .refine(
    (v) =>
      v === "" ||
      v.startsWith("/") ||
      v.startsWith("https://") ||
      v.startsWith("http://"),
    { message: "Image URL must be a valid HTTP(S) or relative path." },
  );

export const createBadgeSchema = z
  .object({
    name: z
      .string()
      .transform(cleanString)
      .refine((v) => v.length >= 2 && v.length <= 100, {
        message: "Badge name must be between 2 and 100 characters.",
      }),
    slug: z
      .string()
      .trim()
      .toLowerCase()
      .refine((v) => SLUG_RE.test(v), {
        message:
          "Slug must be 3-64 characters using lowercase letters, numbers, underscores, or hyphens.",
      }),
    description: z
      .string()
      .transform(cleanString)
      .refine((v) => v.length >= 5 && v.length <= 500, {
        message: "Description must be between 5 and 500 characters.",
      }),
    icon: z.string().trim().min(1).max(250).optional().default("Award"),
    imageUrl: safeUrlOrEmpty.optional().default(""),
    imagePublicId: z.string().trim().max(250).nullable().optional(),
    category: z.enum(categoryValues).optional().default("admin_awarded"),
    rarity: z.enum(rarityValues).optional().default("rare"),
    status: z.enum(["draft", "active", "disabled"]).optional(),
    isActive: z.boolean().optional(),
    visibility: z.enum(visibilityValues).optional(),
    isSecret: z.boolean().optional(),
    autoAwardEnabled: z.boolean().optional(),
    allowManualAward: z.boolean().optional().default(true),
    isTemporary: z.boolean().optional().default(false),
    durationDays: z.coerce
      .number()
      .int()
      .min(1, "Duration days must be at least 1.")
      .max(3650)
      .nullable()
      .optional(),
    color: z
      .string()
      .trim()
      .refine((v) => v === "" || HEX_COLOR_RE.test(v), {
        message: "Color must be a valid hex value (e.g. #f59e0b).",
      })
      .optional()
      .default(""),
    order: z.coerce.number().int().min(0).max(99999).optional().default(0),
    criteria: criteriaSchema,
    rewards: rewardsSchema,
  })
  .superRefine((data, ctx) => {
    if (data.isTemporary && (!data.durationDays || data.durationDays < 1)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Temporary badges require a positive durationDays value.",
      });
    }
  });

export const updateBadgeSchema = z
  .object({
    name: z
      .string()
      .transform(cleanString)
      .refine((v) => v.length >= 2 && v.length <= 100, {
        message: "Badge name must be between 2 and 100 characters.",
      })
      .optional(),
    description: z
      .string()
      .transform(cleanString)
      .refine((v) => v.length >= 5 && v.length <= 500, {
        message: "Description must be between 5 and 500 characters.",
      })
      .optional(),
    icon: z.string().trim().min(1).max(250).optional(),
    imageUrl: safeUrlOrEmpty.optional(),
    imagePublicId: z.string().trim().max(250).nullable().optional(),
    category: z.enum(categoryValues).optional(),
    rarity: z.enum(rarityValues).optional(),
    visibility: z.enum(visibilityValues).optional(),
    isSecret: z.boolean().optional(),
    autoAwardEnabled: z.boolean().optional(),
    allowManualAward: z.boolean().optional(),
    isTemporary: z.boolean().optional(),
    durationDays: z.coerce.number().int().min(1).max(3650).nullable().optional(),
    color: z
      .string()
      .trim()
      .refine((v) => v === "" || HEX_COLOR_RE.test(v), {
        message: "Color must be a valid hex value.",
      })
      .optional(),
    order: z.coerce.number().int().min(0).max(99999).optional(),
    criteria: criteriaSchema,
    rewards: rewardsSchema,
    reason: z.string().trim().max(500).optional(),
  })
  .strict();

export const updateBadgeStatusSchema = z.object({
  status: z.enum(statusValues),
  reason: z
    .string()
    .transform(cleanString)
    .refine((v) => v.length >= 3 && v.length <= 500, {
      message: "Status change reason must be at least 3 characters.",
    }),
});

export const updateBadgeEligibilitySchema = z
  .object({
    criteria: criteriaSchema.refine(Boolean, {
      message: "Criteria configuration is required.",
    }),
    autoAwardEnabled: z.boolean().optional(),
    allowManualAward: z.boolean().optional(),
    rewards: rewardsSchema,
    isTemporary: z.boolean().optional(),
    durationDays: z.coerce.number().int().min(1).max(3650).nullable().optional(),
    reason: z.string().trim().max(500).optional(),
  })
  .superRefine((data, ctx) => {
    if (data.isTemporary && (!data.durationDays || data.durationDays < 1)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Temporary badges require a positive durationDays value.",
      });
    }
  });

export const deleteBadgeSchema = z.object({
  confirmName: z.string().trim().min(1, "Badge name or slug confirmation is required."),
  reason: z
    .string()
    .transform(cleanString)
    .refine((v) => v.length >= 3 && v.length <= 500, {
      message: "Deletion reason must be at least 3 characters.",
    }),
});

export const bulkBadgeActionSchema = z.object({
  badgeIds: z
    .array(z.string().trim().regex(OBJECT_ID_RE, "Invalid badge ID in selection."))
    .min(1, "Select at least one badge.")
    .max(50, "Maximum 50 badges per bulk action."),
  action: z.enum(["activate", "disable", "archive", "restore"]),
  reason: z
    .string()
    .transform(cleanString)
    .refine((v) => v.length >= 3 && v.length <= 500, {
      message: "Bulk action reason must be at least 3 characters.",
    }),
});

export const awardBadgeSchema = z
  .object({
    userId: z.string().trim().regex(OBJECT_ID_RE, "Valid userId is required."),
    badgeId: z.string().trim().regex(OBJECT_ID_RE).optional(),
    badgeSlug: z.string().trim().toLowerCase().min(1).max(64).optional(),
    reason: z
      .string()
      .transform(cleanString)
      .refine((v) => v.length >= 3 && v.length <= 500, {
        message: "Award reason must be at least 3 characters.",
      })
      .optional()
      .default("Manual administrative award"),
    note: z.string().trim().max(1000).optional().default(""),
  })
  .refine((d) => Boolean(d.badgeSlug || d.badgeId), {
    message: "Either badgeSlug or badgeId is required.",
  });

export const revokeBadgeSchema = z
  .object({
    userId: z.string().trim().regex(OBJECT_ID_RE, "Valid userId is required."),
    badgeId: z.string().trim().regex(OBJECT_ID_RE).optional(),
    badgeSlug: z.string().trim().toLowerCase().min(1).max(64).optional(),
    reason: z
      .string()
      .transform(cleanString)
      .refine((v) => v.length >= 3 && v.length <= 500, {
        message: "Revocation reason must be at least 3 characters.",
      }),
    note: z.string().trim().max(1000).optional().default(""),
  })
  .refine((d) => Boolean(d.badgeSlug || d.badgeId), {
    message: "Either badgeSlug or badgeId is required.",
  });

export const restoreAwardSchema = z.object({
  userBadgeId: z.string().trim().regex(OBJECT_ID_RE).optional(),
  userId: z.string().trim().regex(OBJECT_ID_RE).optional(),
  badgeId: z.string().trim().regex(OBJECT_ID_RE).optional(),
  badgeSlug: z.string().trim().toLowerCase().min(1).max(64).optional(),
  reason: z
    .string()
    .transform(cleanString)
    .refine((v) => v.length >= 3 && v.length <= 500, {
      message: "Restoration reason must be at least 3 characters.",
    }),
  note: z.string().trim().max(1000).optional().default(""),
});

export const updateAutomationConfigSchema = z
  .object({
    globalEnabled: z.boolean().optional(),
    toggleRule: z
      .object({
        criteriaType: z.string().trim().min(1).max(64),
        enabled: z.boolean(),
      })
      .optional(),
    reason: z
      .string()
      .transform(cleanString)
      .refine((v) => v.length >= 3 && v.length <= 500, {
        message: "Automation update reason must be at least 3 characters.",
      }),
  })
  .refine(
    (d) => d.globalEnabled !== undefined || d.toggleRule !== undefined,
    { message: "Specify globalEnabled or toggleRule to update." },
  );
