import { UAParser } from "ua-parser-js";

const VALID_DEVICE_TYPES = new Set(["mobile", "tablet", "desktop"]);
const VALID_PLATFORMS = new Set(["android", "ios", "web"]);
const UNKNOWN_VALUES = new Set([
  "unknown",
  "unknown device",
  "unknown browser",
  "unknown os",
  "null",
  "undefined",
  "n/a",
]);

const cleanDeviceString = (val, maxLen = 80) => {
  if (typeof val !== "string") return "";
  const cleaned = val
    .replace(/[\u0000-\u001F\u007F<>]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned || UNKNOWN_VALUES.has(cleaned.toLowerCase())) return "";
  return cleaned.slice(0, maxLen);
};

export function parseClientDevice(rawClientDevice) {
  let obj = rawClientDevice;
  if (typeof obj === "string") {
    try {
      obj = JSON.parse(obj);
    } catch {
      return null;
    }
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return null;

  const manufacturer = cleanDeviceString(obj.manufacturer, 50);
  const model = cleanDeviceString(obj.model ?? obj.modelName, 60);
  const deviceName = cleanDeviceString(obj.deviceName, 80);
  const osName = cleanDeviceString(obj.osName ?? obj.os, 40);
  const osVersion = cleanDeviceString(obj.osVersion, 24);
  const appVersion = cleanDeviceString(obj.appVersion, 24);
  const browser = cleanDeviceString(obj.browser, 40);

  const rawType = cleanDeviceString(obj.deviceType ?? obj.type, 20).toLowerCase();
  const deviceType = VALID_DEVICE_TYPES.has(rawType) ? rawType : "";

  const rawPlatform = cleanDeviceString(obj.platform, 20).toLowerCase();
  const platform = VALID_PLATFORMS.has(rawPlatform) ? rawPlatform : "";

  if (
    !manufacturer &&
    !model &&
    !deviceName &&
    !osName &&
    !osVersion &&
    !appVersion &&
    !browser &&
    !deviceType &&
    !platform
  ) {
    return null;
  }

  return {
    manufacturer,
    model,
    deviceName,
    osName,
    osVersion,
    appVersion,
    browser,
    deviceType,
    platform,
  };
}

export function resolveDeviceMetadata({ userAgent = "", clientDevice = null } = {}) {
  const ua = parseDevice(userAgent);
  const client = parseClientDevice(clientDevice);

  const uaBrowser = cleanDeviceString(ua.browser, 40);
  const uaOs = cleanDeviceString(ua.os, 40);
  const uaHasMetadata = Boolean(uaBrowser || uaOs);

  if (!client) {
    const inferredPlatform = /android/i.test(uaOs)
      ? "android"
      : /ios|ipad/i.test(uaOs)
        ? "ios"
        : uaHasMetadata
          ? "web"
          : "";

    return {
      browser: uaBrowser ? ua.browser : "Unknown browser",
      os: uaOs ? ua.os : "Unknown OS",
      osVersion: "",
      label: uaHasMetadata ? ua.label : "Unknown device",
      deviceName: uaHasMetadata ? ua.label : "",
      manufacturer: "",
      model: "",
      platform: inferredPlatform,
      appVersion: "",
      type: uaHasMetadata ? ua.type : "",
      metadataAvailable: uaHasMetadata,
    };
  }

  const platform =
    client.platform ||
    (/android/i.test(client.osName || uaOs)
      ? "android"
      : /ios|ipad/i.test(client.osName || uaOs)
        ? "ios"
        : uaHasMetadata
          ? "web"
          : "");

  const baseOsName =
    client.osName ||
    uaOs ||
    (platform === "android"
      ? "Android"
      : platform === "ios"
        ? "iOS"
        : "");

  const os =
    baseOsName &&
    client.osVersion &&
    !baseOsName.toLowerCase().includes(client.osVersion.toLowerCase())
      ? `${baseOsName} ${client.osVersion}`
      : baseOsName;

  const browser =
    client.browser || (platform === "web" || (!platform && uaBrowser) ? uaBrowser : "");

  const modelWithManufacturer = (() => {
    if (client.manufacturer && client.model) {
      if (client.model.toLowerCase().startsWith(client.manufacturer.toLowerCase())) {
        return client.model;
      }
      return `${client.manufacturer} ${client.model}`;
    }
    return client.model || client.deviceName || "";
  })();

  const type =
    client.deviceType ||
    (uaHasMetadata ? ua.type : platform === "android" || platform === "ios" ? "mobile" : "");

  const fallbackPlatformLabel =
    platform === "android"
      ? type === "tablet"
        ? "Android Tablet"
        : "Android Phone"
      : platform === "ios"
        ? type === "tablet"
          ? "iPad"
          : "iOS Device"
        : "";

  const label =
    modelWithManufacturer ||
    (browser && os ? `${browser} on ${os}` : "") ||
    fallbackPlatformLabel ||
    os ||
    browser ||
    "Unknown device";

  const metadataAvailable = Boolean(
    modelWithManufacturer || os || browser || platform || type,
  );

  return {
    browser: browser || "",
    os: os || "",
    osVersion: client.osVersion,
    label,
    deviceName: modelWithManufacturer || fallbackPlatformLabel || label,
    manufacturer: client.manufacturer,
    model: client.model,
    platform,
    appVersion: client.appVersion,
    type,
    metadataAvailable,
  };
}

export function parseDevice(ua = "") {
  const parser = new UAParser(ua);
  const result = parser.getResult();

  const browser = result.browser?.name || "Unknown browser";
  const os = result.os?.name || "Unknown OS";
  const type = result.device?.type || "desktop";

  const label =
    browser !== "Unknown browser" && os !== "Unknown OS"
      ? `${browser} on ${os}`
      : browser !== "Unknown browser"
        ? browser
        : os !== "Unknown OS"
          ? os
          : "Unknown device";

  return { browser, os, label, type };
}

export function sanitizeIp(ip = "") {
  if (!ip || ip === "::1" || ip === "127.0.0.1") return "localhost";

  const v4 = ip.match(/^(\d{1,3}\.\d{1,3}\.\d{1,3})\.\d{1,3}$/);
  if (v4) return `${v4[1]}.x`;

  if (ip.includes(":")) return "IPv6";

  return ip.slice(0, 12) || "Unknown";
}

export function summarizeUserAgent(ua = "") {
  if (!ua || typeof ua !== "string") return "Unknown device";
  const { label, type } = parseDevice(ua);
  return type ? `${label} (${type})` : label;
}

export function normalizeIp(rawIp = "") {
  if (!rawIp || typeof rawIp !== "string") return null;
  let ip = rawIp.split(",")[0].trim();
  if (!ip) return null;
  if (ip.startsWith("::ffff:")) {
    ip = ip.slice(7);
  }
  // Strip IPv6 zone index if present (e.g. fe80::1%eth0)
  const zoneIdx = ip.indexOf("%");
  if (zoneIdx !== -1) {
    ip = ip.slice(0, zoneIdx);
  }
  if (ip.length > 45) return ip.slice(0, 45);
  return ip;
}

export function getIp(req) {
  if (!req) return null;
  // Express req.ip already respects app.set("trust proxy", ...)
  return normalizeIp(req.ip || req.socket?.remoteAddress || "");
}
