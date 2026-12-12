import { createSign } from "node:crypto";
import fs from "node:fs";

const FCM_OAUTH_SCOPE = "https://www.googleapis.com/auth/firebase.messaging";
const DEFAULT_TOKEN_URI = "https://oauth2.googleapis.com/token";

let cachedAccessToken = null;
let cachedAccessTokenExpiresAtMs = 0;
let customTransport = null;

export const setFcmTransport = (transportFn) => {
  customTransport = typeof transportFn === "function" ? transportFn : null;
  cachedAccessToken = null;
  cachedAccessTokenExpiresAtMs = 0;
};

const b64url = (value) => Buffer.from(value).toString("base64url");

export const getFcmCredentials = () => {
  const inlineJson = process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim();
  if (inlineJson) {
    try {
      const parsed = JSON.parse(inlineJson);
      if (parsed.project_id && parsed.client_email && parsed.private_key) {
        return {
          projectId: String(parsed.project_id).trim(),
          clientEmail: String(parsed.client_email).trim(),
          privateKey: String(parsed.private_key).replace(/\\n/g, "\n"),
          tokenUri: parsed.token_uri || DEFAULT_TOKEN_URI,
        };
      }
    } catch {
      return null;
    }
  }

  const credPath = process.env.GOOGLE_APPLICATION_CREDENTIALS?.trim();
  if (credPath && fs.existsSync(credPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(credPath, "utf8"));
      if (parsed.project_id && parsed.client_email && parsed.private_key) {
        return {
          projectId: String(parsed.project_id).trim(),
          clientEmail: String(parsed.client_email).trim(),
          privateKey: String(parsed.private_key).replace(/\\n/g, "\n"),
          tokenUri: parsed.token_uri || DEFAULT_TOKEN_URI,
        };
      }
    } catch {
      return null;
    }
  }

  const projectId = process.env.FIREBASE_PROJECT_ID?.trim();
  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL?.trim();
  const rawPrivateKey = process.env.FIREBASE_PRIVATE_KEY?.trim();
  if (!projectId || !clientEmail || !rawPrivateKey) {
    return null;
  }

  return {
    projectId,
    clientEmail,
    privateKey: rawPrivateKey.replace(/\\n/g, "\n"),
    tokenUri: DEFAULT_TOKEN_URI,
  };
};

export const isFcmConfigured = () => Boolean(getFcmCredentials());

const createServiceAccountJwt = ({ clientEmail, privateKey, tokenUri }) => {
  const nowSec = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claim = b64url(
    JSON.stringify({
      iss: clientEmail,
      scope: FCM_OAUTH_SCOPE,
      aud: tokenUri,
      iat: nowSec,
      exp: nowSec + 3600,
    }),
  );
  const unsigned = `${header}.${claim}`;
  const signer = createSign("RSA-SHA256");
  signer.update(unsigned);
  signer.end();
  const signature = signer.sign(privateKey).toString("base64url");
  return `${unsigned}.${signature}`;
};

const getOAuthAccessToken = async (creds, fetchImpl) => {
  const nowMs = Date.now();
  if (cachedAccessToken && cachedAccessTokenExpiresAtMs - 60_000 > nowMs) {
    return cachedAccessToken;
  }

  const assertion = createServiceAccountJwt(creds);
  const body = new URLSearchParams({
    grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
    assertion,
  });

  const resp = await fetchImpl(creds.tokenUri, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString(),
    signal: AbortSignal.timeout(10000),
  });
  const json = await resp.json().catch(() => ({}));
  if (!resp.ok || !json?.access_token) {
    throw new Error(json?.error_description || json?.error || `OAuth HTTP ${resp.status}`);
  }

  const ttlMs = (Number(json.expires_in) || 3600) * 1000;
  cachedAccessToken = json.access_token;
  cachedAccessTokenExpiresAtMs = Date.now() + ttlMs;
  return cachedAccessToken;
};

const stringifyDataValues = (data = {}) => {
  const out = {};
  for (const [key, val] of Object.entries(data || {})) {
    if (val === undefined || val === null) continue;
    out[String(key)] = typeof val === "string" ? val : JSON.stringify(val);
  }
  return out;
};

export const buildFcmMessage = ({
  token,
  title,
  body,
  data = {},
  priority = "normal",
  collapseKey = null,
  androidChannelId = "chatty_messages_normal",
  ttlSeconds = 86400,
  platform = "android",
  silentDataOnly = false,
  soundEnabled = true,
  vibrationEnabled = true,
}) => {
  const isUrgentOrHigh =
    priority === "urgent" || priority === "critical" || priority === "high";
  const androidPriority = isUrgentOrHigh ? "HIGH" : "NORMAL";

  const dataMap = stringifyDataValues({
    ...data,
    title: title || "Chatty",
    body: body || "",
    priority,
    channelId: androidChannelId,
  });

  const message = {
    token,
    data: dataMap,
    android: {
      priority: androidPriority,
      ttl: `${Math.max(0, Number(ttlSeconds) || 0)}s`,
      ...(collapseKey ? { collapse_key: String(collapseKey).slice(0, 64) } : {}),
    },
  };

  if (!silentDataOnly) {
    message.notification = {
      title: title || "Chatty",
      body: body || "",
    };
    message.android.notification = {
      channel_id: androidChannelId || "chatty_messages_normal",
      ...(collapseKey ? { tag: String(collapseKey).slice(0, 64) } : {}),
      ...(soundEnabled ? { default_sound: true } : {}),
      ...(vibrationEnabled ? { default_vibrate_timings: true } : {}),
      notification_priority:
        priority === "urgent" || priority === "critical"
          ? "PRIORITY_MAX"
          : priority === "high"
            ? "PRIORITY_HIGH"
            : "PRIORITY_DEFAULT",
    };
  }

  if (platform === "ios") {
    message.apns = {
      headers: {
        ...(collapseKey ? { "apns-collapse-id": String(collapseKey).slice(0, 64) } : {}),
        "apns-priority": isUrgentOrHigh ? "10" : "5",
      },
      payload: {
        aps: {
          ...(silentDataOnly
            ? { "content-available": 1 }
            : {
                alert: { title: title || "Chatty", body: body || "" },
                ...(soundEnabled ? { sound: "default" } : {}),
              }),
          ...(priority === "urgent" || priority === "critical"
            ? { "interruption-level": "time-sensitive" }
            : {}),
        },
      },
    };
  }

  return { message };
};

const classifyPermanentFcmError = (statusCode, errorBody = {}) => {
  const details = Array.isArray(errorBody?.error?.details)
    ? errorBody.error.details
    : [];
  const fcmCode = details.find((d) => d?.errorCode)?.errorCode || "";
  const statusStr = errorBody?.error?.status || "";
  const msgStr = String(errorBody?.error?.message || "");

  if (
    statusCode === 404 ||
    statusCode === 410 ||
    fcmCode === "UNREGISTERED" ||
    fcmCode === "SENDER_ID_MISMATCH" ||
    statusStr === "UNREGISTERED" ||
    (statusCode === 400 &&
      /registration token|not a valid FCM registration token/i.test(msgStr))
  ) {
    return { permanentInvalid: true, reason: fcmCode || statusStr || msgStr || `HTTP ${statusCode}` };
  }

  return {
    permanentInvalid: false,
    reason: fcmCode || statusStr || msgStr || `HTTP ${statusCode}`,
  };
};

export const deliverFcmNotification = async ({
  token,
  title,
  body,
  data = {},
  priority = "normal",
  collapseKey = null,
  androidChannelId = "chatty_messages_normal",
  ttlSeconds = 86400,
  platform = "android",
  silentDataOnly = false,
}) => {
  if (!token) {
    return {
      ok: false,
      disabled: false,
      permanentInvalid: true,
      error: "Missing FCM device token.",
    };
  }

  const creds = getFcmCredentials();
  if (!creds && !customTransport) {
    return {
      ok: false,
      disabled: true,
      permanentInvalid: false,
      error: "FCM_NOT_CONFIGURED",
    };
  }

  const payload = buildFcmMessage({
    token,
    title,
    body,
    data,
    priority,
    collapseKey,
    androidChannelId,
    ttlSeconds,
    platform,
    silentDataOnly,
  });

  if (customTransport) {
    return customTransport({ token, payload, creds });
  }

  try {
    const accessToken = await getOAuthAccessToken(creds, fetch);
    const endpoint = `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(creds.projectId)}/messages:send`;
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(10000),
    });

    const json = await response.json().catch(() => ({}));
    if (response.ok) {
      return {
        ok: true,
        statusCode: response.status,
        messageId: json?.name || null,
        permanentInvalid: false,
      };
    }

    const classified = classifyPermanentFcmError(response.status, json);
    return {
      ok: false,
      statusCode: response.status,
      permanentInvalid: classified.permanentInvalid,
      error: classified.reason,
    };
  } catch (err) {
    return {
      ok: false,
      statusCode: 0,
      permanentInvalid: false,
      error: err?.message || "FCM request failed",
    };
  }
};

export default {
  setFcmTransport,
  getFcmCredentials,
  isFcmConfigured,
  buildFcmMessage,
  deliverFcmNotification,
};
