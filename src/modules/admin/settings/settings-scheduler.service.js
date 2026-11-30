import mongoose from "mongoose";
import SystemSetting from "./system-setting.model.js";
import {
  SCHEDULER_MAX_TIMEOUT_MS,
  SCHEDULER_POLL_INTERVAL_MS,
} from "./settings.constants.js";
import { recordAuditLog } from "../audit/services/admin-audit.service.js";
import {
  emitPlatformSettingsEvents,
  getPlatformSettings,
  invalidateSettingsCache,
  migrateLegacyPlatformSettings,
} from "./settings.service.js";

let nextTriggerTimer = null;
let pollIntervalTimer = null;
let tickInFlight = null;
let schedulerEpoch = 0;

function clearNextTriggerTimer() {
  if (nextTriggerTimer) {
    clearTimeout(nextTriggerTimer);
    nextTriggerTimer = null;
  }
}

export function stopPlatformSettingsScheduler() {
  schedulerEpoch += 1;
  clearNextTriggerTimer();
  if (pollIntervalTimer) {
    clearInterval(pollIntervalTimer);
    pollIntervalTimer = null;
  }
}

function getNextScheduledTimestamp(settingsDoc) {
  if (!settingsDoc) return null;
  const candidates = [];

  if (settingsDoc.registrationEnabled === false && settingsDoc.registrationReopenAt) {
    const reopenMs = new Date(settingsDoc.registrationReopenAt).getTime();
    if (Number.isFinite(reopenMs)) {
      candidates.push(reopenMs);
    }
  }

  if (settingsDoc.maintenanceMode === true && settingsDoc.maintenanceEndAt) {
    const endMs = new Date(settingsDoc.maintenanceEndAt).getTime();
    if (Number.isFinite(endMs)) {
      candidates.push(endMs);
    }
  }

  if (candidates.length === 0) return null;
  return Math.min(...candidates);
}

export function armPlatformSettingsScheduler(settingsDoc) {
  clearNextTriggerTimer();
  const nextMs = getNextScheduledTimestamp(settingsDoc);
  if (nextMs === null) {
    return { armed: false, nextRunAt: null, delayMs: null };
  }

  const rawDelay = nextMs - Date.now();
  const delayMs = Math.max(10, Math.min(rawDelay, SCHEDULER_MAX_TIMEOUT_MS));
  const currentEpoch = schedulerEpoch;

  nextTriggerTimer = setTimeout(() => {
    if (schedulerEpoch !== currentEpoch) return;
    void runSchedulerTick();
  }, delayMs);

  if (typeof nextTriggerTimer.unref === "function") {
    nextTriggerTimer.unref();
  }

  return {
    armed: true,
    nextRunAt: new Date(nextMs),
    delayMs,
  };
}

export async function reconcileDuePlatformSchedules({ now = new Date() } = {}) {
  const effectiveNow = now instanceof Date ? now : new Date(now);
  if (mongoose.connection.readyState !== 1) {
    return { registrationReopened: false, maintenanceEnded: false, updatedDoc: null };
  }

  const epochAtStart = schedulerEpoch;
  let registrationReopened = false;
  let maintenanceEnded = false;
  let latestDoc = null;

  const reopenedDoc = await SystemSetting.findOneAndUpdate(
    {
      key: "global",
      registrationEnabled: false,
      registrationReopenAt: { $ne: null, $lte: effectiveNow },
    },
    {
      $set: {
        registrationEnabled: true,
        registrationReopenAt: null,
      },
      $inc: { configVersion: 1 },
    },
    { new: true },
  )
    .populate("updatedBy", "fullName email")
    .lean();

  if (reopenedDoc) {
    registrationReopened = true;
    latestDoc = reopenedDoc;
    invalidateSettingsCache();

    await recordAuditLog({
      actorLabel: "system (scheduled)",
      action: "settings.update",
      targetType: "settings",
      targetId: "global",
      reason: "Scheduled registration reopen executed automatically",
      previousState: { registrationEnabled: false },
      newState: { registrationEnabled: true, registrationReopenAt: null },
      metadata: {
        scheduled: true,
        updatedKeys: ["registrationEnabled", "registrationReopenAt"],
        configVersion: reopenedDoc.configVersion ?? null,
      },
    });

    await emitPlatformSettingsEvents({
      updated: reopenedDoc,
      updatedKeys: ["registrationEnabled", "registrationReopenAt"],
    });
  }

  const maintenanceEndedDoc = await SystemSetting.findOneAndUpdate(
    {
      key: "global",
      maintenanceMode: true,
      maintenanceEndAt: { $ne: null, $lte: effectiveNow },
    },
    {
      $set: {
        maintenanceMode: false,
        maintenanceEndAt: null,
      },
      $inc: { configVersion: 1 },
    },
    { new: true },
  )
    .populate("updatedBy", "fullName email")
    .lean();

  if (maintenanceEndedDoc) {
    maintenanceEnded = true;
    latestDoc = maintenanceEndedDoc;
    invalidateSettingsCache();

    await recordAuditLog({
      actorLabel: "system (scheduled)",
      action: "settings.update",
      targetType: "settings",
      targetId: "global",
      reason: "Scheduled maintenance end executed automatically",
      previousState: { maintenanceMode: true },
      newState: { maintenanceMode: false, maintenanceEndAt: null },
      metadata: {
        scheduled: true,
        updatedKeys: ["maintenanceMode", "maintenanceEndAt"],
        configVersion: maintenanceEndedDoc.configVersion ?? null,
      },
    });

    await emitPlatformSettingsEvents({
      updated: maintenanceEndedDoc,
      updatedKeys: ["maintenanceMode", "maintenanceEndAt"],
    });
  }

  if (!latestDoc) {
    latestDoc = await SystemSetting.findOne({ key: "global" }).lean();
  }

  if (schedulerEpoch === epochAtStart && mongoose.connection.readyState === 1) {
    armPlatformSettingsScheduler(latestDoc);
  }

  return {
    registrationReopened,
    maintenanceEnded,
    updatedDoc: latestDoc,
  };
}

async function runSchedulerTick() {
  if (tickInFlight) return tickInFlight;
  tickInFlight = reconcileDuePlatformSchedules()
    .catch((err) => {
      console.error("[PlatformSettingsScheduler] Tick error:", err?.message || err);
    })
    .finally(() => {
      tickInFlight = null;
    });
  return tickInFlight;
}

export async function startPlatformSettingsScheduler() {
  stopPlatformSettingsScheduler();
  const epochAtStart = schedulerEpoch;

  await migrateLegacyPlatformSettings().catch((err) => {
    console.error("[PlatformSettingsScheduler] Legacy cleanup error:", err?.message || err);
  });
  await getPlatformSettings({ fresh: true });
  const result = await reconcileDuePlatformSchedules();

  if (schedulerEpoch === epochAtStart) {
    pollIntervalTimer = setInterval(() => {
      void runSchedulerTick();
    }, SCHEDULER_POLL_INTERVAL_MS);

    if (typeof pollIntervalTimer.unref === "function") {
      pollIntervalTimer.unref();
    }
  }

  return result;
}
