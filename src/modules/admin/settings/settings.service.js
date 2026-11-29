import { StatusCodes } from "http-status-codes";
import ApiError from "../../../shared/errors/api-error.js";
import SystemSetting from "./system-setting.model.js";
import {
  ALLOWED_SETTING_KEYS,
  PUBLIC_SETTING_KEYS,
  SCHEDULE_MAX_MS,
  SETTINGS_CACHE_TTL_MS,
  SETTINGS_DEFAULTS,
} from "./settings.constants.js";
import { recordAuditLog } from "../audit/services/admin-audit.service.js";
import { emitAdminEvent } from "../socket/admin.socket.js";

const SCHEDULE_DATE_KEYS = new Set(["maintenanceEndAt", "registrationReopenAt"]);

function toIsoOrNull(val) {
  if (!val) return null;
  const date = val instanceof Date ? val : new Date(val);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function getTimeOrNull(val) {
  if (!val) return null;
  const date = val instanceof Date ? val : new Date(val);
  const ms = date.getTime();
  return Number.isNaN(ms) ? null : ms;
}

let cachedSettings = null;
let cachedAt = 0;

export function invalidateSettingsCache() {
  cachedSettings = null;
  cachedAt = 0;
}

export const LEGACY_UNSET_FIELDS = Object.freeze({ maintenanceEstimatedReturn: "" });

export async function migrateLegacyPlatformSettings() {
  const res = await SystemSetting.collection.updateMany(
    { key: "global" },
    { $unset: LEGACY_UNSET_FIELDS },
  );
  if (res?.modifiedCount > 0) {
    invalidateSettingsCache();
  }
  return res;
}

export function extractPublicPlatformSettings(settingsDoc) {
  const src = settingsDoc || SETTINGS_DEFAULTS;
  const out = {};
  for (const key of PUBLIC_SETTING_KEYS) {
    out[key] =
      src[key] !== undefined ? src[key] : SETTINGS_DEFAULTS[key] ?? null;
  }
  out.maintenanceEndAt = toIsoOrNull(out.maintenanceEndAt);
  out.registrationReopenAt = toIsoOrNull(out.registrationReopenAt);
  out.version = out.configVersion;
  out.maintenance = {
    enabled: Boolean(out.maintenanceMode),
    message: out.maintenanceMessage,
    endAt: out.maintenanceEndAt,
  };
  out.registration = {
    open: out.registrationEnabled !== false,
    reopenAt: out.registrationReopenAt,
  };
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
  const settings = await getPlatformSettings({ fresh: true });
  return extractPublicPlatformSettings(settings);
}

export async function emitPlatformSettingsEvents({
  updated,
  updatedKeys = [],
  maintenanceTurnedOn = false,
  callsTurnedOff = false,
  onCallsDisabled = null,
} = {}) {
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
      updatedKeys,
      configVersion: updated?.configVersion ?? null,
    });
  } catch {}

  try {
    if (socketIo && typeof socketIo.emit === "function") {
      socketIo.emit("platform:settings_updated", publicPayload);
      socketIo.emit("platform:settings:updated", publicPayload);
      socketIo.emit("platform:public-settings-updated", publicPayload);
      if (maintenanceTurnedOn) {
        const disconnectTimer = setTimeout(() => {
          try {
            // Disconnect only non-admin "/" sockets without closing underlying transport
            for (const [, sock] of socketIo.of("/").sockets) {
              if (sock.data?.isAdmin !== true) {
                sock.disconnect(false);
              }
            }
          } catch {}
        }, 150);
        if (typeof disconnectTimer.unref === "function") disconnectTimer.unref();
      }
    }
  } catch {}
}

function normalizeSchedulePatchDate(key, rawValue) {
  if (rawValue === null || rawValue === "") return null;
  const parsed = rawValue instanceof Date ? new Date(rawValue.getTime()) : new Date(rawValue);
  const ms = parsed.getTime();
  if (Number.isNaN(ms)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, `${key} must be a valid ISO date.`);
  }
  const now = Date.now();
  if (ms <= now) {
    throw new ApiError(StatusCodes.BAD_REQUEST, `${key} must be in the future.`);
  }
  if (ms > now + SCHEDULE_MAX_MS) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      `${key} cannot be more than 30 days in the future.`,
    );
  }
  return parsed;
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
    } else if (SCHEDULE_DATE_KEYS.has(key)) {
      const normalizedDate = normalizeSchedulePatchDate(key, val);
      setObj[key] = normalizedDate;
      if (getTimeOrNull(current?.[key]) !== getTimeOrNull(normalizedDate)) {
        previousSnapshot[key] = toIsoOrNull(current?.[key]);
        newSnapshot[key] = toIsoOrNull(normalizedDate);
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

  const nextRegistrationEnabled =
    setObj.registrationEnabled !== undefined
      ? Boolean(setObj.registrationEnabled)
      : current?.registrationEnabled !== false;
  const nextMaintenanceMode =
    setObj.maintenanceMode !== undefined
      ? Boolean(setObj.maintenanceMode)
      : Boolean(current?.maintenanceMode);

  // Reject explicit non-null schedule timestamps that contradict the resulting toggle state.
  if (
    nextRegistrationEnabled === true &&
    patch.registrationReopenAt !== undefined &&
    setObj.registrationReopenAt !== null
  ) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      "registrationReopenAt can only be set when public user registration is disabled.",
    );
  }
  if (
    nextMaintenanceMode === false &&
    patch.maintenanceEndAt !== undefined &&
    setObj.maintenanceEndAt !== null
  ) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      "maintenanceEndAt can only be set when maintenance mode is active.",
    );
  }

  // Clear orphaned schedules automatically when an admin manually reopens or ends maintenance.
  if (nextRegistrationEnabled === true && current?.registrationReopenAt != null) {
    setObj.registrationReopenAt = null;
    previousSnapshot.registrationReopenAt = toIsoOrNull(current.registrationReopenAt);
    newSnapshot.registrationReopenAt = null;
  }
  if (nextMaintenanceMode === false && current?.maintenanceEndAt != null) {
    setObj.maintenanceEndAt = null;
    previousSnapshot.maintenanceEndAt = toIsoOrNull(current.maintenanceEndAt);
    newSnapshot.maintenanceEndAt = null;
  }

  const expectedVersionRaw = patch.configVersion ?? patch.version;
  const expectedVersion =
    typeof expectedVersionRaw === "number" && Number.isInteger(expectedVersionRaw)
      ? expectedVersionRaw
      : null;

  if (expectedVersion !== null && (current?.configVersion ?? 1) !== expectedVersion) {
    throw new ApiError(
      StatusCodes.CONFLICT,
      "Settings were modified by another administrator. Please refresh and try again.",
      "VERSION_CONFLICT",
    );
  }

  const maintenanceTurnedOn =
    !current?.maintenanceMode && patch.maintenanceMode === true;
  const callsTurnedOff =
    Boolean(current?.callsEnabled !== false) && patch.callsEnabled === false;

  const filter =
    expectedVersion !== null
      ? { key: "global", configVersion: expectedVersion }
      : { key: "global" };

  let updated;
  try {
    updated = await SystemSetting.findOneAndUpdate(
      filter,
      {
        $set: setObj,
        $inc: { configVersion: 1 },
      },
      {
        new: true,
        upsert: expectedVersion === null,
        setDefaultsOnInsert: true,
      },
    )
      .populate("updatedBy", "fullName email")
      .lean();
  } catch (err) {
    if (err?.code === 11000 && expectedVersion !== null) {
      throw new ApiError(
        StatusCodes.CONFLICT,
        "Settings were modified by another administrator. Please refresh and try again.",
        "VERSION_CONFLICT",
      );
    }
    throw err;
  }

  if (!updated && expectedVersion !== null) {
    throw new ApiError(
      StatusCodes.CONFLICT,
      "Settings were modified by another administrator. Please refresh and try again.",
      "VERSION_CONFLICT",
    );
  }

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

  if (Object.prototype.hasOwnProperty.call(newSnapshot, "requireAdmin2FA")) {
    const { recordSecurityEvent } = await import(
      "../security/services/security-event.service.js"
    );
    await recordSecurityEvent({
      req,
      actor: actor || req?.user,
      type: "admin_policy_changed",
      severity: "high",
      targetId: "global",
      targetType: "settings",
      details: {
        settingKey: "requireAdmin2FA",
        previousValue: Boolean(previousSnapshot.requireAdmin2FA),
        newValue: Boolean(newSnapshot.requireAdmin2FA),
        reason,
      },
    }).catch(() => {});
  }

  await emitPlatformSettingsEvents({
    updated,
    updatedKeys: Object.keys(newSnapshot),
    maintenanceTurnedOn,
    callsTurnedOff,
    onCallsDisabled,
  });

  try {
    const { armPlatformSettingsScheduler } = await import(
      "./settings-scheduler.service.js"
    );
    armPlatformSettingsScheduler(updated);
  } catch (err) {
    console.error("[settings] Scheduler arm error:", err?.message || err);
  }

  return updated;
}
