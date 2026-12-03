import { cleanupExpiredStories } from "../services/story.service.js";
import { getStoryCleanupIntervalMs } from "../constants/story.constants.js";

let intervalHandle = null;
let running = false;

export const runStoryCleanupSweep = async () => {
  if (running) return { deletedCount: 0 };
  running = true;
  try {
    return await cleanupExpiredStories();
  } catch (err) {
    console.error("[story-cleanup] Sweep failed:", err?.message || err);
    return { deletedCount: 0 };
  } finally {
    running = false;
  }
};

export const startStoryCleanupJob = () => {
  if (intervalHandle) return;
  const intervalMs = getStoryCleanupIntervalMs();
  intervalHandle = setInterval(() => {
    void runStoryCleanupSweep();
  }, intervalMs);
  if (typeof intervalHandle.unref === "function") {
    intervalHandle.unref();
  }
};

export const stopStoryCleanupJob = () => {
  if (intervalHandle) {
    clearInterval(intervalHandle);
    intervalHandle = null;
  }
};
