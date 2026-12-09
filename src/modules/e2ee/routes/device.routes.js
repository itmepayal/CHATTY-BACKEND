import express from "express";
import authMiddleware from "../../../middlewares/auth.middleware.js";
import { requireTrustedDevice } from "../../../middlewares/device-trust.middleware.js";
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
  completeLinkRequestSchema,
  deviceChallengeSchema,
  verifyPossessionSchema,
  deviceIdRouteParamSchema,
} from "../validations/device.validation.js";

const router = express.Router();

router.use(authMiddleware);

// Cryptographic Proof-of-Possession endpoints for re-authenticating known trusted devices or completing links
router.post(
  "/challenge",
  e2eeLinkRequestLimiter,
  validate(deviceChallengeSchema, "body"),
  deviceController.issueChallenge,
);

router.post(
  "/verify-possession",
  e2eeLinkApproveLimiter,
  validate(verifyPossessionSchema, "body"),
  deviceController.verifyPossession,
);

// Device linking request flow (passwordless, zero-knowledge)
router.post(
  "/link-request",
  e2eeLinkRequestLimiter,
  deviceLinkRequestIpLimiter,
  validate(createLinkRequestSchema, "body"),
  deviceController.createLinkRequest,
);

router.get(
  "/link-request/pending",
  requireTrustedDevice,
  deviceController.getPendingRequests,
);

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
  "/link-request/:id/complete",
  e2eeLinkApproveLimiter,
  validate(requestIdParamSchema, "params"),
  validate(completeLinkRequestSchema, "body"),
  deviceController.completeLinkRequest,
);

router.post(
  "/link-request/:id/approve",
  requireTrustedDevice,
  e2eeLinkApproveLimiter,
  validate(requestIdParamSchema, "params"),
  validate(approveLinkRequestSchema, "body"),
  deviceController.approveLinkRequest,
);

router.post(
  "/link-request/:id/deny",
  requireTrustedDevice,
  e2eeLinkApproveLimiter,
  validate(requestIdParamSchema, "params"),
  validate(denyLinkRequestSchema, "body"),
  deviceController.denyLinkRequest,
);

// Trusted devices management
router.get("/", deviceController.getDevices);

router.delete(
  "/:id",
  requireTrustedDevice,
  validate(deviceIdRouteParamSchema, "params"),
  deviceController.deleteDevice,
);

export default router;
