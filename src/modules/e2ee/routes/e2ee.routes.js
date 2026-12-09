import express from "express";
import authMiddleware from "../../../middlewares/auth.middleware.js";
import { requireTrustedDevice } from "../../../middlewares/device-trust.middleware.js";
import { validate } from "../../../middlewares/validation/validate.middleware.js";
import {
  e2eeRegisterLimiter,
  e2eeBackupLimiter,
  e2eeResetLimiter,
  e2eePublicKeysLimiter,
  e2eeDeviceRotateLimiter,
  e2eeLinkRequestLimiter,
  e2eeLinkPinLookupLimiter,
  e2eeLinkApproveLimiter,
} from "../../../middlewares/rateLimit/index.js";
import e2eeController from "../controllers/e2ee.controller.js";
import mlsRoutes from "./mls.routes.js";
import {
  registerKeysSchema,
  verifyPublicKeySchema,
  updateBackupSchema,
  resetKeysSchema,
  batchPublicKeysSchema,
  targetUserParamSchema,
  registerDeviceSchema,
  renameDeviceSchema,
  deviceIdParamSchema,
  batchDevicePublicKeysSchema,
  requestDeviceLinkSchema,
  approveDeviceLinkSchema,
  linkSessionIdParamSchema,
  linkingPinParamSchema,
  rotateDeviceSchema,
  beginRecoverySchema,
  completeRecoverySchema,
} from "../validations/e2ee.validation.js";

const router = express.Router();

// Require authentication for all E2EE operations
router.use(authMiddleware);

// Status
router.get("/status", e2eeController.getStatus);

// Key registration (initial)
router.post(
  "/keys",
  e2eeRegisterLimiter,
  validate(registerKeysSchema, "body"),
  e2eeController.registerKeys,
);

// Public key verification
router.post(
  "/verify-public-key",
  validate(verifyPublicKeySchema, "body"),
  e2eeController.verifyPublicKey,
);

// Encrypted backup operations (trusted devices only)
router
  .route("/backup")
  .get(requireTrustedDevice, e2eeBackupLimiter, e2eeController.getBackup)
  .put(
    requireTrustedDevice,
    e2eeBackupLimiter,
    validate(updateBackupSchema, "body"),
    e2eeController.updateBackup,
  );

// Explicit lost-device recovery flow (rate-limited + cryptographic Proof-of-Possession)
router.post(
  "/recovery/begin",
  e2eeBackupLimiter,
  validate(beginRecoverySchema, "body"),
  e2eeController.beginRecovery,
);

router.post(
  "/recovery/complete",
  e2eeBackupLimiter,
  validate(completeRecoverySchema, "body"),
  e2eeController.completeRecovery,
);

// Key reset
router.post(
  "/reset",
  e2eeResetLimiter,
  validate(resetKeysSchema, "body"),
  e2eeController.resetKeys,
);

// Public key lookup (trusted devices only)
router.get(
  "/public-key/:id",
  requireTrustedDevice,
  validate(targetUserParamSchema, "params"),
  e2eeController.getPublicKey,
);

// Batch public keys lookup (trusted devices only)
router.post(
  "/public-keys",
  requireTrustedDevice,
  e2eePublicKeysLimiter,
  validate(batchPublicKeysSchema, "body"),
  e2eeController.getPublicKeysBatch,
);

// Device Registry Routes for Multi-Device E2EE
router
  .route("/devices")
  .get(e2eeController.getDevices)
  .post(
    e2eeRegisterLimiter,
    validate(registerDeviceSchema, "body"),
    e2eeController.registerDevice,
  );

router.post(
  "/devices/heartbeat",
  requireTrustedDevice,
  validate(deviceIdParamSchema, "body"),
  e2eeController.heartbeatDevice,
);

router
  .route("/devices/:deviceId")
  .patch(
    requireTrustedDevice,
    validate(deviceIdParamSchema, "params"),
    validate(renameDeviceSchema, "body"),
    e2eeController.renameDevice,
  )
  .delete(
    requireTrustedDevice,
    validate(deviceIdParamSchema, "params"),
    e2eeController.revokeDevice,
  );

router.post(
  "/devices/rotate",
  requireTrustedDevice,
  e2eeDeviceRotateLimiter,
  validate(rotateDeviceSchema, "body"),
  e2eeController.rotateDeviceKey,
);

router.post(
  "/devices/public-keys",
  requireTrustedDevice,
  e2eePublicKeysLimiter,
  validate(batchDevicePublicKeysSchema, "body"),
  e2eeController.getDevicesPublicKeys,
);

// Device Linking Routes for Automatic Key Sharing Between Trusted Devices
router.post(
  "/devices/link/request",
  e2eeLinkRequestLimiter,
  validate(requestDeviceLinkSchema, "body"),
  e2eeController.requestDeviceLink,
);

router.get(
  "/devices/link/status/:linkSessionId",
  validate(linkSessionIdParamSchema, "params"),
  e2eeController.getDeviceLinkStatus,
);

router.get(
  "/devices/link/pin/:linkingPin",
  requireTrustedDevice,
  e2eeLinkPinLookupLimiter,
  validate(linkingPinParamSchema, "params"),
  e2eeController.lookupPendingLinkSession,
);

router.post(
  "/devices/link/approve",
  requireTrustedDevice,
  e2eeLinkApproveLimiter,
  validate(approveDeviceLinkSchema, "body"),
  e2eeController.approveDeviceLink,
);

router.delete(
  "/devices/link/:linkSessionId",
  validate(linkSessionIdParamSchema, "params"),
  e2eeController.cancelDeviceLink,
);

// RFC 9420 MLS (mls-v3) Relay & KeyPackage Management
router.use("/mls", requireTrustedDevice, mlsRoutes);

export default router;
