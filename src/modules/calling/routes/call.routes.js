import { Router } from "express";
import callController from "../controllers/call.controller.js";
import authMiddleware from "../../../middlewares/auth.middleware.js";
import {
  validateCallHistoryQuery,
  validateCallIdParam,
  validateBulkDeleteCallIds,
} from "../validations/call.validation.js";
import {
  callHistoryLimiter,
  callIceServersLimiter,
  callDeleteLimiter,
} from "../../../middlewares/rateLimit/call-rate-limit.middleware.js";
import {
  requireAiEnabled,
  requireCallsEnabled,
} from "../../../middlewares/feature-flags.middleware.js";

const router = Router();

router.use(authMiddleware, requireCallsEnabled);

router.get(
  "/history",
  callHistoryLimiter,
  validateCallHistoryQuery,
  callController.getCallHistory,
);

router.post(
  "/history/bulk-delete",
  callDeleteLimiter,
  validateBulkDeleteCallIds,
  callController.bulkDeleteCallHistory,
);

router.delete(
  "/history/bulk",
  callDeleteLimiter,
  validateBulkDeleteCallIds,
  callController.bulkDeleteCallHistory,
);

router.delete(
  "/history/clear",
  callDeleteLimiter,
  callController.clearCallHistory,
);

router.delete(
  "/history",
  callDeleteLimiter,
  callController.clearCallHistory,
);

router.delete(
  "/history/:callId",
  callDeleteLimiter,
  validateCallIdParam,
  callController.deleteCallHistoryItem,
);

router.delete(
  "/:callId",
  callDeleteLimiter,
  validateCallIdParam,
  callController.deleteCallHistoryItem,
);

router.get(
  "/ice-servers",
  callIceServersLimiter,
  callController.getIceServers,
);

router.post(
  "/:callId/telemetry",
  callIceServersLimiter,
  validateCallIdParam,
  callController.submitQualityTelemetry,
);

router.patch(
  "/mark-seen",
  callController.markMissedCallsSeen,
);

router.patch(
  "/missed/seen",
  callController.markMissedCallsSeen,
);

router.post(
  "/translate",
  requireAiEnabled,
  callController.translateCaption,
);

export default router;
