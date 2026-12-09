import "../config/env.config.js";
import connectDB from "../infrastructure/database/db.config.js";
import {
  port,
  mongoUri,
  mongoDbName,
} from "../shared/constants/app.constants.js";
import { server, io } from "../infrastructure/socket/socket.js";
import "../app/app.js";
import { startScheduler } from "../modules/messaging/jobs/scheduler.js";
import { startDisappearingSweeper } from "../modules/messaging/jobs/disappearing.js";
import { startLocationExpiryJob } from "../modules/messaging/jobs/location.js";
import { ensureDefaultBadgesSeeded } from "../modules/badges/services/achievement-engine.service.js";
import { ensureDefaultStickerPacksSeeded } from "../modules/stickers/services/sticker-marketplace.service.js";
import { ensureDefaultGiftsSeeded } from "../modules/gifts/services/gift-catalog.service.js";
import { startPlatformSettingsScheduler } from "../modules/admin/settings/settings-scheduler.service.js";
import { startBroadcastScheduler } from "../modules/notifications/services/broadcast-scheduler.service.js";
import {
  startPushOutboxWorker,
  stopPushOutboxWorker,
} from "../modules/notifications/services/push-outbox.service.js";
import { startTaskReminderScheduler, stopTaskReminderScheduler } from "../modules/ai/services/task-reminder-scheduler.service.js";
import { startReminderScheduler, stopReminderScheduler } from "../modules/ai/services/reminder-scheduler.service.js";
import { validateEmailConfigOnStartup } from "../infrastructure/email/email-service.js";
import { startHealthSampler } from "../modules/admin/system/system-health.service.js";
import {
  reconcileStaleCallsOnStartup,
  startCallLifecycleSweeper,
  stopCallLifecycleSweeper,
} from "../modules/calling/services/call-lifecycle.service.js";
import {
  startStoryCleanupJob,
  stopStoryCleanupJob,
} from "../modules/stories/jobs/story-cleanup.job.js";
import {
  startDeviceLinkExpiryJob,
  stopDeviceLinkExpiryJob,
} from "../modules/e2ee/jobs/device-link-expiry.job.js";

process.on("unhandledRejection", (reason) => {
  console.error("[Process] Unhandled Promise Rejection:", reason);
});

process.on("uncaughtException", (error) => {
  console.error("[Process] Uncaught Exception:", error);
  if (!server.listening) {
    process.exit(1);
  }
});

export const startServer = async () => {
  try {
    console.log(
      "[Startup] HF_TOKEN loaded:",
      Boolean(process.env.HF_TOKEN?.trim()),
      "length:",
      process.env.HF_TOKEN?.trim()?.length || 0,
    );
    validateEmailConfigOnStartup();
    await connectDB(mongoUri, mongoDbName);
    console.log("MongoDB connected");

    startPlatformSettingsScheduler().catch((err) =>
      console.error("[Bootstrap] Platform settings scheduler error:", err?.message || err),
    );
    startBroadcastScheduler().catch((err) =>
      console.error("[Bootstrap] Broadcast scheduler error:", err?.message || err),
    );
    startPushOutboxWorker().catch((err) =>
      console.error("[Bootstrap] Push outbox worker error:", err?.message || err),
    );
    startTaskReminderScheduler().catch((err) =>
      console.error("[Bootstrap] Task reminder scheduler error:", err?.message || err),
    );
    startReminderScheduler().catch((err) =>
      console.error("[Bootstrap] Reminder scheduler error:", err?.message || err),
    );

    ensureDefaultBadgesSeeded().catch((err) =>
      console.error("[Bootstrap] Badges seed error:", err?.message || err),
    );
    ensureDefaultStickerPacksSeeded().catch((err) =>
      console.error("[Bootstrap] Sticker packs seed error:", err?.message || err),
    );
    ensureDefaultGiftsSeeded().catch((err) =>
      console.error("[Bootstrap] Gifts seed error:", err?.message || err),
    );

    startScheduler();
    startDisappearingSweeper();
    startLocationExpiryJob(io);
    startStoryCleanupJob();
    startDeviceLinkExpiryJob();
    startHealthSampler();
    reconcileStaleCallsOnStartup()
      .catch((err) =>
        console.error("[Bootstrap] Call reconciliation error:", err?.message || err),
      )
      .finally(() => {
        startCallLifecycleSweeper(io);
      });

    const stopWorkersOnShutdown = () => {
      stopStoryCleanupJob();
      stopDeviceLinkExpiryJob();
      stopCallLifecycleSweeper();
      stopTaskReminderScheduler();
      stopReminderScheduler();
      stopPushOutboxWorker();
    };
    process.once("SIGTERM", stopWorkersOnShutdown);
    process.once("SIGINT", stopWorkersOnShutdown);

    const listenPort = port || process.env.PORT || 5000;
    server.listen(listenPort, "0.0.0.0", () => {
      console.log(`Server listening on port ${listenPort}`);
      if (process.env.NODE_ENV !== "production") {
        console.log(`Local API: http://localhost:${listenPort}/api/v1`);
        console.log(
          `Swagger Docs API: http://localhost:${listenPort}/api-docs`,
        );
      }
    });
  } catch (error) {
    console.error("Failed to start server:", error.message);
    process.exit(1);
  }
};

export default startServer;
