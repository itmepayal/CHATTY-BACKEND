import { StatusCodes } from "http-status-codes";
import ApiError from "../../../shared/errors/api-error.js";
import SystemSetting from "./system-setting.model.js";
import {
  ALLOWED_SETTING_KEYS,
  PUBLIC_SETTING_KEYS,
  SETTINGS_CACHE_TTL_MS,
  SETTINGS_DEFAULTS,
} from "./settings.constants.js";
import { recordAuditLog } from "../audit/services/admin-audit.service.js";
import { emitAdminEvent } from "../socket/admin.socket.js";

let cachedSettings = null;
let cachedAt = 0;

export function invalidateSettingsCache() {
  cachedSettings = null;
  cachedAt = 0;
}

export function extractPublicPlatformSettings(settingsDoc) {
  const src = settingsDoc || SETTINGS_DEFAULTS;
  const out = {};
  for (const key of PUBLIC_SETTING_KEYS) {
    out[key] =
      src[key] !== undefined ? src[key] : SETTINGS_DEFAULTS[key] ?? null;
  }
  return out;
}

async function fetchOrInitializeGlobalDoc({ populateActor = false } = {}) {
  const query = SystemSetting.findOneAndUpdate(
    { key: "global" },
    { $setOnInsert: { key: "global" } },
    { new: true, upsert: true, setDefaultsOnInsert: true },
  );
  if (populateActor) {
    query.populate("updatedBy", "fullName email");
  }
  return query.lean();
}

/**
 * Authoritative MongoDB-backed platform settings reader.
 * Uses short-TTL cache for high-volume middleware while always allowing `fresh: true`
 * and `failClosedSecurity: true` for security-critical or capacity-critical checks.
 */
export async function getPlatformSettings({
  fresh = false,
  populateActor = false,
  failClosedSecurity = false,
} = {}) {
  const now = Date.now();
  if (
    !fresh &&
    !populateActor &&
    cachedSettings &&
    now - cachedAt < SETTINGS_CACHE_TTL_MS
  ) {
    return cachedSettings;
  }

  try {
    const doc = await fetchOrInitializeGlobalDoc({ populateActor });
    const normalized = {
      ...SETTINGS_DEFAULTS,
      ...doc,
    };
    if (!populateActor) {
      cachedSettings = normalized;
      cachedAt = now;
    }
    return normalized;
  } catch (err) {
    if (failClosedSecurity) {
      throw new ApiError(
        StatusCodes.SERVICE_UNAVAILABLE,
        "Security configuration store unavailable. Operation denied.",
      );
    }
    if (cachedSettings) {
      return cachedSettings;
    }
    throw err;
  }
}

export async function getPublicPlatformSettings() {
  const settings = await getPlatformSettings();
  return extractPublicPlatformSettings(settings);
}

export async function updatePlatformSettings({
  req = null,
  actor = null,
  patch = {},
  reason = "System settings updated",
  onCallsDisabled = null,
} = {}) {
  const current = await fetchOrInitializeGlobalDoc();
  const previousSnapshot = {};
  const newSnapshot = {};
  const setObj = {
    updatedBy: actor?._id || actor?.id || req?.user?._id || req?.user?.id || null,
  };

  for (const key of ALLOWED_SETTING_KEYS) {
    const val = patch[key];
    if (val === undefined) continue;

    if (key === "defaultAiMonthlyQuota" && val && typeof val === "object") {
      const prevQuota = { ...(current?.defaultAiMonthlyQuota || SETTINGS_DEFAULTS.defaultAiMonthlyQuota) };
      const nextQuota = { ...prevQuota };
      let changed = false;
      for (const [qk, qv] of Object.entries(val)) {
        if (qv !== undefined) {
          setObj[`defaultAiMonthlyQuota.${qk}`] = qv;
          nextQuota[qk] = qv;
          if (prevQuota[qk] !== qv) changed = true;
        }
      }
      if (changed) {
        previousSnapshot[key] = prevQuota;
        newSnapshot[key] = nextQuota;
      }
    } else {
      const normalizedVal =
        key === "maintenanceMessage" && val === ""
          ? SETTINGS_DEFAULTS.maintenanceMessage
          : val;
      setObj[key] = normalizedVal;
      if (current?.[key] !== normalizedVal) {
        previousSnapshot[key] = current?.[key];
        newSnapshot[key] = normalizedVal;
      }
    }
  }

  const callsTurnedOff =
    Boolean(current?.callsEnabled !== false) && patch.callsEnabled === false;

  const updated = await SystemSetting.findOneAndUpdate(
    { key: "global" },
    {
      $set: setObj,
      $inc: { configVersion: 1 },
    },
    { new: true, upsert: true, setDefaultsOnInsert: true },
  )
    .populate("updatedBy", "fullName email")
    .lean();

  invalidateSettingsCache();

  // Fail loudly if audit logging fails so un-audited settings changes cannot silently succeed
  await recordAuditLog({
    req,
    actor: actor || req?.user,
    action: "settings.update",
    targetType: "settings",
    targetId: "global",
    reason,
    previousState: previousSnapshot,
    newState: newSnapshot,
    metadata: {
      updatedKeys: Object.keys(newSnapshot),
      configVersion: updated?.configVersion ?? null,
    },
  });

  let socketIo = null;
  try {
    ({ io: socketIo } = await import("../../../infrastructure/socket/socket.js"));
  } catch {}

  if (callsTurnedOff && typeof onCallsDisabled === "function") {
    await Promise.resolve(onCallsDisabled(socketIo)).catch((err) => {
      console.error("[settings] Call teardown error:", err?.message || err);
    });
  }

  const publicPayload = extractPublicPlatformSettings(updated);

  try {
    emitAdminEvent("admin:global", "admin:settings:updated", {
      updatedKeys: Object.keys(newSnapshot),
      configVersion: updated?.configVersion ?? null,
    });
  } catch {}

  try {
    if (socketIo && typeof socketIo.emit === "function") {
      socketIo.emit("platform:settings:updated", publicPayload);
    }
  } catch {}

  return updated;
}
