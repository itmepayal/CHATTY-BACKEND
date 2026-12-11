import { StatusCodes } from "http-status-codes";
import mongoose from "mongoose";
import * as userRepository from "../repositories/user.repository.js";
import * as groupRepository from "../../groups/repositories/group.repository.js";
import Contact from "../../contacts/models/contact.model.js";
import ApiError from "../../../shared/errors/api-error.js";
import { assertBooleanFields } from "../../../shared/utils/validators.js";
import {
  PRIVACY_FIELDS,
  PRIVACY_BOOL_FIELDS,
  PRIVACY_VIS_FIELDS,
  PRIVACY_ARRAY_FIELDS,
  PRIVACY_MISC_FIELDS,
  CHAT_PREF_FIELDS,
  APPEARANCE_ENUMS,
  APPEARANCE_BOOL_FIELDS,
  CANONICAL_APPEARANCE_KEYS,
  APPEARANCE_DB_KEY,
  VIS,
  ONLINE_VIS,
  STATUS_VIS,
  PRIVACY_PROJECTION_FIELDS as PRIVACY_SELECT,
} from "../../privacy/constants/privacy.constants.js";
import { io, refreshPrivacy } from "../../../infrastructure/socket/socket.js";
import {
  verifyUnlockToken,
  verifyPinHash,
} from "../utils/lock-token.util.js";
import { trackActivity } from "../../badges/services/achievement-engine.service.js";

const MAX_LOCKED_CHATS = 100;

const toStrList = (arr) => (Array.isArray(arr) ? arr.map(String) : []);

const findDeviceLockEntry = (u, deviceId) => {
  if (!deviceId || !Array.isArray(u?.deviceAppLocks)) return null;
  return u.deviceAppLocks.find((d) => d?.deviceId === String(deviceId)) || null;
};

const formatPrivacy = (u, deviceId = null) => {
  const onlineStatusVisibility =
    u.onlineStatusVisibility ??
    (u.showOnlineStatus === false ? "nobody" : "everyone");
  const deviceEntry = findDeviceLockEntry(u, deviceId);
  const appLockEnabled = Boolean(deviceEntry?.enabled && deviceEntry?.pinHash);
  const chatLockEnabled = Boolean(u.chatLockPinHash);
  return {
    showOnlineStatus: onlineStatusVisibility !== "nobody",
    readReceipts: u.readReceipts !== false,
    typingIndicator: u.typingIndicator !== false,
    silenceUnknownCallers: Boolean(u.silenceUnknownCallers),
    appLockEnabled,
    appLockTimeout: deviceEntry?.timeout || "immediately",
    chatLockEnabled,
    lastSeenVisibility: u.lastSeenVisibility ?? "everyone",
    onlineStatusVisibility,
    profilePhotoVisibility: u.profilePhotoVisibility ?? "everyone",
    aboutVisibility: u.aboutVisibility ?? "everyone",
    statusVisibility: u.statusVisibility ?? "contacts",
    groupAddPermission: u.groupAddPermission ?? "everyone",
    badgeVisibility: u.badgeVisibility || "public",
    version: Number(u.privacyVersion || 1),
    updatedAt: u.privacyUpdatedAt
      ? new Date(u.privacyUpdatedAt).toISOString()
      : new Date().toISOString(),
    lastSeenExceptions: toStrList(u.lastSeenExceptions),
    profilePhotoExceptions: toStrList(u.profilePhotoExceptions),
    aboutExceptions: toStrList(u.aboutExceptions),
    statusExceptions: toStrList(u.statusExceptions),
    statusIncluded: toStrList(u.statusIncluded),
    groupAddExceptions: toStrList(u.groupAddExceptions),
    lockedChats: toStrList(u.lockedChats),
  };
};

export const getPrivacy = async (userId, deviceId = null) => {
  const user = await userRepository
    .findById(userId)
    .select(PRIVACY_SELECT + " +appLockPinHash +chatLockPinHash +deviceAppLocks");
  if (!user) {
    throw new ApiError(StatusCodes.NOT_FOUND, "User not found.");
  }
  return formatPrivacy(user, deviceId);
};

export const setPrivacy = async (userId, body = {}, options = {}) => {
  const existingUser = await userRepository
    .findById(userId)
    .select(
      "+appLockPinHash +chatLockPinHash +password +lockEpoch +chatLockEpoch +deviceAppLocks lockedChats appLockEnabled aboutVisibility aboutExceptions",
    );
  if (!existingUser) {
    throw new ApiError(StatusCodes.NOT_FOUND, "User not found.");
  }

  const rawDeviceId =
    options.deviceId ??
    options.req?.deviceId ??
    options.req?.header?.("X-Device-Id") ??
    options.req?.header?.("x-device-id") ??
    body.deviceId ??
    null;
  const deviceId =
    typeof rawDeviceId === "string" && rawDeviceId.trim()
      ? rawDeviceId.trim()
      : null;
  const existingDeviceEntry = findDeviceLockEntry(existingUser, deviceId);

  const $set = {};
  const unknown = [];

  for (const [rawKey, val] of Object.entries(body)) {
    const key =
      rawKey === "whoCanAddMeToGroups" ? "groupAddPermission" : rawKey;

    if (PRIVACY_BOOL_FIELDS.includes(key)) {
      if (typeof val !== "boolean") {
        throw new ApiError(
          StatusCodes.BAD_REQUEST,
          `"${key}" must be a boolean.`,
        );
      }
      $set[key] = val;
    } else if (PRIVACY_VIS_FIELDS.includes(key)) {
      const allowed =
        key === "onlineStatusVisibility"
          ? ONLINE_VIS
          : key === "statusVisibility"
            ? STATUS_VIS
            : VIS;
      if (!allowed.includes(val)) {
        throw new ApiError(
          StatusCodes.BAD_REQUEST,
          `Invalid value for "${key}". Allowed: ${allowed.join(", ")}`,
        );
      }
      $set[key] = val;
    } else if (PRIVACY_ARRAY_FIELDS.includes(key)) {
      if (!Array.isArray(val)) {
        throw new ApiError(
          StatusCodes.BAD_REQUEST,
          `"${key}" must be an array of IDs.`,
        );
      }
      const rawIds = [...new Set(val.map(String))];
      if (key === "lockedChats") {
        if (rawIds.length > MAX_LOCKED_CHATS) {
          throw new ApiError(
            StatusCodes.BAD_REQUEST,
            `Cannot lock more than ${MAX_LOCKED_CHATS} chats.`,
          );
        }
        const validatedIds = [];
        for (const cid of rawIds) {
          if (!mongoose.Types.ObjectId.isValid(cid)) {
            throw new ApiError(
              StatusCodes.BAD_REQUEST,
              `Invalid conversation ID: ${cid}`,
            );
          }

          // Check if it is a group and verify the user is an active member
          const group = await groupRepository.findOne({
            _id: cid,
            "members.userId": userId,
          });
          if (group) {
            validatedIds.push(cid);
            continue;
          }

          // Otherwise check if it is a valid existing user
          const otherUser = await userRepository.findById(cid).select("_id");
          if (otherUser) {
            validatedIds.push(cid);
            continue;
          }

          throw new ApiError(
            StatusCodes.BAD_REQUEST,
            `Invalid conversation or group: ${cid}`,
          );
        }
        $set[key] = validatedIds;
      } else {
        if (
          key === "statusExceptions" ||
          key === "statusIncluded"
        ) {
          const invalidId = rawIds.find(
            (id) =>
              !mongoose.Types.ObjectId.isValid(id) ||
              String(new mongoose.Types.ObjectId(id)) !== id ||
              id === String(userId),
          );
          if (invalidId) {
            throw new ApiError(
              StatusCodes.BAD_REQUEST,
              `Invalid contact ID in "${key}".`,
            );
          }
          if (rawIds.length) {
            const eligibleContacts = await Contact.find({
              ownerId: userId,
              contactId: { $in: rawIds },
            }).distinct("contactId");
            const eligibleIds = new Set(eligibleContacts.map(String));
            if (rawIds.some((id) => !eligibleIds.has(id))) {
              throw new ApiError(
                StatusCodes.BAD_REQUEST,
                `Every ID in "${key}" must be one of your contacts.`,
              );
            }
          }
        }
        $set[key] = rawIds;
      }
    } else if (key === "badgeVisibility") {
      if (!["public", "contacts", "private"].includes(val)) {
        throw new ApiError(
          StatusCodes.BAD_REQUEST,
          'Invalid badgeVisibility. Allowed: public, contacts, private.',
        );
      }
      $set.badgeVisibility = val;
    } else if (key === "appLockTimeout") {
      const timeouts = ["immediately", "30s", "1m", "5m", "15m", "1h"];
      if (!timeouts.includes(val)) {
        throw new ApiError(
          StatusCodes.BAD_REQUEST,
          `Invalid appLockTimeout. Allowed: ${timeouts.join(", ")}`,
        );
      }
      $set[key] = val;
    } else if (key === "appLockPinHash") {
      if (val !== null) {
        throw new ApiError(
          StatusCodes.BAD_REQUEST,
          "Direct update of appLockPinHash is not permitted.",
        );
      }
      $set[key] = null;
    } else if (
      key === "pin" ||
      key === "currentPin" ||
      key === "password" ||
      key === "accountPassword" ||
      key === "unlockToken" ||
      key === "deviceId" ||
      key === "platform"
    ) {
      // Step-up authentication or device context metadata carried in body
      continue;
    } else {
      unknown.push(rawKey);
    }
  }

  if (unknown.length) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      `Unknown field(s): ${unknown.join(", ")}`,
    );
  }

  // S1 Rule 1: App Lock is strictly device-scoped; reject enabling without device PIN setup
  if ($set.appLockEnabled === true) {
    if (!deviceId || !existingDeviceEntry?.pinHash) {
      throw new ApiError(
        StatusCodes.BAD_REQUEST,
        "Cannot enable App Lock without configuring a PIN on this device.",
      );
    }
  }

  // S1 Rule 2: Step-up authentication required for disabling, PIN clearing, or removing locked chats
  const isDisablingAppLock =
    $set.appLockEnabled === false &&
    Boolean(existingDeviceEntry?.enabled || existingUser.appLockEnabled);
  const isClearingLegacyPin =
    $set.appLockPinHash === null && Boolean(existingUser.appLockPinHash);

  let isRemovingLockedChat = false;
  const currentLockedChats = (existingUser.lockedChats || []).map(String);
  let removedLockedChats = [];
  if ($set.lockedChats !== undefined) {
    const newLockedSet = new Set($set.lockedChats.map(String));
    removedLockedChats = currentLockedChats.filter((cid) => !newLockedSet.has(cid));
    isRemovingLockedChat = removedLockedChats.length > 0;
  }

  if (isDisablingAppLock || isClearingLegacyPin || isRemovingLockedChat) {
    let authorized = false;
    const tokenCandidate =
      options.req?.headers?.["x-chat-unlock-token"] ||
      options.req?.headers?.["x-unlock-token"] ||
      body.unlockToken;

    if (tokenCandidate) {
      const decoded = verifyUnlockToken(tokenCandidate);
      const minEpoch =
        decoded?.deviceId && findDeviceLockEntry(existingUser, decoded.deviceId)
          ? findDeviceLockEntry(existingUser, decoded.deviceId).lockEpoch || 0
          : existingUser.lockEpoch || 0;
      if (
        decoded &&
        decoded.userId === String(userId) &&
        (decoded.scope === "app" && decoded.lockEpoch >= minEpoch ||
          isRemovingLockedChat && decoded.scope !== "app" &&
          decoded.lockEpoch >= (existingUser.chatLockEpoch || 0) &&
          removedLockedChats.includes(String(decoded.scope)))
      ) {
        authorized = true;
      }
    }

    const candidatePin = body.pin || body.currentPin;
    if (!authorized && typeof candidatePin === "string" && candidatePin.length > 0) {
      if (existingUser.chatLockPinHash) {
        authorized = await verifyPinHash(candidatePin, existingUser.chatLockPinHash);
      }
      if (!authorized && existingDeviceEntry?.pinHash) {
        authorized = await verifyPinHash(candidatePin, existingDeviceEntry.pinHash);
      }
      if (!authorized && existingUser.appLockPinHash) {
        authorized = await verifyPinHash(candidatePin, existingUser.appLockPinHash);
      }
    }

    if (!authorized && (body.password || body.accountPassword) && existingUser.password) {
      authorized = await existingUser.isPassword(body.password || body.accountPassword);
    }

    if (!authorized) {
      throw new ApiError(
        StatusCodes.FORBIDDEN,
        "Step-up authentication (valid PIN, password, or app unlock token) is required to modify lock settings.",
      );
    }

    if (isClearingLegacyPin) {
      $set.lockEpoch = (existingUser.lockEpoch || 0) + 1;
      $set.lockFailedAttempts = 0;
      $set.lockoutUntil = null;
    }
  }

  // Device-scoped App Lock fields never mutate global account-wide appLockEnabled
  if (
    ($set.appLockEnabled !== undefined || $set.appLockTimeout !== undefined) &&
    deviceId
  ) {
    const list = Array.isArray(existingUser.deviceAppLocks)
      ? existingUser.deviceAppLocks.map((d) =>
          d && typeof d.toObject === "function" ? d.toObject() : { ...d },
        )
      : [];
    const idx = list.findIndex((d) => d?.deviceId === deviceId);
    if (idx >= 0) {
      if ($set.appLockTimeout !== undefined) {
        list[idx].timeout = $set.appLockTimeout;
      }
      if ($set.appLockEnabled === false) {
        list[idx].enabled = false;
        list[idx].pinHash = null;
        list[idx].lockFailedAttempts = 0;
        list[idx].lockoutUntil = null;
        list[idx].lockEpoch = (list[idx].lockEpoch || 0) + 1;
      } else if ($set.appLockEnabled === true) {
        list[idx].enabled = true;
      }
      list[idx].updatedAt = new Date();
      $set.deviceAppLocks = list;
    }
    delete $set.appLockEnabled;
    delete $set.appLockTimeout;
  }

  if ($set.onlineStatusVisibility) {
    $set.showOnlineStatus = $set.onlineStatusVisibility !== "nobody";
  } else if ($set.showOnlineStatus !== undefined) {
    $set.onlineStatusVisibility = $set.showOnlineStatus ? "everyone" : "nobody";
  }

  if (!Object.keys($set).length) {
    return formatPrivacy(existingUser, deviceId);
  }

  $set.privacyUpdatedAt = new Date();
  const updated = await userRepository
    .findByIdAndUpdate(
      userId,
      { $set, $inc: { privacyVersion: 1 } },
      { new: true, runValidators: true },
    )
    .select(PRIVACY_SELECT + " +appLockPinHash +chatLockPinHash +deviceAppLocks");

  if (!updated) {
    throw new ApiError(StatusCodes.NOT_FOUND, "User not found.");
  }

  await refreshPrivacy(userId);
  trackActivity(userId, "privacy_configured", 1, { absoluteValue: 1 });

  return formatPrivacy(updated, deviceId);
};

export const getChatPreferences = async (userId) => {
  const user = await userRepository
    .findById(userId)
    .select("enterToSend largeEmoji autoScroll chatPreferencesVersion chatPreferencesUpdatedAt");
  if (!user) throw new ApiError(StatusCodes.NOT_FOUND, "User not found.");

  return {
    enterToSend: user.enterToSend !== false,
    largeEmoji: user.largeEmoji !== false,
    autoScroll: user.autoScroll !== false,
    version: Number(user.chatPreferencesVersion || 0),
    updatedAt: user.chatPreferencesUpdatedAt
      ? new Date(user.chatPreferencesUpdatedAt).toISOString()
      : null,
  };
};

export const setChatPreferences = async (userId, body) => {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid request body.");
  }

  const normalized = { ...body };
  if ("enterIsSend" in normalized && !("enterToSend" in normalized)) {
    normalized.enterToSend = normalized.enterIsSend;
    delete normalized.enterIsSend;
  }

  const $set = assertBooleanFields(normalized, CHAT_PREF_FIELDS, "chat-pref");

  if (!Object.keys($set).length) {
    return getChatPreferences(userId);
  }

  const updatedAt = new Date();

  const updated = await userRepository
    .findByIdAndUpdate(
      userId,
      {
        $set: { ...$set, chatPreferencesUpdatedAt: updatedAt },
        $inc: { chatPreferencesVersion: 1 },
      },
      { new: true, runValidators: true },
    )
    .select("enterToSend largeEmoji autoScroll chatPreferencesVersion chatPreferencesUpdatedAt");

  if (!updated) throw new ApiError(StatusCodes.NOT_FOUND, "User not found.");

  const preferences = {
    enterToSend: updated.enterToSend !== false,
    largeEmoji: updated.largeEmoji !== false,
    autoScroll: updated.autoScroll !== false,
    version: Number(updated.chatPreferencesVersion || 0),
    updatedAt: updated.chatPreferencesUpdatedAt
      ? new Date(updated.chatPreferencesUpdatedAt).toISOString()
      : updatedAt.toISOString(),
  };

  // io.to(userId) targets only verified sockets authenticated as this user.
  // Emit after MongoDB confirms the update so all clients receive persisted state.
  io.to(String(userId)).emit("chat-preferences:updated", {
    userId: String(userId),
    preferences: {
      enterToSend: preferences.enterToSend,
      largeEmoji: preferences.largeEmoji,
      autoScroll: preferences.autoScroll,
    },
    version: preferences.version,
    updatedAt: preferences.updatedAt,
  });

  return preferences;
};

export const getAppearanceSettings = async (userId) => {
  const user = await userRepository
    .findById(userId)
    .select(
      "theme fontSize bubbleStyle density showTimestamps timeFormat appearanceTheme appearanceFontSize appearanceBubbleStyle appearanceDensity appearanceTimestamps appearanceTimeFormat appearanceVersion appearanceUpdatedAt",
    );
  if (!user) throw new ApiError(StatusCodes.NOT_FOUND, "User not found.");

  const appearance = {
    theme: user.theme ?? user.appearanceTheme ?? "light",
    fontSize: user.fontSize ?? user.appearanceFontSize ?? "md",
    bubbleStyle: user.bubbleStyle ?? user.appearanceBubbleStyle ?? "rounded",
    density: user.density ?? user.appearanceDensity ?? "comfortable",
    showTimestamps:
      (user.showTimestamps ?? user.appearanceTimestamps) !== false,
    timeFormat: user.timeFormat ?? user.appearanceTimeFormat ?? "12h",
  };

  return {
    appearance,
    ...appearance,
    version: Number(user.appearanceVersion || 0),
    updatedAt: user.appearanceUpdatedAt ? new Date(user.appearanceUpdatedAt).toISOString() : null,
  };
};

const normalizeAppearanceValue = (key, val) => {
  if (key === "fontSize") {
    const map = { small: "sm", medium: "md", large: "lg" };
    return map[val] || val;
  }
  if (
    key === "bubbleStyle" ||
    key === "messageBubbleStyle" ||
    key === "bubble"
  ) {
    const map = {
      round: "rounded",
      modern: "rounded",
      classic: "soft",
      minimal: "sharp",
    };
    return map[val] || val;
  }
  if (key === "density" || key === "spacing" || key === "messageSpacing") {
    const map = { cozy: "comfortable" };
    return map[val] || val;
  }
  if (key === "timeFormat") {
    const map = { "12-hour": "12h", "24-hour": "24h" };
    return map[val] || val;
  }
  return val;
};

export const setAppearanceSettings = async (userId, body) => {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid request body.");
  }

  const ALL_ALLOWED = [
    ...Object.keys(APPEARANCE_ENUMS),
    ...APPEARANCE_BOOL_FIELDS,
  ];

  const unknown = Object.keys(body).filter((k) => !ALL_ALLOWED.includes(k));
  if (unknown.length)
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      `Unknown field(s): ${unknown.join(", ")}`,
    );

  const $set = {};

  for (const [key, values] of Object.entries(APPEARANCE_ENUMS)) {
    if (key in body) {
      if (!values.includes(body[key]))
        throw new ApiError(
          StatusCodes.BAD_REQUEST,
          `Invalid value for "${key}": ${body[key]}`,
        );
      const val = normalizeAppearanceValue(key, body[key]);
      const canonicalKey = CANONICAL_APPEARANCE_KEYS?.[key] || key;
      $set[canonicalKey] = val;
      const dbKey =
        APPEARANCE_DB_KEY[key] ??
        `appearance${key.charAt(0).toUpperCase()}${key.slice(1)}`;
      $set[dbKey] = val;
    }
  }

  for (const key of APPEARANCE_BOOL_FIELDS) {
    if (key in body) {
      if (typeof body[key] !== "boolean")
        throw new ApiError(
          StatusCodes.BAD_REQUEST,
          `"${key}" must be a boolean.`,
        );
      if (key === "compactMode") {
        const val = body[key] ? "compact" : "comfortable";
        $set["density"] = val;
        $set["appearanceDensity"] = val;
      } else {
        const canonicalKey = CANONICAL_APPEARANCE_KEYS?.[key] || key;
        $set[canonicalKey] = body[key];
        const dbKey =
          APPEARANCE_DB_KEY[key] ??
          `appearance${key.charAt(0).toUpperCase()}${key.slice(1)}`;
        $set[dbKey] = body[key];
      }
    }
  }

  if (!Object.keys($set).length)
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      "No appearance fields provided.",
    );

  const updatedAt = new Date();
  const updated = await userRepository
    .findByIdAndUpdate(
      userId,
      {
        $set: { ...$set, appearanceUpdatedAt: updatedAt },
        $inc: { appearanceVersion: 1 },
      },
      { new: true, runValidators: true },
    )
    .select(
      "theme fontSize bubbleStyle density showTimestamps timeFormat appearanceTheme appearanceFontSize appearanceBubbleStyle appearanceDensity appearanceTimestamps appearanceTimeFormat appearanceVersion appearanceUpdatedAt",
    );

  if (!updated) throw new ApiError(StatusCodes.NOT_FOUND, "User not found.");

  const appearance = {
    theme: updated.theme ?? updated.appearanceTheme ?? "light",
    fontSize: updated.fontSize ?? updated.appearanceFontSize ?? "md",
    bubbleStyle:
      updated.bubbleStyle ?? updated.appearanceBubbleStyle ?? "rounded",
    density: updated.density ?? updated.appearanceDensity ?? "comfortable",
    showTimestamps:
      (updated.showTimestamps ?? updated.appearanceTimestamps) !== false,
    timeFormat: updated.timeFormat ?? updated.appearanceTimeFormat ?? "12h",
  };

  const result = {
    appearance,
    ...appearance,
    version: Number(updated.appearanceVersion || 0),
    updatedAt: updated.appearanceUpdatedAt
      ? new Date(updated.appearanceUpdatedAt).toISOString()
      : updatedAt.toISOString(),
  };
  io.to(String(userId)).emit("settings:appearance:updated", {
    userId: String(userId),
    appearance,
    version: result.version,
    updatedAt: result.updatedAt,
  });
  return result;
};

const userSettingsService = {
  getPrivacy,
  setPrivacy,
  getChatPreferences,
  setChatPreferences,
  getAppearanceSettings,
  setAppearanceSettings,
};

export default userSettingsService;
