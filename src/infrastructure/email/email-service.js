import { Resend } from "resend";
import {
  clientUrl,
  appSchemeUrl,
} from "../../shared/constants/app.constants.js";

export const VERIFIED_SENDING_DOMAIN = "send.itspayal.in";
export const DEFAULT_EMAIL_FROM = `Chatty <noreply@${VERIFIED_SENDING_DOMAIN}>`;
export const DEFAULT_REPLY_TO = `support@${VERIFIED_SENDING_DOMAIN}`;

export const EMAIL_ERROR_CODES = Object.freeze({
  NOT_CONFIGURED: "EMAIL_NOT_CONFIGURED",
  KEY_REJECTED: "EMAIL_KEY_REJECTED",
  DOMAIN_NOT_VERIFIED_FOR_KEY: "EMAIL_DOMAIN_NOT_VERIFIED_FOR_KEY",
  FROM_INVALID: "EMAIL_FROM_INVALID",
  RATE_LIMITED: "EMAIL_RATE_LIMITED",
  PROVIDER_UNAVAILABLE: "EMAIL_PROVIDER_UNAVAILABLE",
});

export class EmailServiceError extends Error {
  constructor(code, message, { statusCode = 502, retryable = false } = {}) {
    super(message);
    this.name = "EmailServiceError";
    this.code = code;
    this.statusCode = statusCode;
    this.retryable = retryable;
  }
}

export function escapeHtml(input) {
  return String(input ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function validateDeepLink(deepLink) {
  const raw = String(deepLink || "").trim();
  if (!raw) {
    throw new Error("Deep link URL is required.");
  }
  const appSchemeProto = String(appSchemeUrl || "chatty://")
    .split(":")[0]
    .toLowerCase();
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error("Invalid deep link URL.");
  }
  const proto = parsed.protocol.replace(/:$/, "").toLowerCase();
  if (proto !== "https" && proto !== appSchemeProto) {
    throw new Error(`Disallowed deep link protocol: ${proto}`);
  }
  return parsed.toString();
}

export function getFromAddress() {
  const raw = process.env.EMAIL_FROM;
  if (typeof raw === "string" && raw.trim().length > 0) {
    return raw.trim();
  }
  return DEFAULT_EMAIL_FROM;
}

export function getReplyToAddress() {
  const raw = process.env.EMAIL_REPLY_TO;
  if (typeof raw === "string" && raw.trim().length > 0) {
    return raw.trim();
  }
  return DEFAULT_REPLY_TO;
}

export function validateFromAddress(fromAddress = getFromAddress()) {
  const trimmed = String(fromAddress || "").trim();
  const match = trimmed.match(/^[^<>]+<\s*([^<>\s@]+@([^<>\s@]+))\s*>$/);
  if (!match) {
    return {
      valid: false,
      address: trimmed,
      domain: null,
      reason: `EMAIL_FROM must use "Name <email@${VERIFIED_SENDING_DOMAIN}>" format.`,
    };
  }
  const domain = match[2].toLowerCase();
  if (domain === "gmail.com" || domain !== VERIFIED_SENDING_DOMAIN) {
    return {
      valid: false,
      address: trimmed,
      domain,
      reason: `EMAIL_FROM domain must be ${VERIFIED_SENDING_DOMAIN} (got ${domain}).`,
    };
  }
  return { valid: true, address: trimmed, domain, reason: null };
}

let cachedClient = null;
let cachedKey = null;

export function getResend(overrideClient = null) {
  if (overrideClient) return overrideClient;
  const key = String(process.env.RESEND_API_KEY || "").trim();
  if (!key) {
    throw new EmailServiceError(
      EMAIL_ERROR_CODES.NOT_CONFIGURED,
      "RESEND_API_KEY is not configured.",
      { statusCode: 503, retryable: false },
    );
  }
  if (!cachedClient || cachedKey !== key) {
    cachedClient = new Resend(key);
    cachedKey = key;
  }
  return cachedClient;
}

export function mapResendError(err) {
  if (err instanceof EmailServiceError) return err;

  const status = Number(err?.statusCode ?? err?.status ?? 0);
  const msg = String(err?.message || err?.name || "Email provider error");
  const lower = msg.toLowerCase();

  if (
    status === 403 &&
    (lower.includes("only send testing emails") ||
      lower.includes("verify a domain") ||
      lower.includes("domain is not verified"))
  ) {
    return new EmailServiceError(
      EMAIL_ERROR_CODES.DOMAIN_NOT_VERIFIED_FOR_KEY,
      "Sending domain is not verified for this Resend API key.",
      { statusCode: 502, retryable: false },
    );
  }

  if (
    status === 401 ||
    status === 403 ||
    lower.includes("api key is invalid")
  ) {
    return new EmailServiceError(
      EMAIL_ERROR_CODES.KEY_REJECTED,
      "Resend API key was rejected or lacks permission.",
      { statusCode: 502, retryable: false },
    );
  }

  if (
    status === 422 ||
    lower.includes("invalid `from`") ||
    lower.includes("invalid from")
  ) {
    return new EmailServiceError(
      EMAIL_ERROR_CODES.FROM_INVALID,
      "Invalid sender (FROM) address.",
      { statusCode: 422, retryable: false },
    );
  }

  if (status === 429 || lower.includes("rate limit")) {
    return new EmailServiceError(
      EMAIL_ERROR_CODES.RATE_LIMITED,
      "Email provider rate limit exceeded.",
      { statusCode: 429, retryable: true },
    );
  }

  return new EmailServiceError(
    EMAIL_ERROR_CODES.PROVIDER_UNAVAILABLE,
    "Email provider is temporarily unavailable.",
    { statusCode: 503, retryable: true },
  );
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function sendWithRetry(
  sendFn,
  { maxRetries = 3, baseDelayMs = 300 } = {},
) {
  let attempt = 0;
  let lastError = null;
  while (attempt <= maxRetries) {
    try {
      return await sendFn();
    } catch (err) {
      const mapped = mapResendError(err);
      lastError = mapped;
      if (!mapped.retryable || attempt === maxRetries) {
        throw mapped;
      }
      const delay = baseDelayMs * Math.pow(2, attempt);
      if (delay > 0) await sleep(delay);
      attempt += 1;
    }
  }
  throw lastError;
}

async function dispatchResendEmail(payload, opts = {}) {
  const fromCheck = validateFromAddress(getFromAddress());
  if (!fromCheck.valid) {
    throw new EmailServiceError(
      EMAIL_ERROR_CODES.FROM_INVALID,
      fromCheck.reason,
      { statusCode: 422, retryable: false },
    );
  }

  const resend = getResend(opts.resendClient);
  return sendWithRetry(
    async () => {
      const result = await resend.emails.send({
        from: fromCheck.address,
        replyTo: getReplyToAddress(),
        ...payload,
      });
      if (result?.error) {
        throw mapResendError(result.error);
      }
      return result;
    },
    {
      maxRetries: opts.maxRetries ?? 3,
      baseDelayMs: opts.baseDelayMs ?? 300,
    },
  );
}

let startupValidated = false;
export function validateEmailConfigOnStartup() {
  if (startupValidated) return;
  startupValidated = true;

  const key = String(process.env.RESEND_API_KEY || "").trim();
  const fromCheck = validateFromAddress(getFromAddress());

  if (!key) {
    console.warn(
      "[email] Warning: RESEND_API_KEY is not configured. Email delivery will fail with EMAIL_NOT_CONFIGURED.",
    );
  } else {
    const prefix = key.slice(0, 3);
    if (!fromCheck.valid) {
      console.warn(
        `[email] Warning: Key (${prefix}***) configured, but EMAIL_FROM is invalid: ${fromCheck.reason}`,
      );
    }
  }
}

export async function getEmailHealth({
  live = true,
  resendClientOverride = null,
} = {}) {
  const key = String(process.env.RESEND_API_KEY || "").trim();
  const configured = Boolean(key);
  const fromAddress = getFromAddress();
  const fromCheck = validateFromAddress(fromAddress);
  const checkedAt = new Date().toISOString();

  if (!configured) {
    return {
      status: "misconfigured",
      configured: false,
      fromValid: fromCheck.valid,
      fromAddress,
      domainVerified: false,
      errorCode: EMAIL_ERROR_CODES.NOT_CONFIGURED,
      message: "RESEND_API_KEY is missing from server environment.",
      checkedAt,
    };
  }

  if (!fromCheck.valid) {
    return {
      status: "misconfigured",
      configured: true,
      fromValid: false,
      fromAddress,
      domainVerified: false,
      errorCode: EMAIL_ERROR_CODES.FROM_INVALID,
      message: fromCheck.reason,
      checkedAt,
    };
  }

  if (!live) {
    return {
      status: "healthy",
      configured: true,
      fromValid: true,
      fromAddress,
      domainVerified: null,
      errorCode: null,
      message: "Email configuration is valid.",
      checkedAt,
    };
  }

  try {
    const resend = getResend(resendClientOverride);
    const listRes = await resend.domains.list();
    if (listRes?.error) {
      throw mapResendError(listRes.error);
    }
    const domains = Array.isArray(listRes?.data?.data)
      ? listRes.data.data
      : Array.isArray(listRes?.data)
        ? listRes.data
        : [];

    const matched = domains.find(
      (d) => String(d?.name || "").toLowerCase() === VERIFIED_SENDING_DOMAIN,
    );
    const domainVerified = Boolean(
      matched && String(matched.status || "").toLowerCase() === "verified",
    );

    if (!domainVerified) {
      return {
        status: "misconfigured",
        configured: true,
        fromValid: true,
        fromAddress,
        domainVerified: false,
        errorCode: EMAIL_ERROR_CODES.DOMAIN_NOT_VERIFIED_FOR_KEY,
        message: `Sending domain ${VERIFIED_SENDING_DOMAIN} is not verified under this API key.`,
        checkedAt,
      };
    }

    return {
      status: "healthy",
      configured: true,
      fromValid: true,
      fromAddress,
      domainVerified: true,
      errorCode: null,
      message: `Verified and ready (${VERIFIED_SENDING_DOMAIN}).`,
      checkedAt,
    };
  } catch (err) {
    const mapped = mapResendError(err);
    const isDown =
      mapped.code === EMAIL_ERROR_CODES.PROVIDER_UNAVAILABLE ||
      mapped.code === EMAIL_ERROR_CODES.RATE_LIMITED;
    return {
      status: isDown ? "provider_down" : "misconfigured",
      configured: true,
      fromValid: true,
      fromAddress,
      domainVerified: false,
      errorCode: mapped.code,
      message: mapped.message,
      checkedAt,
    };
  }
}

export async function sendPasswordResetEmail(
  toEmail,
  resetUrl,
  { expiresInText = "30 minutes", ...opts } = {},
) {
  return dispatchResendEmail(
    {
      to: toEmail,
      subject: "Reset your Chatty password",
      html: passwordResetHtml(resetUrl, expiresInText),
      text: passwordResetText(resetUrl, expiresInText),
    },
    opts,
  );
}

function passwordResetHtml(resetUrl, expiresInText = "30 minutes") {
  const safeUrl = escapeHtml(resetUrl);
  const safeExpiry = escapeHtml(expiresInText);
  return /* html */ `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Reset your Chatty password</title>
</head>
<body style="margin:0;padding:0;background:#0b0914;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#e2e8f0;">
  <table width="100%" cellpadding="0" cellspacing="0" role="presentation" style="background:#0b0914;padding:40px 16px;">
    <tr>
      <td align="center">
        <table width="100%" style="max-width:520px;background:#1a1625;border:1px solid #2d2441;border-radius:16px;overflow:hidden;" cellpadding="0" cellspacing="0" role="presentation">
          <tr>
            <td style="background:linear-gradient(135deg,#7c3aed,#a855f7,#ec4899);padding:28px 32px;text-align:center;">
              <p style="margin:0;font-size:28px;font-weight:900;color:#ffffff;letter-spacing:-0.5px;">Chatty</p>
              <p style="margin:6px 0 0;font-size:13px;color:rgba(255,255,255,0.75);">Baat karo, bina ruke</p>
            </td>
          </tr>
          <tr>
            <td style="padding:36px 32px 28px;">
              <h1 style="margin:0 0 12px;font-size:22px;font-weight:700;color:#f1f5f9;">Reset your password</h1>
              <p style="margin:0 0 24px;font-size:15px;line-height:1.6;color:#94a3b8;">
                We received a request to reset the password for your Chatty account. Click the button below within the next <strong style="color:#e2e8f0;">${safeExpiry}</strong> — after that the link expires.
              </p>
              <table cellpadding="0" cellspacing="0" role="presentation" style="margin:0 auto 28px;">
                <tr>
                  <td style="border-radius:12px;background:linear-gradient(135deg,#7c3aed,#a855f7);">
                    <a href="${safeUrl}"
                       target="_blank"
                       rel="noopener noreferrer"
                       style="display:inline-block;padding:14px 32px;font-size:15px;font-weight:700;color:#ffffff;text-decoration:none;border-radius:12px;letter-spacing:0.2px;">
                      Reset my password
                    </a>
                  </td>
                </tr>
              </table>
              <p style="margin:0 0 8px;font-size:13px;color:#64748b;">If the button above doesn't work, copy and paste this link into your browser:</p>
              <p style="margin:0 0 28px;word-break:break-all;font-size:12px;color:#7c3aed;">${safeUrl}</p>
              <table cellpadding="0" cellspacing="0" role="presentation" style="width:100%;background:#0f0c1a;border:1px solid #2d2441;border-radius:10px;">
                <tr>
                  <td style="padding:16px;">
                    <p style="margin:0 0 6px;font-size:13px;font-weight:600;color:#a78bfa;">&#128274; Didn't request this?</p>
                    <p style="margin:0;font-size:13px;line-height:1.5;color:#64748b;">If you didn't ask for a password reset, you can safely ignore this email. Your account remains secure.</p>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="padding:16px 32px 28px;text-align:center;border-top:1px solid #2d2441;">
              <p style="margin:0;font-size:12px;color:#475569;">
                This link expires in ${safeExpiry} &bull; Chatty &copy; ${new Date().getFullYear()}
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

function passwordResetText(resetUrl, expiresInText = "30 minutes") {
  return `
Chatty — Reset your password
━━━━━━━━━━━━━━━━━━━━━━━━━━━━

We received a request to reset your Chatty account password.

Open the link below to set a new password (valid for ${expiresInText}):

${resetUrl}

If you didn't request this, you can safely ignore this email.
Your account remains secure.

— The Chatty team
`.trim();
}

export async function sendLoginAlertEmail(toEmail, info, opts = {}) {
  const sessionsUrl = `${clientUrl}/profile?tab=security`;
  try {
    await dispatchResendEmail(
      {
        to: toEmail,
        subject: "New sign-in to your Chatty account",
        html: loginAlertHtml(info, sessionsUrl),
        text: loginAlertText(info, sessionsUrl),
      },
      opts,
    );
  } catch (err) {
    console.error("[email] login alert failed:", err?.code || err?.message);
  }
}

function loginAlertHtml({ deviceLabel, location, time }, sessionsUrl) {
  const safeDevice = escapeHtml(deviceLabel);
  const safeLocation = escapeHtml(location);
  const safeTime = escapeHtml(time);
  const safeSessionsUrl = escapeHtml(sessionsUrl);

  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"/><meta name="viewport" content="width=device-width,initial-scale=1.0"/><title>New sign-in to Chatty</title></head>
<body style="margin:0;padding:0;background:#0b0914;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#e2e8f0;">
  <table width="100%" cellpadding="0" cellspacing="0" style="padding:40px 16px;">
    <tr><td align="center">
      <table width="100%" style="max-width:520px;background:#1a1625;border:1px solid #2d2441;border-radius:16px;overflow:hidden;" cellpadding="0" cellspacing="0">
        <tr><td style="background:linear-gradient(135deg,#7c3aed,#a855f7,#ec4899);padding:28px 32px;text-align:center;">
          <p style="margin:0;font-size:28px;font-weight:900;color:#fff;">Chatty</p>
          <p style="margin:6px 0 0;font-size:13px;color:rgba(255,255,255,.75);">Security alert</p>
        </td></tr>
        <tr><td style="padding:36px 32px 28px;">
          <h1 style="margin:0 0 12px;font-size:22px;font-weight:700;color:#f1f5f9;">New sign-in detected</h1>
          <p style="margin:0 0 24px;font-size:15px;line-height:1.6;color:#94a3b8;">We noticed a sign-in to your Chatty account. Here are the details:</p>
          <table width="100%" cellpadding="0" cellspacing="0" style="background:#241e35;border:1px solid #3d3158;border-radius:12px;margin-bottom:24px;">
            <tr><td style="padding:20px 24px;">
              <table width="100%" cellpadding="0" cellspacing="0">
                <tr><td style="padding:5px 0;font-size:13px;color:#64748b;width:90px;">Device</td><td style="font-size:14px;color:#e2e8f0;font-weight:600;">${safeDevice}</td></tr>
                <tr><td style="padding:5px 0;font-size:13px;color:#64748b;">Location</td><td style="font-size:14px;color:#e2e8f0;font-weight:600;">${safeLocation}</td></tr>
                <tr><td style="padding:5px 0;font-size:13px;color:#64748b;">Time</td><td style="font-size:14px;color:#e2e8f0;font-weight:600;">${safeTime}</td></tr>
              </table>
            </td></tr>
          </table>
          <p style="margin:0 0 24px;font-size:14px;line-height:1.6;color:#94a3b8;"><strong style="color:#fbbf24;">If this was you</strong>, no action needed. <strong style="color:#f87171;">If this wasn't you</strong>, review your sessions immediately.</p>
          <table cellpadding="0" cellspacing="0" style="margin:0 auto 28px;"><tr>
            <td style="border-radius:12px;background:linear-gradient(135deg,#7c3aed,#a855f7);">
              <a href="${safeSessionsUrl}" target="_blank" rel="noopener noreferrer" style="display:inline-block;padding:14px 32px;font-size:15px;font-weight:700;color:#fff;text-decoration:none;border-radius:12px;">Review active sessions</a>
            </td>
          </tr></table>
        </td></tr>
        <tr><td style="padding:20px 32px;border-top:1px solid #2d2441;text-align:center;">
          <p style="margin:0;font-size:12px;color:#475569;">You received this because login alerts are enabled on your account.</p>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`.trim();
}

function loginAlertText({ deviceLabel, location, time }, sessionsUrl) {
  return `New Chatty sign-in detected\n\nDevice:   ${deviceLabel}\nLocation: ${location}\nTime:     ${time}\n\nIf this was you, no action is needed.\nIf this wasn't you, review your active sessions:\n${sessionsUrl}\n\n— The Chatty team`.trim();
}

export function openAppPageHtml(deepLink) {
  const validated = validateDeepLink(deepLink);
  const safeAttr = escapeHtml(validated);
  const safeScript = JSON.stringify(validated).replace(/</g, "\\u003c");

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta http-equiv="refresh" content="0;url=${safeAttr}" />
    <title>Opening Chatty…</title>
  </head>
  <body style="margin:0;padding:48px 16px;background:#0b0914;color:#e2e8f0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;text-align:center;">
    <h3 style="margin:0 0 8px;font-size:20px;">Opening the app…</h3>
    <p style="margin:0 0 24px;font-size:14px;color:#94a3b8;">
      If the app didn't open, tap the button below.
    </p>
    <a href="${safeAttr}"
       rel="noopener noreferrer"
       style="display:inline-block;padding:14px 32px;background:linear-gradient(135deg,#7c3aed,#a855f7);color:#ffffff;border-radius:12px;text-decoration:none;font-size:15px;font-weight:700;">
      Open app
    </a>
    <script>window.location.replace(${safeScript});</script>
  </body>
</html>`;
}

function adminInvitationHtml({
  inviteUrl,
  inviterEmail,
  rolesText,
  expiresHours,
  require2FA,
}) {
  const safeUrl = escapeHtml(inviteUrl);
  const safeInviter = escapeHtml(inviterEmail);
  const safeRoles = escapeHtml(rolesText);
  const safeHours = escapeHtml(expiresHours);

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>You are invited as a Chatty Administrator</title>
</head>
<body style="margin:0;padding:0;background:#0b0914;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#e2e8f0;">
  <table width="100%" cellpadding="0" cellspacing="0" role="presentation" style="background:#0b0914;padding:40px 16px;">
    <tr>
      <td align="center">
        <table width="100%" style="max-width:520px;background:#1a1625;border:1px solid #2d2441;border-radius:16px;overflow:hidden;" cellpadding="0" cellspacing="0" role="presentation">
          <tr>
            <td style="background:linear-gradient(135deg,#7c3aed,#a855f7,#ec4899);padding:28px 32px;text-align:center;">
              <p style="margin:0;font-size:28px;font-weight:900;color:#ffffff;letter-spacing:-0.5px;">Chatty</p>
              <p style="margin:6px 0 0;font-size:13px;color:rgba(255,255,255,0.75);">Administrative Console Invitation</p>
            </td>
          </tr>
          <tr>
            <td style="padding:36px 32px 28px;">
              <h1 style="margin:0 0 12px;font-size:22px;font-weight:700;color:#f1f5f9;">You are invited to Chatty Admin</h1>
              <p style="margin:0 0 20px;font-size:15px;line-height:1.6;color:#94a3b8;">
                <strong style="color:#e2e8f0;">${safeInviter}</strong> has invited you to join the Chatty Admin Console with assigned roles:
                <strong style="color:#e2e8f0;">${safeRoles}</strong>.
              </p>
              <table cellpadding="0" cellspacing="0" role="presentation" style="margin:0 auto 24px;">
                <tr>
                  <td style="border-radius:12px;background:linear-gradient(135deg,#7c3aed,#a855f7);">
                    <a href="${safeUrl}"
                       target="_blank"
                       rel="noopener noreferrer"
                       style="display:inline-block;padding:14px 32px;font-size:15px;font-weight:700;color:#ffffff;text-decoration:none;border-radius:12px;">
                      Accept Admin Invitation
                    </a>
                  </td>
                </tr>
              </table>
              <p style="margin:0 0 8px;font-size:13px;color:#64748b;">If the button above doesn't work, copy and paste this single-use link:</p>
              <p style="margin:0 0 20px;word-break:break-all;font-size:12px;color:#7c3aed;">${safeUrl}</p>
              ${
                require2FA
                  ? `<table cellpadding="0" cellspacing="0" role="presentation" style="width:100%;background:#0f0c1a;border:1px solid #2d2441;border-radius:10px;">
                      <tr>
                        <td style="padding:16px;">
                          <p style="margin:0 0 4px;font-size:13px;font-weight:600;color:#a78bfa;">&#128274; Two-Factor Authentication Required</p>
                          <p style="margin:0;font-size:13px;line-height:1.5;color:#64748b;">Two-factor authentication (TOTP) enrollment is required on your first administrative login.</p>
                        </td>
                      </tr>
                    </table>`
                  : ""
              }
            </td>
          </tr>
          <tr>
            <td style="padding:16px 32px 28px;text-align:center;border-top:1px solid #2d2441;">
              <p style="margin:0;font-size:12px;color:#475569;">
                This single-use link expires in ${safeHours} hours &bull; Chatty &copy; ${new Date().getFullYear()}
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

export async function sendAdminInvitationEmail(
  toEmail,
  {
    inviteUrl,
    inviterEmail,
    roles = [],
    expiresHours = 48,
    require2FA = true,
    ...opts
  },
) {
  const safeRoles =
    Array.isArray(roles) && roles.length ? roles.join(", ") : "admin";
  return dispatchResendEmail(
    {
      to: toEmail,
      subject: "You are invited as a Chatty Administrator",
      html: adminInvitationHtml({
        inviteUrl,
        inviterEmail,
        rolesText: safeRoles,
        expiresHours,
        require2FA,
      }),
      text: `You have been invited by ${inviterEmail} as a Chatty Administrator (${safeRoles}).${
        require2FA ? " 2FA setup is required on your first login." : ""
      } Accept within ${expiresHours}h: ${inviteUrl}`,
    },
    opts,
  );
}
