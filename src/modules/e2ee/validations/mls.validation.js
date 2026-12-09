import { z } from "zod";
import { objectIdSchema } from "../../../shared/validators/object-id.validation.js";

const B64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

const base64BlobSchema = (maxLen, label = "payload") =>
  z
    .string({ required_error: `${label} is required.` })
    .trim()
    .min(16, `${label} is too short.`)
    .max(maxLen, `${label} exceeds maximum length.`)
    .refine((val) => val.length % 4 === 0 && B64_RE.test(val), {
      message: `${label} must be valid base64 ciphertext/TLS material.`,
    });

export const validMlsDeviceIdSchema = z
  .string({ required_error: "deviceId is required." })
  .trim()
  .min(1)
  .max(128)
  .refine((id) => id !== "device-session-fallback", {
    message: "Static fallback device ID is not permitted.",
  });

export const uploadKeyPackagesSchema = z.object({
  deviceId: validMlsDeviceIdSchema,
  packages: z
    .array(
      z.object({
        keyPackageRef: z.string().trim().min(8).max(256),
        keyPackage: base64BlobSchema(16384, "keyPackage"),
        ciphersuite: z.coerce.number().int().min(1).max(65535),
        isLastResort: z.boolean().optional().default(false),
        expiresAt: z.union([z.string(), z.number(), z.date()]).optional(),
      }),
    )
    .min(1, "At least one KeyPackage is required.")
    .max(100, "Cannot upload more than 100 KeyPackages in one batch."),
});

export const keyPackageCountQuerySchema = z.object({
  deviceId: validMlsDeviceIdSchema,
});

export const claimKeyPackagesSchema = z.object({
  targetUserIds: z.array(objectIdSchema).min(1).max(100),
  ciphersuite: z.coerce.number().int().min(1).max(65535).optional(),
  excludeDeviceIds: z.array(validMlsDeviceIdSchema).max(50).optional(),
});

export const initMlsConversationSchema = z.object({
  conversationType: z.enum(["dm", "group"]),
  conversationId: z.string().trim().min(1).max(160),
  mlsGroupId: z.string().trim().min(8).max(256),
  senderDeviceId: validMlsDeviceIdSchema,
  ciphersuite: z.coerce.number().int().min(1).max(65535),
  protocolVersion: z.literal("mls-v3").optional().default("mls-v3"),
});

export const conversationParamsSchema = z.object({
  conversationType: z.enum(["dm", "group"]),
  conversationId: z.string().trim().min(1).max(160),
});

export const mlsGroupIdParamSchema = z.object({
  mlsGroupId: z.string().trim().min(8).max(256),
});

export const mlsSyncQuerySchema = z.object({
  deviceId: validMlsDeviceIdSchema,
  afterEpoch: z.coerce.number().int().min(0).optional().default(0),
  afterSequence: z.coerce.number().int().min(0).optional().default(0),
  limit: z.coerce.number().int().min(1).max(250).optional().default(100),
});

export const welcomeTargetSchema = z.object({
  targetUserId: objectIdSchema,
  targetDeviceId: validMlsDeviceIdSchema,
  payload: base64BlobSchema(65536, "welcome payload"),
  keyPackageRef: z.string().trim().min(8).max(256).optional(),
});

export const relayMlsMessageSchema = z.object({
  conversationType: z.enum(["dm", "group"]),
  conversationId: z.string().trim().min(1).max(160),
  mlsGroupId: z.string().trim().min(8).max(256),
  messageType: z.enum(["proposal", "commit", "application"]),
  protocolVersion: z.literal("mls-v3").optional().default("mls-v3"),
  epoch: z.coerce.number().int().min(0),
  senderDeviceId: validMlsDeviceIdSchema,
  payload: base64BlobSchema(65536, "MLS payload"),
  clientId: z.string().trim().min(1).max(128).optional(),
  welcomes: z.array(welcomeTargetSchema).max(200).optional(),
  consumedKeyPackageRefs: z.array(z.string().trim().min(8).max(256)).max(200).optional(),
});

export const ackWelcomeParamsSchema = z.object({
  welcomeId: objectIdSchema,
});

export const ackWelcomeBodySchema = z.object({
  deviceId: validMlsDeviceIdSchema,
});
