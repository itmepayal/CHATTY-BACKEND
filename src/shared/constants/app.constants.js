const PROD_DEFAULT_ORIGINS = [
  "https://chatty-app-sigma.vercel.app",
  "https://chatty-backend-2l2t.onrender.com",
];

const DEV_DEFAULT_ORIGINS = [
  "http://localhost:5173",
  "http://127.0.0.1:5173",
  "http://localhost:3000",
  "http://127.0.0.1:3000",
  "http://localhost:8080",
  "http://127.0.0.1:8080",
  "http://localhost:8081",
  "http://127.0.0.1:8081",
  "http://localhost:19006",
  "http://127.0.0.1:19006",
];

/**
 * Normalizes a single HTTP(S) origin into exact `scheme://host[:port]`.
 * Rejects wildcards ("*"), paths, queries, fragments, credentials, or invalid URLs.
 */
export const normalizeOrigin = (raw) => {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed || trimmed === "*") return null;

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    if (
      parsed.username ||
      parsed.password ||
      parsed.search ||
      parsed.hash ||
      (parsed.pathname && parsed.pathname !== "/")
    ) {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
};

const parseOriginList = (raw = "") =>
  String(raw || "")
    .split(",")
    .map(normalizeOrigin)
    .filter(Boolean);

const isDevLocalOrPrivateHttpOrigin = (origin) => {
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== "http:") return false;
    const host = parsed.hostname.toLowerCase();
    if (
      host === "localhost" ||
      host === "127.0.0.1" ||
      host === "[::1]" ||
      host === "::1"
    ) {
      return true;
    }
    if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
    if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
    if (/^172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
    return false;
  } catch {
    return false;
  }
};

export const buildAllowedOrigins = (env = process.env) => {
  const isProd = env.NODE_ENV === "production";
  const serverOrigin =
    normalizeOrigin(env.SERVER_URL) ||
    (isProd ? null : normalizeOrigin(`http://localhost:${env.PORT || 8080}`));

  const envOrigins = [
    ...parseOriginList(env.CORS_ORIGINS),
    ...parseOriginList(env.ALLOWED_ORIGINS),
    ...parseOriginList(env.CLIENT_URL),
    ...(isProd ? [] : parseOriginList(env.CORS_DEV_ORIGINS)),
  ];

  const candidates = [
    ...(isProd ? PROD_DEFAULT_ORIGINS : [...PROD_DEFAULT_ORIGINS, ...DEV_DEFAULT_ORIGINS]),
    ...(serverOrigin ? [serverOrigin] : []),
    ...envOrigins,
  ];

  return Object.freeze(
    Array.from(new Set(candidates.map(normalizeOrigin).filter(Boolean))).filter(
      (origin) =>
        !(
          isProd &&
          (isDevLocalOrPrivateHttpOrigin(origin) || !origin.startsWith("https://"))
        ),
    ),
  );
};

export const port = process.env.PORT;
export const clientUrl =
  normalizeOrigin((process.env.CLIENT_URL || "").split(",")[0]) ||
  "http://localhost:5173";
export const resendApiKey = process.env.RESEND_API_KEY;
export const mongoUri = process.env.MONGO_URI;
export const mongoDbName = process.env.MONGO_DB;
export const serverUrl = process.env.SERVER_URL || `http://localhost:${port}`;
export const appSchemeUrl = process.env.APP_SCHEME_URL || "chatty://";

export const ALLOWED_ORIGINS = buildAllowedOrigins(process.env);

export const isAllowedOrigin = (origin, allowedOrigins = ALLOWED_ORIGINS) => {
  // Requests with no Origin header (native mobile apps, curl, server-to-server) are allowed.
  if (!origin) return true;
  const normalized = normalizeOrigin(String(origin));
  if (!normalized) return false;
  return allowedOrigins.includes(normalized);
};

const BLOCKED_ORIGIN_LOG_INTERVAL_MS = 60 * 1000;
const MAX_BLOCKED_LOG_ENTRIES = 500;
const blockedOriginLogState = new Map();

export const resetBlockedOriginLogState = () => {
  blockedOriginLogState.clear();
};

const logBlockedOriginRateLimited = (origin) => {
  const key = String(origin);
  const now = Date.now();
  const entry = blockedOriginLogState.get(key);

  if (!entry) {
    // Prune expired entries first, then enforce hard size cap under random-origin floods
    if (blockedOriginLogState.size >= MAX_BLOCKED_LOG_ENTRIES) {
      for (const [k, v] of blockedOriginLogState) {
        if (now - v.lastLoggedAt >= BLOCKED_ORIGIN_LOG_INTERVAL_MS * 2) {
          blockedOriginLogState.delete(k);
        }
      }
      while (blockedOriginLogState.size >= MAX_BLOCKED_LOG_ENTRIES) {
        const oldestKey = blockedOriginLogState.keys().next().value;
        if (oldestKey === undefined) break;
        blockedOriginLogState.delete(oldestKey);
      }
    }
    blockedOriginLogState.set(key, { lastLoggedAt: now, suppressed: 0 });
    console.warn(`[CORS] Blocked request from origin: ${key}`);
    return;
  }

  // Refresh LRU order on active key
  blockedOriginLogState.delete(key);
  if (now - entry.lastLoggedAt >= BLOCKED_ORIGIN_LOG_INTERVAL_MS) {
    const extra =
      entry.suppressed > 0 ? ` (+${entry.suppressed} suppressed)` : "";
    entry.lastLoggedAt = now;
    entry.suppressed = 0;
    blockedOriginLogState.set(key, entry);
    console.warn(`[CORS] Blocked request from origin: ${key}${extra}`);
  } else {
    entry.suppressed += 1;
    blockedOriginLogState.set(key, entry);
  }
};

export const corsOriginValidator = (origin, callback) => {
  if (isAllowedOrigin(origin)) {
    return callback(null, true);
  }
  logBlockedOriginRateLimited(origin);
  const err = new Error(`CORS blocked for origin: ${origin}`);
  err.statusCode = 403;
  err.isOperational = true;
  err.errorCode = "CORS_ORIGIN_BLOCKED";
  return callback(err);
};

export const cloudinaryName = process.env.CLOUDINARY_NAME;
export const cloudinaryApiKey = process.env.CLOUDINARY_API_KEY;
export const cloudinaryApiSecret = process.env.CLOUDINARY_API_SECRET;

export const geminiApiKey = process.env.GEMINI_API_KEY;

export const swaggerEnabled = process.env.SWAGGER_ENABLED === "true";
export const swaggerServerUrl =
  process.env.SWAGGER_SERVER_URL || `http://localhost:${port}/api/v1`;
