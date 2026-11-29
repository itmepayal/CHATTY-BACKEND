import { Router } from "express";
import groupCallController from "../controllers/groupcall.controller.js";
import authMiddleware from "../../../middlewares/auth.middleware.js";
import {
  validateCallHistoryQuery,
  validateGroupIdParam,
} from "../validations/call.validation.js";
import { requireCallsEnabled } from "../../../middlewares/feature-flags.middleware.js";

const router = Router();

router.use(authMiddleware, requireCallsEnabled);

router.get(
  "/history",
  validateCallHistoryQuery,
  groupCallController.getMyGroupCalls,
);

router.get(
  "/group/:id",
  validateGroupIdParam,
  validateCallHistoryQuery,
  groupCallController.getGroupCallHistory,
);

export default router;
