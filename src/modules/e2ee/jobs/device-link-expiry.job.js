import mongoose from "mongoose";
import { expireStaleRequests } from "../services/device-link.service.js";

const DEFAULT_SWEEP_INTERVAL_MS = 30_000;

let sweepTimer = null;
let sweepInFlight = false;

export const runDeviceLinkExpirySweep = async () => {
  if (mongoose.connection.readyState !== 1 || sweepInFlight) return 0;
  sweepInFlight = true;
  try {
    return await expireStaleRequests(new Date());
  } catch (err) {
    console.warn("[device-link-expiry] sweep error:", err?.message || err);
    return 0;
  } finally {
    sweepInFlight = false;
  }
};

export const startDeviceLinkExpiryJob = (
  intervalMs = DEFAULT_SWEEP_INTERVAL_MS,
) => {
  if (sweepTimer) return;
  sweepTimer = setInterval(() => {
    void runDeviceLinkExpirySweep();
  }, Math.max(5_000, Number(intervalMs) || DEFAULT_SWEEP_INTERVAL_MS));
  if (typeof sweepTimer.unref === "function") {
    sweepTimer.unref();
  }
};

export const stopDeviceLinkExpiryJob = () => {
  if (sweepTimer) {
    clearInterval(sweepTimer);
    sweepTimer = null;
  }
};

export default {
  runDeviceLinkExpirySweep,
  startDeviceLinkExpiryJob,
  stopDeviceLinkExpiryJob,
};
