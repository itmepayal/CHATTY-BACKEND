import { z } from "zod";

const pinStringSchema = z
  .string({ required_error: "PIN must be a string." })
  .regex(/^\d{4,6}$/, "PIN must be 4 to 6 digits.");

const deviceIdSchema = z.string().trim().min(1).max(160).optional();
const platformSchema = z.string().trim().min(1).max(40).optional();

export const verifyLockPinSchema = z.object({
  pin: pinStringSchema,
  chatId: z.string().trim().min(1).max(64).optional(),
  scope: z.string().trim().min(1).max(64).optional(),
  deviceId: deviceIdSchema,
  platform: platformSchema,
});

export const setupLockPinSchema = z.object({
  pin: pinStringSchema,
  timeout: z.enum(["immediately", "30s", "1m", "5m", "15m", "1h"]).optional(),
  scope: z.enum(["app", "chat"]).optional(),
  deviceId: deviceIdSchema,
  platform: platformSchema,
});

export const disableLockPinSchema = z
  .object({
    pin: pinStringSchema.optional(),
    password: z.string().optional(),
    unlockToken: z.string().optional(),
    deviceId: deviceIdSchema,
    platform: platformSchema,
  })
  .refine(
    (data) => Boolean(data.pin || data.password || data.unlockToken),
    { message: "Either pin, password, or unlockToken must be provided." },
  );
