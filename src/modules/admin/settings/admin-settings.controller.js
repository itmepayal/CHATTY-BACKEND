import { StatusCodes } from "http-status-codes";
import asyncHandler from "../../../middlewares/asyncHandler.middleware.js";
import ApiResponse from "../../../shared/responses/api-response.js";
import { updateSettingsSchema } from "./settings.validation.js";
import * as settingsService from "./settings.service.js";
import { terminateAllActiveCalls } from "../../calling/signaling/callSignaling.js";
import { terminateAllActiveGroupCalls } from "../../calling/signaling/groupCallSignaling.js";

export { updateSettingsSchema };

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store, no-cache, must-revalidate, proxy-revalidate",
  Pragma: "no-cache",
  Expires: "0",
  "Surrogate-Control": "no-store",
};

export const getPublicPlatformSettings = asyncHandler(async (_req, res) => {
  const settings = await settingsService.getPublicPlatformSettings();
  res.set(NO_STORE_HEADERS);
  return new ApiResponse(
    StatusCodes.OK,
    { settings },
    "Public platform configuration retrieved.",
  ).send(res);
});

export const getSystemSettings = asyncHandler(async (_req, res) => {
  const settings = await settingsService.getPlatformSettings({
    fresh: true,
    populateActor: true,
  });
  res.set(NO_STORE_HEADERS);

  return new ApiResponse(
    StatusCodes.OK,
    { settings },
    "System settings fetched.",
  ).send(res);
});

export const updateSystemSettings = asyncHandler(async (req, res) => {
  const { reason = "System settings updated", ...patch } = req.body;

  const settings = await settingsService.updatePlatformSettings({
    req,
    patch,
    reason,
    onCallsDisabled: async (io) => {
      await Promise.all([
        terminateAllActiveCalls(io, "calls-disabled-by-admin"),
        terminateAllActiveGroupCalls(io, "calls-disabled-by-admin"),
      ]);
      const { emitAdminCallLifecycleEvent } = await import(
        "../../calling/services/call-lifecycle.service.js"
      );
      emitAdminCallLifecycleEvent("admin:calls:feature_disabled", {
        reason: "calls-disabled-by-admin",
      });
    },
  });

  return new ApiResponse(
    StatusCodes.OK,
    { settings },
    "System settings updated.",
  ).send(res);
});
