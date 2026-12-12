const EXPO_PUSH_ENDPOINT = "https://exp.host/--/api/v2/push/send";

let customExpoTransport = null;

export const setExpoPushTransport = (transportFn) => {
  customExpoTransport = typeof transportFn === "function" ? transportFn : null;
};

export const isExpoPushToken = (token) => {
  if (typeof token !== "string") return false;
  const trimmed = token.trim();
  return /^(ExponentPushToken|ExpoPushToken)\[[^\]]+\]$/.test(trimmed);
};

export const buildExpoPushMessage = ({
  token,
  title,
  body,
  data = {},
  priority = "high",
  channelId = "chatty_security_high",
  sound = "default",
  ttlSeconds = 300,
}) => {
  const isHigh =
    priority === "urgent" || priority === "critical" || priority === "high";
  return {
    to: String(token).trim(),
    title: title || "Chatty",
    body: body || "",
    data: data && typeof data === "object" ? data : {},
    sound,
    priority: isHigh ? "high" : "normal",
    channelId: channelId || "chatty_security_high",
    ttl: Math.max(0, Number(ttlSeconds) || 300),
  };
};

export const deliverExpoPushNotification = async ({
  token,
  title,
  body,
  data = {},
  priority = "high",
  channelId = "chatty_security_high",
  sound = "default",
  ttlSeconds = 300,
}) => {
  if (!token || !isExpoPushToken(token)) {
    return {
      ok: false,
      permanentInvalid: true,
      error: "Invalid or missing Expo push token.",
    };
  }

  const message = buildExpoPushMessage({
    token,
    title,
    body,
    data,
    priority,
    channelId,
    sound,
    ttlSeconds,
  });

  if (customExpoTransport) {
    return customExpoTransport({ token, message });
  }

  try {
    const headers = {
      Accept: "application/json",
      "Accept-encoding": "gzip, deflate",
      "Content-Type": "application/json",
    };
    const expoAccessToken = process.env.EXPO_ACCESS_TOKEN?.trim();
    if (expoAccessToken) {
      headers.Authorization = `Bearer ${expoAccessToken}`;
    }

    const response = await fetch(EXPO_PUSH_ENDPOINT, {
      method: "POST",
      headers,
      body: JSON.stringify(message),
      signal: AbortSignal.timeout(10000),
    });

    const json = await response.json().catch(() => ({}));
    const ticket = Array.isArray(json?.data) ? json.data[0] : json?.data;

    if (response.ok && ticket?.status === "ok") {
      return {
        ok: true,
        statusCode: response.status,
        messageId: ticket.id || null,
        permanentInvalid: false,
      };
    }

    const errCode = ticket?.details?.error || json?.errors?.[0]?.code || "";
    const errMessage =
      ticket?.message ||
      json?.errors?.[0]?.message ||
      `Expo push HTTP ${response.status}`;

    const permanentInvalid =
      errCode === "DeviceNotRegistered" ||
      errCode === "InvalidCredentials" ||
      response.status === 400;

    return {
      ok: false,
      statusCode: response.status,
      permanentInvalid,
      error: errCode ? `${errCode}: ${errMessage}` : errMessage,
    };
  } catch (err) {
    return {
      ok: false,
      statusCode: 0,
      permanentInvalid: false,
      error: err?.message || "Expo push request failed",
    };
  }
};

export default {
  setExpoPushTransport,
  isExpoPushToken,
  buildExpoPushMessage,
  deliverExpoPushNotification,
};
