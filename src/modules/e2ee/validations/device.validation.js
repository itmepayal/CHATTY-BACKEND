import { z } from "zod";
import { publicKeySchema } from "./e2ee.validation.js";

const validDeviceIdSchema = z
  .string({ required_error: "Device ID is required." })
  .trim()
  .min(1, "Device ID cannot be empty.")
  .max(128, "Device ID exceeds maximum length.")
  .refine((id) => id !== "device-session-fallback", {
    message: "Static fallback device ID is not permitted.",
  });

export const createLinkRequestSchema = z.object({
  deviceId: validDeviceIdSchema,
  newDevicePublicKey: publicKeySchema,
  deviceName: z.string().trim().max(100).optional(),
  platform: z.enum(["web", "android", "ios", "desktop", "unknown"]).optional(),
  userAgent: z.string().trim().max(512).optional(),
});

export const requestIdParamSchema = z.object({
  id: z.string().trim().min(1, "Request ID is required.").max(128),
});

export const approveLinkRequestSchema = z.object({
  approverDeviceId: validDeviceIdSchema.optional(),
  encryptedPayload: z
    .object({
      linkVersion: z.number().int().min(1).max(10).optional().default(2),
      ephemeralPublicKey: publicKeySchema,
      iv: z.string().min(1, "IV is required."),
      ciphertext: z.string().min(1, "Ciphertext is required."),
    })
    .passthrough(),
});

export const denyLinkRequestSchema = z.object({
  approverDeviceId: validDeviceIdSchema.optional(),
});

export const deviceIdRouteParamSchema = z.object({
  id: validDeviceIdSchema,
});

export const deviceChallengeSchema = z.object({
  deviceId: validDeviceIdSchema.optional(),
  purpose: z.enum(["device_verify", "link_complete", "recovery"]).optional().default("device_verify"),
  requestId: z.string().trim().min(1).max(128).optional(),
});

export const verifyPossessionSchema = z.object({
  deviceId: validDeviceIdSchema.optional(),
  challengeId: z.string().trim().min(1, "Challenge ID is required.").max(128),
  proofMac: z.string().trim().min(16, "Valid cryptographic proof is required.").max(512),
});

export const completeLinkRequestSchema = z.object({
  deviceId: validDeviceIdSchema.optional(),
  challengeId: z.string().trim().min(1, "Challenge ID is required.").max(128),
  proofMac: z.string().trim().min(16, "Valid cryptographic proof is required.").max(512),
  challengeNonce: z.string().trim().max(256).optional(),
  publicKey: publicKeySchema.optional(),
  deviceName: z.string().trim().max(100).optional(),
  platform: z.enum(["web", "android", "ios", "desktop", "unknown"]).optional(),
  keyAlgorithm: z.string().trim().max(64).optional(),
  supportedProtocols: z.array(z.enum(["legacy-v1", "legacy-v2", "mls-v3"])).min(1).max(5).optional(),
});
