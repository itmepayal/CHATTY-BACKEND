import { z } from "zod";
import { objectIdSchema } from "../../../shared/validators/object-id.validation.js";

export {
  updatePrivacyBodySchema,
  updateChatPrefsBodySchema,
  updateAppearanceBodySchema,
} from "../../privacy/validations/privacy.validation.js";

export const userIdParamSchema = z.object({
  id: objectIdSchema,
});

export const updateProfileBodySchema = z
  .object({
    fullName: z.string().trim().min(1, "Full name cannot be empty.").optional(),
    username: z.string().trim().optional(),
    bio: z.string().trim().max(160, "Bio can be at most 160 characters.").optional(),
    customStatus: z
      .string()
      .trim()
      .max(120, "Custom status can be at most 120 characters.")
      .optional(),
    phone: z.string().optional(),
    website: z.string().optional(),
    location: z.string().optional(),
    timezone: z.string().optional(),
    gender: z.string().optional(),
    dob: z.string().optional(),
  })
  .passthrough();

export const publicKeyBodySchema = z.object({
  publicKey: z
    .string({ required_error: "Public key is required." })
    .min(1, "Public key is required."),
});
