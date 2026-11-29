import { UAParser } from "ua-parser-js";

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
