import os from "os";
import v8 from "v8";
import net from "net";
import tls from "tls";
import { monitorEventLoopDelay } from "perf_hooks";
import mongoose from "mongoose";
import { v2 as cloudinary } from "cloudinary";
import { GoogleGenAI } from "@google/genai";
import { io, onlineUsers } from "../../../infrastructure/socket/socket.js";
import { getEmailHealth } from "../../../infrastructure/email/email-service.js";
import { getPlatformSettings } from "../settings/settings.service.js";
import { getIceServersConfig } from "../../calling/services/call.service.js";
import {
  cloudinaryApiKey,
  cloudinaryApiSecret,
  cloudinaryName,
  geminiApiKey,
} from "../../../shared/constants/app.constants.js";

const PROBE_TIMEOUT_MS = 4000;
const CACHE_TTL_MS = 12_000;
const SAMPLE_INTERVAL_MS = 45_000;
const MAX_HISTORY_SAMPLES = 60;
const MAX_INCIDENTS = 100;
const DB_DEGRADED_LATENCY_MS = 500;
const APP_STARTED_AT = new Date().toISOString();

const READY_STATES = {
  0: "disconnected",
  1: "connected",
  2: "connecting",
  3: "disconnecting",
};

// Start native V8 event-loop delay histogram
const elMonitor = monitorEventLoopDelay({ resolution: 20 });
try {
  elMonitor.enable();
} catch {}

function withTimeout(promise, ms, label) {
  let timer = null;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error(`${label} timed out after ${ms}ms`);
      err.code = "PROBE_TIMEOUT";
      reject(err);
    }, ms);
  });
  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

export function collectSystemMetrics() {
  const mem = process.memoryUsage();
  const heapStats = v8.getHeapStatistics();
  const loadAvg = os.loadavg().map((v) => Number(v.toFixed(2)));
  const cpuCores = Math.max(1, os.cpus()?.length || 1);
  const cpuPercent = Number(
    Math.min(100, (loadAvg[0] / cpuCores) * 100).toFixed(1),
  );

  const heapUsedMb = Number((mem.heapUsed / 1024 / 1024).toFixed(2));
  const heapTotalMb = Number((mem.heapTotal / 1024 / 1024).toFixed(2));
  const heapLimitMb = Number(
    (heapStats.heap_size_limit / 1024 / 1024).toFixed(2),
  );
  const heapUsagePct =
    heapLimitMb > 0
      ? Number(((heapUsedMb / heapLimitMb) * 100).toFixed(1))
      : 0;

  const totalMemMb = Number((os.totalmem() / 1024 / 1024).toFixed(0));
  const freeMemMb = Number((os.freemem() / 1024 / 1024).toFixed(0));
  const usedMemMb = Math.max(0, totalMemMb - freeMemMb);

  const meanMs = Number((elMonitor.mean / 1e6).toFixed(2)) || 0;
  const p95Ms = Number((elMonitor.percentile(95) / 1e6).toFixed(2)) || 0;
  const maxMs = Number((elMonitor.max / 1e6).toFixed(2)) || 0;

  return {
    uptimeSec: Math.round(process.uptime()),
    appStartedAt: APP_STARTED_AT,
    nodeVersion: process.version,
    cpu: {
      cores: cpuCores,
      loadAvg1m: loadAvg[0],
      loadAvg5m: loadAvg[1],
      loadAvg15m: loadAvg[2],
      utilizationPct: cpuPercent,
      isLoadDerivedEstimate: true,
    },
    memory: {
      heapUsedMb,
      heapTotalMb,
      heapLimitMb,
      heapUsagePct,
      rssMb: Number((mem.rss / 1024 / 1024).toFixed(2)),
      externalMb: Number((mem.external / 1024 / 1024).toFixed(2)),
      systemTotalMb: totalMemMb,
      systemUsedMb: usedMemMb,
      systemFreeMb: freeMemMb,
    },
    eventLoop: {
      meanMs: Number.isFinite(meanMs) ? meanMs : 0,
      p95Ms: Number.isFinite(p95Ms) ? p95Ms : 0,
      maxMs: Number.isFinite(maxMs) ? maxMs : 0,
    },
  };
}

export function collectSocketMetrics() {
  const adminNsp = io?.of("/admin");
  const totalSockets = io?.engine?.clientsCount ?? 0;
  const adminSockets = adminNsp ? adminNsp.sockets.size : 0;
  return {
    connectedSockets: totalSockets,
    onlineUniqueUsers: onlineUsers.size,
    adminNamespaceSockets: adminSockets,
    chatNamespaceSockets: Math.max(0, totalSockets - adminSockets),
  };
}

export async function probeMongoDb({ timeoutMs = PROBE_TIMEOUT_MS } = {}) {
  const checkedAt = new Date().toISOString();
  const dbState = mongoose.connection.readyState;
  const stateLabel = READY_STATES[dbState] || "unknown";

  if (dbState !== 1 || !mongoose.connection.db) {
    return {
      key: "mongodb",
      name: "MongoDB",
      status: "down",
      critical: true,
      enabled: true,
      latencyMs: null,
      checkedAt,
      state: stateLabel,
      message: `MongoDB connection is ${stateLabel}.`,
      requiredEnvVars: ["MONGO_URI", "MONGO_DB"],
      guidance: "Verify MongoDB service availability and MONGO_URI.",
    };
  }

  const start = Date.now();
  try {
    await withTimeout(
      mongoose.connection.db.admin().ping(),
      timeoutMs,
      "MongoDB ping",
    );
    const latencyMs = Date.now() - start;
    const isSlow = latencyMs >= DB_DEGRADED_LATENCY_MS;
    return {
      key: "mongodb",
      name: "MongoDB",
      status: isSlow ? "degraded" : "healthy",
      critical: true,
      enabled: true,
      latencyMs,
      checkedAt,
      state: stateLabel,
      message: isSlow
        ? `MongoDB ping succeeded with elevated latency (${latencyMs} ms).`
        : "MongoDB connection and ping healthy.",
      requiredEnvVars: ["MONGO_URI", "MONGO_DB"],
      guidance: isSlow
        ? "Check database load, indexes, and network latency."
        : null,
    };
  } catch {
    return {
      key: "mongodb",
      name: "MongoDB",
      status: "down",
      critical: true,
      enabled: true,
      latencyMs: Date.now() - start,
      checkedAt,
      state: stateLabel,
      message: "MongoDB ping failed or timed out.",
      requiredEnvVars: ["MONGO_URI", "MONGO_DB"],
      guidance: "Verify MongoDB server health and network connectivity.",
    };
  }
}

export async function probeRedis({
  redisUrl = process.env.REDIS_URL,
  timeoutMs = PROBE_TIMEOUT_MS,
} = {}) {
  const checkedAt = new Date().toISOString();
  const rawUrl = String(redisUrl || "").trim();
  if (!rawUrl) {
    return {
      key: "redis",
      name: "Redis Cluster",
      status: "not_configured",
      critical: false,
      enabled: false,
      latencyMs: null,
      checkedAt,
      message: "Redis is not configured (optional caching layer).",
      requiredEnvVars: ["REDIS_URL"],
      guidance: "Set REDIS_URL to enable Redis caching and pub/sub.",
    };
  }

  let parsed;
  try {
    parsed = new URL(rawUrl);
    if (!["redis:", "rediss:"].includes(parsed.protocol)) {
      throw new Error("Invalid Redis protocol");
    }
  } catch {
    return {
      key: "redis",
      name: "Redis Cluster",
      status: "down",
      critical: false,
      enabled: true,
      latencyMs: null,
      checkedAt,
      message: "REDIS_URL format is invalid.",
      requiredEnvVars: ["REDIS_URL"],
      guidance: "Use a valid redis:// or rediss:// URL.",
    };
  }

  const host = parsed.hostname;
  const port = Number(parsed.port) || 6379;
  const useTls = parsed.protocol === "rediss:";
  const password = parsed.password ? decodeURIComponent(parsed.password) : null;
  const username = parsed.username ? decodeURIComponent(parsed.username) : null;

  const start = Date.now();
  try {
    await withTimeout(
      new Promise((resolve, reject) => {
        const socket = useTls
          ? tls.connect({ host, port, servername: host })
          : net.connect({ host, port });

        let buffer = "";
        let authed = !password;

        const cleanup = () => {
          socket.removeAllListeners();
          socket.destroy();
        };

        socket.setTimeout(timeoutMs);
        socket.on("timeout", () => {
          cleanup();
          reject(new Error("Redis PING timeout"));
        });
        socket.on("error", (err) => {
          cleanup();
          reject(err);
        });
        socket.on("connect", () => {
          if (password) {
            const authCmd = username
              ? `AUTH ${username} ${password}\r\n`
              : `AUTH ${password}\r\n`;
            socket.write(authCmd);
          } else {
            socket.write("PING\r\n");
          }
        });
        socket.on("data", (chunk) => {
          buffer += chunk.toString("utf8");
          if (!authed && buffer.includes("+OK")) {
            authed = true;
            buffer = "";
            socket.write("PING\r\n");
            return;
          }
          if (buffer.includes("+PONG")) {
            cleanup();
            resolve(true);
            return;
          }
          if (buffer.startsWith("-ERR") || buffer.startsWith("-NOAUTH") || buffer.startsWith("-WRONGPASS")) {
            cleanup();
            reject(new Error("Redis authentication or command failed"));
          }
        });
      }),
      timeoutMs,
      "Redis PING",
    );

    const latencyMs = Date.now() - start;
    return {
      key: "redis",
      name: "Redis Cluster",
      status: "healthy",
      critical: false,
      enabled: true,
      latencyMs,
      checkedAt,
      message: "Redis PING succeeded.",
      requiredEnvVars: ["REDIS_URL"],
      guidance: null,
    };
  } catch {
    return {
      key: "redis",
      name: "Redis Cluster",
      status: "down",
      critical: false,
      enabled: true,
      latencyMs: Date.now() - start,
      checkedAt,
      message: "Redis server is unreachable or authentication failed.",
      requiredEnvVars: ["REDIS_URL"],
      guidance: "Check Redis service status and REDIS_URL credentials.",
    };
  }
}

export async function probeResendEmail({
  timeoutMs = PROBE_TIMEOUT_MS,
  resendClientOverride = null,
} = {}) {
  const checkedAt = new Date().toISOString();
  const start = Date.now();
  try {
    const res = await withTimeout(
      getEmailHealth({ live: true, resendClientOverride }),
      timeoutMs,
      "Resend email check",
    );
    const latencyMs = Date.now() - start;
    if (res.status === "healthy") {
      return {
        key: "resend",
        name: "Email / Resend",
        status: "healthy",
        critical: false,
        enabled: true,
        latencyMs,
        checkedAt,
        message: "Email provider authenticated and sending domain verified.",
        requiredEnvVars: ["RESEND_API_KEY", "EMAIL_FROM"],
        guidance: null,
      };
    }
    if (res.errorCode === "EMAIL_NOT_CONFIGURED") {
      return {
        key: "resend",
        name: "Email / Resend",
        status: "not_configured",
        critical: false,
        enabled: true,
        latencyMs,
        checkedAt,
        message: "Email integration is not configured.",
        requiredEnvVars: ["RESEND_API_KEY", "EMAIL_FROM"],
        guidance: "Set RESEND_API_KEY and EMAIL_FROM in server environment.",
      };
    }
    if (res.errorCode === "EMAIL_DOMAIN_NOT_VERIFIED_FOR_KEY") {
      return {
        key: "resend",
        name: "Email / Resend",
        status: "degraded",
        critical: false,
        enabled: true,
        latencyMs,
        checkedAt,
        message: "Sending domain is not verified.",
        requiredEnvVars: ["RESEND_API_KEY", "EMAIL_FROM"],
        guidance: "Verify send.itspayal.in under this Resend API key.",
      };
    }
    return {
      key: "resend",
      name: "Email / Resend",
      status: "down",
      critical: false,
      enabled: true,
      latencyMs,
      checkedAt,
      message:
        res.errorCode === "EMAIL_KEY_REJECTED"
          ? "API key is invalid or lacks required permissions."
          : res.message || "Email provider verification failed.",
      requiredEnvVars: ["RESEND_API_KEY", "EMAIL_FROM"],
      guidance: "Update RESEND_API_KEY or EMAIL_FROM in server environment.",
    };
  } catch {
    return {
      key: "resend",
      name: "Email / Resend",
      status: "down",
      critical: false,
      enabled: true,
      latencyMs: Date.now() - start,
      checkedAt,
      message: "Email provider check timed out or failed.",
      requiredEnvVars: ["RESEND_API_KEY", "EMAIL_FROM"],
      guidance: "Check outbound connectivity to Resend API.",
    };
  }
}

export async function probeGeminiAi({
  aiEnabled = true,
  apiKey = geminiApiKey || process.env.GEMINI_API_KEY,
  timeoutMs = PROBE_TIMEOUT_MS,
  geminiClientOverride = null,
} = {}) {
  const checkedAt = new Date().toISOString();
  const key = String(apiKey || "").trim();

  if (!key) {
    return {
      key: "gemini",
      name: "Gemini AI",
      status: "not_configured",
      critical: false,
      enabled: Boolean(aiEnabled),
      latencyMs: null,
      checkedAt,
      message: aiEnabled
        ? "Gemini API key is missing while AI Assistant is enabled."
        : "Gemini AI is not configured (AI Assistant is disabled).",
      requiredEnvVars: ["GEMINI_API_KEY"],
      guidance: aiEnabled
        ? "Set GEMINI_API_KEY or disable AI Assistant in Admin Settings."
        : null,
    };
  }

  const start = Date.now();
  try {
    const client = geminiClientOverride || new GoogleGenAI({ apiKey: key });
    await withTimeout(
      client.models.list({ config: { pageSize: 1 } }),
      timeoutMs,
      "Gemini API check",
    );
    return {
      key: "gemini",
      name: "Gemini AI",
      status: "healthy",
      critical: false,
      enabled: Boolean(aiEnabled),
      latencyMs: Date.now() - start,
      checkedAt,
      message: "Gemini AI credentials verified.",
      requiredEnvVars: ["GEMINI_API_KEY"],
      guidance: null,
    };
  } catch (err) {
    const status = Number(err?.status ?? err?.statusCode ?? 0);
    const msg = String(err?.message || "").toLowerCase();
    const isQuota = status === 429 || msg.includes("quota") || msg.includes("rate");
    return {
      key: "gemini",
      name: "Gemini AI",
      status: isQuota ? "degraded" : "down",
      critical: false,
      enabled: Boolean(aiEnabled),
      latencyMs: Date.now() - start,
      checkedAt,
      message: isQuota
        ? "Gemini API quota limit reached."
        : "Gemini API credentials rejected or service unreachable.",
      requiredEnvVars: ["GEMINI_API_KEY"],
      guidance: isQuota
        ? "Check Gemini API billing/quota limits."
        : "Verify GEMINI_API_KEY and outbound network access.",
    };
  }
}

export async function probeCloudinary({
  cloudName = cloudinaryName || process.env.CLOUDINARY_CLOUD_NAME,
  apiKey = cloudinaryApiKey || process.env.CLOUDINARY_API_KEY,
  apiSecret = cloudinaryApiSecret || process.env.CLOUDINARY_API_SECRET,
  timeoutMs = PROBE_TIMEOUT_MS,
  cloudinaryOverride = null,
} = {}) {
  const checkedAt = new Date().toISOString();
  if (!cloudName || !apiKey || !apiSecret) {
    return {
      key: "cloudinary",
      name: "Cloudinary Media",
      status: "not_configured",
      critical: false,
      enabled: true,
      latencyMs: null,
      checkedAt,
      message: "Cloudinary credentials are incomplete or missing.",
      requiredEnvVars: [
        "CLOUDINARY_CLOUD_NAME",
        "CLOUDINARY_API_KEY",
        "CLOUDINARY_API_SECRET",
      ],
      guidance: "Set all three Cloudinary environment variables for media uploads.",
    };
  }

  const start = Date.now();
  try {
    const cld = cloudinaryOverride || cloudinary;
    await withTimeout(cld.api.ping(), timeoutMs, "Cloudinary ping");
    return {
      key: "cloudinary",
      name: "Cloudinary Media",
      status: "healthy",
      critical: false,
      enabled: true,
      latencyMs: Date.now() - start,
      checkedAt,
      message: "Cloudinary API reachable and credentials verified.",
      requiredEnvVars: [
        "CLOUDINARY_CLOUD_NAME",
        "CLOUDINARY_API_KEY",
        "CLOUDINARY_API_SECRET",
      ],
      guidance: null,
    };
  } catch {
    return {
      key: "cloudinary",
      name: "Cloudinary Media",
      status: "down",
      critical: false,
      enabled: true,
      latencyMs: Date.now() - start,
      checkedAt,
      message: "Cloudinary authentication or API ping failed.",
      requiredEnvVars: [
        "CLOUDINARY_CLOUD_NAME",
        "CLOUDINARY_API_KEY",
        "CLOUDINARY_API_SECRET",
      ],
      guidance: "Verify Cloudinary API key/secret and outbound network.",
    };
  }
}

export async function probeTurnServer({
  callsEnabled = true,
  iceConfigOverride = null,
} = {}) {
  const checkedAt = new Date().toISOString();
  const cfg = iceConfigOverride || getIceServersConfig("health-probe");
  const turnUrl = String(process.env.TURN_URL || process.env.VITE_TURN_URL || "").trim();

  if (!turnUrl) {
    return {
      key: "turn",
      name: "TURN / STUN",
      status: callsEnabled ? "degraded" : "not_configured",
      critical: false,
      enabled: Boolean(callsEnabled),
      latencyMs: null,
      checkedAt,
      message: callsEnabled
        ? "TURN server is not configured. Audio/video calls may fail for users behind NAT or restrictive firewalls."
        : "TURN server is not configured (Audio & Video Calling is disabled).",
      requiredEnvVars: ["TURN_URL", "TURN_SECRET"],
      guidance: callsEnabled
        ? "Configure TURN_URL and TURN_SECRET for reliable WebRTC NAT traversal."
        : null,
    };
  }

  const urls = turnUrl.split(",").map((u) => u.trim()).filter(Boolean);
  const validSchemes = urls.every((u) => /^(turns?|stuns?):/i.test(u));
  if (!validSchemes) {
    return {
      key: "turn",
      name: "TURN / STUN",
      status: "degraded",
      critical: false,
      enabled: Boolean(callsEnabled),
      latencyMs: null,
      checkedAt,
      message: "TURN_URL contains an unsupported URL scheme.",
      requiredEnvVars: ["TURN_URL", "TURN_SECRET"],
      guidance: "Use turn:, turns:, stun:, or stuns: URL schemes.",
    };
  }

  if (!cfg.turnOperational) {
    return {
      key: "turn",
      name: "TURN / STUN",
      status: callsEnabled ? "degraded" : "not_configured",
      critical: false,
      enabled: Boolean(callsEnabled),
      latencyMs: null,
      checkedAt,
      message: cfg.warning || "TURN credentials (TURN_SECRET or TURN_USER/TURN_PASS) are missing.",
      requiredEnvVars: ["TURN_URL", "TURN_SECRET"],
      guidance: "Set TURN_SECRET (recommended) or TURN_USER & TURN_PASS.",
    };
  }

  return {
    key: "turn",
    name: "TURN / STUN",
    status: "healthy",
    critical: false,
    enabled: Boolean(callsEnabled),
    latencyMs: 0,
    checkedAt,
    message: "TURN/STUN configuration and ephemeral credential signing verified.",
    requiredEnvVars: ["TURN_URL", "TURN_SECRET"],
    guidance: null,
  };
}

export function computeOverallHealth(components = [], settings = {}) {
  const byKey = Object.fromEntries(components.map((c) => [c.key, c]));
  const reasons = [];

  // 1. Critical down check
  const criticalDown = components.filter((c) => c.critical && c.status === "down");
  if (criticalDown.length > 0) {
    for (const c of criticalDown) {
      reasons.push(`${c.name} is down: ${c.message}`);
    }
    return {
      status: "down",
      reasons,
      affectedCount: components.filter((c) => c.status !== "healthy" && c.enabled).length,
    };
  }

  // 2. Critical degraded check
  const criticalDegraded = components.filter((c) => c.critical && c.status === "degraded");
  for (const c of criticalDegraded) {
    reasons.push(`${c.name} is degraded: ${c.message}`);
  }

  // 3. Enabled feature dependencies
  const callsEnabled = settings?.callsEnabled !== false;
  const aiEnabled = settings?.aiAssistantEnabled !== false;

  if (callsEnabled && byKey.turn && byKey.turn.status !== "healthy") {
    reasons.push(byKey.turn.message);
  }
  if (aiEnabled && byKey.gemini && byKey.gemini.status !== "healthy") {
    reasons.push(byKey.gemini.message);
  }
  if (byKey.resend && byKey.resend.status !== "healthy") {
    reasons.push(byKey.resend.message);
  }
  if (byKey.redis && byKey.redis.enabled && byKey.redis.status !== "healthy") {
    reasons.push(byKey.redis.message);
  }
  if (byKey.cloudinary && byKey.cloudinary.status === "down") {
    reasons.push(byKey.cloudinary.message);
  }

  const affectedCount = components.filter(
    (c) => c.status === "down" || c.status === "degraded" || (c.enabled && c.status === "not_configured"),
  ).length;

  return {
    status: reasons.length > 0 ? "degraded" : "healthy",
    reasons,
    affectedCount,
  };
}

// Bounded in-memory history & incidents
const historySamples = [];
const incidentHistory = [];
const lastComponentStatus = new Map();
let lastOverallStatus = null;

let cachedSnapshot = null;
let cachedAt = 0;
let inFlightProbe = null;
let samplerTimer = null;

function recordHistoryAndIncidents(snapshot) {
  const sample = {
    timestamp: snapshot.timestamp,
    overallStatus: snapshot.status,
    dbLatencyMs: snapshot.database?.latencyMs ?? null,
    cpuPercent: snapshot.process?.cpu?.utilizationPct ?? 0,
    heapUsagePct: snapshot.process?.memory?.heapUsagePct ?? 0,
    heapUsedMb: snapshot.process?.memory?.heapUsedMb ?? 0,
  };
  historySamples.push(sample);
  if (historySamples.length > MAX_HISTORY_SAMPLES) {
    historySamples.splice(0, historySamples.length - MAX_HISTORY_SAMPLES);
  }

  for (const comp of snapshot.components || []) {
    const prev = lastComponentStatus.get(comp.key);
    if (prev !== undefined && prev !== comp.status) {
      incidentHistory.unshift({
        id: `${comp.key}-${Date.now()}`,
        component: comp.name,
        componentKey: comp.key,
        previousStatus: prev,
        currentStatus: comp.status,
        severity:
          comp.status === "down"
            ? "critical"
            : comp.status === "degraded"
              ? "warning"
              : "info",
        message: comp.message,
        timestamp: snapshot.timestamp,
      });
      if (incidentHistory.length > MAX_INCIDENTS) {
        incidentHistory.length = MAX_INCIDENTS;
      }
    }
    lastComponentStatus.set(comp.key, comp.status);
  }
}

export async function runHealthProbe({
  settingsOverride = null,
  probesOverride = null,
} = {}) {
  const settings =
    settingsOverride || (await getPlatformSettings().catch(() => ({})));
  const callsEnabled = settings?.callsEnabled !== false;
  const aiEnabled = settings?.aiAssistantEnabled !== false;

  const probeTasks = probesOverride || [
    probeMongoDb(),
    probeRedis(),
    probeResendEmail(),
    probeGeminiAi({ aiEnabled }),
    probeCloudinary(),
    probeTurnServer({ callsEnabled }),
  ];

  const settled = await Promise.allSettled(probeTasks);
  const components = settled.map((res, idx) => {
    if (res.status === "fulfilled") return res.value;
    return {
      key: `component_${idx}`,
      name: `Component ${idx}`,
      status: "down",
      critical: false,
      enabled: true,
      latencyMs: null,
      checkedAt: new Date().toISOString(),
      message: "Health probe failed unexpectedly.",
      requiredEnvVars: [],
      guidance: null,
    };
  });

  const overall = computeOverallHealth(components, settings);
  const sys = collectSystemMetrics();
  const sock = collectSocketMetrics();
  const dbComp = components.find((c) => c.key === "mongodb");
  const byKey = Object.fromEntries(components.map((c) => [c.key, c]));

  const snapshot = {
    status: overall.status,
    reasons: overall.reasons,
    affectedCount: overall.affectedCount,
    timestamp: new Date().toISOString(),
    process: sys,
    database: {
      status: dbComp?.state || "unknown",
      pingOk: dbComp?.status === "healthy" || dbComp?.status === "degraded",
      latencyMs: dbComp?.latencyMs ?? null,
    },
    socketIo: sock,
    components,
    integrations: {
      geminiConfigured: byKey.gemini?.status === "healthy",
      cloudinaryConfigured: byKey.cloudinary?.status === "healthy",
      turnServerConfigured: byKey.turn?.status === "healthy",
      resendConfigured: byKey.resend?.status === "healthy",
      redisConfigured: byKey.redis?.status === "healthy",
    },
    featureFlags: {
      callsEnabled,
      aiAssistantEnabled: aiEnabled,
    },
  };

  recordHistoryAndIncidents(snapshot);
  cachedSnapshot = snapshot;
  cachedAt = Date.now();

  const statusChanged =
    lastOverallStatus !== null && lastOverallStatus !== snapshot.status;
  lastOverallStatus = snapshot.status;

  if (statusChanged) {
    try {
      const { emitAdminEvent } = await import("../socket/admin.socket.js");
      emitAdminEvent("admin:health", "system:health:status-changed", {
        status: snapshot.status,
        reasons: snapshot.reasons,
        affectedCount: snapshot.affectedCount,
        timestamp: snapshot.timestamp,
      });
    } catch {}
  }

  return snapshot;
}

export async function getSystemHealthSnapshot({ forceProbe = false } = {}) {
  const now = Date.now();
  if (!forceProbe && cachedSnapshot && now - cachedAt < CACHE_TTL_MS) {
    return { ...cachedSnapshot, cached: true };
  }
  if (inFlightProbe) {
    const res = await inFlightProbe;
    return { ...res, cached: false };
  }
  inFlightProbe = runHealthProbe().finally(() => {
    inFlightProbe = null;
  });
  const res = await inFlightProbe;
  return { ...res, cached: false };
}

export function getHealthHistory() {
  return [...historySamples];
}

export function getHealthIncidents() {
  return [...incidentHistory];
}

export function resetHealthMonitoringState() {
  historySamples.length = 0;
  incidentHistory.length = 0;
  lastComponentStatus.clear();
  lastOverallStatus = null;
  cachedSnapshot = null;
  cachedAt = 0;
}

export function startHealthSampler() {
  if (samplerTimer) return;
  samplerTimer = setInterval(() => {
    getSystemHealthSnapshot({ forceProbe: true }).catch(() => {});
  }, SAMPLE_INTERVAL_MS);
  if (typeof samplerTimer.unref === "function") {
    samplerTimer.unref();
  }
}

export function stopHealthSampler() {
  if (samplerTimer) {
    clearInterval(samplerTimer);
    samplerTimer = null;
  }
}
