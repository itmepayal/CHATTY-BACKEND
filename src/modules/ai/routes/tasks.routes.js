import { Router } from "express";
import aiController from "../controllers/ai.controller.js";
import authMiddleware from "../../../middlewares/auth.middleware.js";
import { toolsLimiter } from "../../../middlewares/rateLimit/index.js";

const router = Router();
router.use(authMiddleware, toolsLimiter);
router.get("/", aiController.getUserTasks);
router.post("/", aiController.createUserTask);
router.patch("/:id", aiController.updateUserTask);
router.delete("/:id", aiController.deleteUserTask);

export default router;
