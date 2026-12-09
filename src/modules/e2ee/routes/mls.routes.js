import express from "express";
import { validate } from "../../../middlewares/validation/validate.middleware.js";
import {
  e2eeKeyPackagesLimiter,
  e2eeMlsRelayLimiter,
  e2eePublicKeysLimiter,
} from "../../../middlewares/rateLimit/index.js";
import mlsController from "../controllers/mls.controller.js";
import {
  ackWelcomeBodySchema,
  ackWelcomeParamsSchema,
  claimKeyPackagesSchema,
  conversationParamsSchema,
  initMlsConversationSchema,
  keyPackageCountQuerySchema,
  mlsGroupIdParamSchema,
  mlsSyncQuerySchema,
  relayMlsMessageSchema,
  uploadKeyPackagesSchema,
} from "../validations/mls.validation.js";

const router = express.Router();

// Capabilities & status
router.get("/status", mlsController.getMlsStatus);

// Public RFC 9420 KeyPackage publication & atomic claim
router.post(
  "/key-packages",
  e2eeKeyPackagesLimiter,
  validate(uploadKeyPackagesSchema, "body"),
  mlsController.uploadKeyPackages,
);

router.get(
  "/key-packages/count",
  e2eeKeyPackagesLimiter,
  validate(keyPackageCountQuerySchema, "query"),
  mlsController.getKeyPackageCount,
);

router.post(
  "/key-packages/claim",
  e2eePublicKeysLimiter,
  validate(claimKeyPackagesSchema, "body"),
  mlsController.claimKeyPackages,
);

// MLS conversation initialization & state inspection
router.post(
  "/conversations/init",
  e2eeMlsRelayLimiter,
  validate(initMlsConversationSchema, "body"),
  mlsController.initMlsConversation,
);

router.get(
  "/conversations/:mlsGroupId/sync",
  e2eeMlsRelayLimiter,
  validate(mlsGroupIdParamSchema, "params"),
  validate(mlsSyncQuerySchema, "query"),
  mlsController.syncConversationEvents,
);

router.get(
  "/conversations/:conversationType/:conversationId",
  validate(conversationParamsSchema, "params"),
  mlsController.getMlsConversationState,
);

// MLS Proposal / Commit (+ Welcome) / Application ciphertext relay
router.post(
  "/messages/relay",
  e2eeMlsRelayLimiter,
  validate(relayMlsMessageSchema, "body"),
  mlsController.relayMlsMessage,
);

// Pending Welcome retrieval & acknowledgement
router.get(
  "/welcomes",
  e2eeMlsRelayLimiter,
  validate(keyPackageCountQuerySchema, "query"),
  mlsController.listPendingWelcomes,
);

router.post(
  "/welcomes/:welcomeId/ack",
  e2eeMlsRelayLimiter,
  validate(ackWelcomeParamsSchema, "params"),
  validate(ackWelcomeBodySchema, "body"),
  mlsController.ackWelcome,
);

export default router;
