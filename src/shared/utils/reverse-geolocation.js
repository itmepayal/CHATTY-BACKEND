const CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const CACHE_MAX_SIZE = 2000;
const CACHE_PRECISION = 3;
const REQUEST_INTERVAL_MS = 1100;

const cache = new Map();
let nextRequestAt = 0;
let requestQueue = Promise.resolve();

const INVALID_LOCATION_TEXT =
  /(?:open\s*street\s*map|nominatim|place\s+name\s+by|contributors|api\s+(?:description|response|metadata)|https?:\/\/|<[^>]*>)/i;

export const normalizeLocationLabel = (value) => {
  if (typeof value !== "string") return "";
  const label = value.replace(/[\u0000-\u001F\u007F]/g, " ").replace(/\s+/g, " ").trim();
  if (
    !label ||
    /^(?:null|undefined|n\/a|unknown(?:\s+location)?|location\s+unavailable)$/i.test(label) ||
    /[<>]/.test(label) ||
    /^(?:\{|\[)/.test(label) ||
    INVALID_LOCATION_TEXT.test(label)
  ) {
    return "";
  }
  return label.slice(0, 160);
};

const cleanPart = (value) =>
  typeof value === "string" && !/[<>]/.test(value)
    ? normalizeLocationLabel(value).slice(0, 80)
    : "";

export const formatReverseGeocodedLocation = (address = {}) => {
  const city = cleanPart(
    address.city || address.town || address.village || address.municipality || address.suburb,
  );
  const region = cleanPart(address.state || address.region || address.county);
  const country = cleanPart(address.country);
  const parts = [];
  for (const part of [city, region, country]) {
    if (part && !parts.some((existing) => existing.toLowerCase() === part.toLowerCase())) {
      parts.push(part);
    }
  }
  return parts.join(", ");
};

const queueRequest = (run) => {
  const result = requestQueue.then(async () => {
    const waitMs = Math.max(0, nextRequestAt - Date.now());
    if (waitMs) await new Promise((resolve) => setTimeout(resolve, waitMs));
    nextRequestAt = Date.now() + REQUEST_INTERVAL_MS;
    return run();
  });
  requestQueue = result.catch(() => {});
  return result;
};

/** Reverse-geocodes only on the server. Coordinates are persisted privately; callers receive only the place label. */
export async function resolveCoordinateLocation(latitude, longitude, options = {}) {
  if (
    String(process.env.REVERSE_GEOCODING_ENABLED || "").toLowerCase() === "false" ||
    (process.env.NODE_ENV === "test" &&
      !options.url &&
      !process.env.REVERSE_GEOCODING_URL)
  ) {
    return "";
  }
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== "function") return "";

  const cacheKey = `${Number(latitude).toFixed(CACHE_PRECISION)},${Number(longitude).toFixed(CACHE_PRECISION)}`;
  const cached = cache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.label;
  if (cached) cache.delete(cacheKey);

  return queueRequest(async () => {
    const latestCache = cache.get(cacheKey);
    if (latestCache && latestCache.expiresAt > Date.now()) return latestCache.label;

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? 4000);
    try {
      const url = new URL(
        options.url ??
          process.env.REVERSE_GEOCODING_URL ??
          "https://nominatim.openstreetmap.org/reverse",
      );
      url.searchParams.set("format", "jsonv2");
      url.searchParams.set("addressdetails", "1");
      url.searchParams.set("zoom", "10");
      url.searchParams.set("lat", String(latitude));
      url.searchParams.set("lon", String(longitude));
      const response = await fetchImpl(url, {
        headers: {
          Accept: "application/json",
          "User-Agent": "Chatty session location resolver",
        },
        signal: controller.signal,
      });
      if (!response?.ok) return "";
      const body = await response.json();
      const label = formatReverseGeocodedLocation(body?.address);
      if (!label) return "";
      if (cache.size >= CACHE_MAX_SIZE) {
        const oldestKey = cache.keys().next().value;
        if (oldestKey !== undefined) cache.delete(oldestKey);
      }
      cache.set(cacheKey, { label, expiresAt: Date.now() + CACHE_TTL_MS });
      return label;
    } catch {
      return "";
    } finally {
      clearTimeout(timeout);
    }
  });
}

export const clearReverseGeolocationCache = () => cache.clear();
