import express from "express";
import authMiddleware from "../../../middlewares/auth.middleware.js";
import { validate } from "../../../middlewares/validation/validate.middleware.js";
import {
  e2eeLinkRequestLimiter,
  deviceLinkRequestIpLimiter,
  e2eeLinkApproveLimiter,
} from "../../../middlewares/rateLimit/index.js";
import deviceController from "../controllers/device.controller.js";
import {
  createLinkRequestSchema,
  requestIdParamSchema,
  approveLinkRequestSchema,
  denyLinkRequestSchema,
  deviceIdRouteParamSchema,
} from "../validations/device.validation.js";

const router = express.Router();

router.use(authMiddleware);

// Device linking request flow (passwordless, zero-knowledge)
router.post(
  "/link-request",
  e2eeLinkRequestLimiter,
  deviceLinkRequestIpLimiter,
  validate(createLinkRequestSchema, "body"),
  deviceController.createLinkRequest,
);

router.get("/link-request/pending", deviceController.getPendingRequests);

router
  .route("/link-request/:id")
  .get(
    validate(requestIdParamSchema, "params"),
    deviceController.getLinkRequestStatus,
  )
  .delete(
    validate(requestIdParamSchema, "params"),
    deviceController.cancelLinkRequest,
  );

router.post(
  "/link-request/:id/approve",
  e2eeLinkApproveLimiter,
  validate(requestIdParamSchema, "params"),
  validate(approveLinkRequestSchema, "body"),
  deviceController.approveLinkRequest,
);

router.post(
  "/link-request/:id/deny",
  e2eeLinkApproveLimiter,
  validate(requestIdParamSchema, "params"),
  validate(denyLinkRequestSchema, "body"),
  deviceController.denyLinkRequest,
);

// Trusted devices management
router.get("/", deviceController.getDevices);

router.delete(
  "/:id",
  validate(deviceIdRouteParamSchema, "params"),
  deviceController.deleteDevice,
);

export default router;
