import net from "node:net";
import { normalizeIp } from "./device-info.js";
import { normalizeLocationLabel } from "./reverse-geolocation.js";

export const LOCATION_UNAVAILABLE = "Location unavailable";

const DEFAULT_TIMEOUT_MS = 1500;
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const MAX_CACHE_SIZE = 1000;

const locationCache = new Map();
const inFlightLookups = new Map();

const ipv4ToInt = (ip) => {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let num = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    num = (num << 8) + n;
  }
  return num >>> 0;
};

const isPrivateOrReservedIpv4 = (ip) => {
  const n = ipv4ToInt(ip);
  if (n === null) return true;

  const first = (n >>> 24) & 0xff;
  const second = (n >>> 16) & 0xff;

  if (first === 0) return true; // 0.0.0.0/8
  if (first === 10) return true; // 10.0.0.0/8
  if (first === 100 && second >= 64 && second <= 127) return true; // 100.64.0.0/10 CGNAT
  if (first === 127) return true; // 127.0.0.0/8 loopback
  if (first === 169 && second === 254) return true; // 169.254.0.0/16 link-local
  if (first === 172 && second >= 16 && second <= 31) return true; // 172.16.0.0/12
  if (first === 192 && second === 168) return true; // 192.168.0.0/16
  if (first === 192 && second === 0 && ((n >>> 8) & 0xff) === 2) return true; // TEST-NET-1
  if (first === 198 && second === 51 && ((n >>> 8) & 0xff) === 100) return true; // TEST-NET-2
  if (first === 203 && second === 0 && ((n >>> 8) & 0xff) === 113) return true; // TEST-NET-3
  if (first >= 224) return true; // multicast & reserved

  return false;
};

const isPrivateOrReservedIpv6 = (ip) => {
  const lower = ip.toLowerCase();
  if (lower === "::" || lower === "::1") return true;
  if (lower.startsWith("fe80:") || lower.startsWith("fe9") || lower.startsWith("fea") || lower.startsWith("feb")) {
    return true; // link-local fe80::/10
  }
  if (lower.startsWith("fc") || lower.startsWith("fd")) return true; // ULA fc00::/7
  if (lower.startsWith("ff")) return true; // multicast ff00::/8
  if (lower.startsWith("2001:db8:") || lower.startsWith("2001:0db8:")) return true; // documentation
  return false;
};

export const isPublicRoutableIp = (rawIp) => {
  const ip = normalizeIp(rawIp);
  if (!ip) return false;
  const family = net.isIP(ip);
  if (family === 4) return !isPrivateOrReservedIpv4(ip);
  if (family === 6) return !isPrivateOrReservedIpv6(ip);
  return false;
};

export const formatApproxLocation = ({ city, region, country } = {}) => {
  const parts = [];
  for (const raw of [city, region, country]) {
    const clean = normalizeLocationLabel(raw);
    if (!clean) continue;
    if (!parts.some((existing) => existing.toLowerCase() === clean.toLowerCase())) {
      parts.push(clean);
    }
  }
  return parts.length > 0 ? parts.join(", ") : LOCATION_UNAVAILABLE;
};

const setCache = (key, location) => {
  if (locationCache.size >= MAX_CACHE_SIZE) {
    const oldestKey = locationCache.keys().next().value;
    if (oldestKey !== undefined) locationCache.delete(oldestKey);
  }
  locationCache.set(key, {
    location,
    expiresAt: Date.now() + CACHE_TTL_MS,
  });
};

export const clearGeolocationCache = () => {
  locationCache.clear();
  inFlightLookups.clear();
};

const buildProviderRequest = (ip) => {
  const customUrl = String(process.env.IP_GEOLOCATION_URL || "").trim();
  const encodedIp = encodeURIComponent(ip);

  if (customUrl) {
    if (customUrl.includes("{ip}")) {
      return customUrl.replace(/\{ip\}/g, encodedIp);
    }
    return `${customUrl.replace(/\/+$/, "")}/${encodedIp}`;
  }

  if (process.env.IPINFO_TOKEN) {
    return `https://ipinfo.io/${encodedIp}/json`;
  }

  return `https://ipwho.is/${encodedIp}`;
};

const isLookupEnabled = () => {
  const explicit = String(process.env.IP_GEOLOCATION_ENABLED || "").trim().toLowerCase();
  if (explicit === "false" || explicit === "0") return false;
  if (explicit === "true" || explicit === "1") return true;
  if (process.env.IP_GEOLOCATION_URL) return true;
  return process.env.NODE_ENV !== "test";
};

/**
 * Resolves approximate City, Region, Country for a public client IP.
 * Never logs raw IPs, never stores GPS coordinates, and fails open to
 * LOCATION_UNAVAILABLE without blocking authentication.
 */
export async function resolveIpLocation(rawIp, options = {}) {
  const ip = normalizeIp(rawIp);
  if (!isPublicRoutableIp(ip)) {
    return LOCATION_UNAVAILABLE;
  }

  if (!options.forceLookup && !isLookupEnabled()) {
    return LOCATION_UNAVAILABLE;
  }

  const cached = locationCache.get(ip);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.location;
  }
  if (cached) locationCache.delete(ip);

  if (inFlightLookups.has(ip)) {
    return inFlightLookups.get(ip);
  }

  const lookupPromise = (async () => {
    const fetchImpl = options.fetchImpl ?? globalThis.fetch;
    if (typeof fetchImpl !== "function") {
      return LOCATION_UNAVAILABLE;
    }

    const timeoutMs = Number(
      options.timeoutMs ?? process.env.IP_GEOLOCATION_TIMEOUT_MS ?? DEFAULT_TIMEOUT_MS,
    );
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const targetUrl = buildProviderRequest(ip);
      const headers = { Accept: "application/json" };
      if (process.env.IPINFO_TOKEN && targetUrl.includes("ipinfo.io")) {
        headers.Authorization = `Bearer ${process.env.IPINFO_TOKEN}`;
      }

      const res = await fetchImpl(targetUrl, {
        method: "GET",
        headers,
        signal: controller.signal,
      });
      if (!res?.ok) {
        return LOCATION_UNAVAILABLE;
      }

      const body = await res.json();
      if (!body || body.success === false || body.bogon === true) {
        return LOCATION_UNAVAILABLE;
      }

      const formatted = formatApproxLocation({
        city: body.city,
        region: body.region || body.regionName || body.state,
        country: body.country_name || body.country,
      });

      if (formatted !== LOCATION_UNAVAILABLE) {
        setCache(ip, formatted);
      }
      return formatted;
    } catch {
      return LOCATION_UNAVAILABLE;
    } finally {
      clearTimeout(timer);
    }
  })().finally(() => {
    inFlightLookups.delete(ip);
  });

  inFlightLookups.set(ip, lookupPromise);
  return lookupPromise;
}
