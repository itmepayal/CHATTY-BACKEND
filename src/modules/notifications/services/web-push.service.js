import { createHmac, createCipheriv, createECDH, createPrivateKey, randomBytes, sign } from "node:crypto";
import User from "../../users/models/users.model.js";

const b64 = (value) => Buffer.from(value, "base64url");
const b64url = (value) => Buffer.from(value).toString("base64url");
const hmac = (key, data) => createHmac("sha256", key).update(data).digest();
const hkdfExpand = (prk, info, length) => { let previous = Buffer.alloc(0); const chunks = []; for (let counter = 1; Buffer.concat(chunks).length < length; counter += 1) { previous = hmac(prk, Buffer.concat([previous, info, Buffer.from([counter])])); chunks.push(previous); } return Buffer.concat(chunks).subarray(0, length); };
const p256Point = (jwk) => Buffer.concat([Buffer.from([4]), b64(jwk.x), b64(jwk.y)]);

const vapidKeys = () => {
  const publicKey = process.env.VAPID_PUBLIC_KEY?.trim(); const privateKey = process.env.VAPID_PRIVATE_KEY?.trim();
  if (!publicKey || !privateKey) return null;
  const point = b64(publicKey); if (point.length !== 65 || point[0] !== 4) throw new Error("VAPID_PUBLIC_KEY must be an uncompressed P-256 public key encoded as base64url.");
  return { publicKey, jwk: { kty: "EC", crv: "P-256", x: b64url(point.subarray(1, 33)), y: b64url(point.subarray(33, 65)), d: privateKey } };
};

const makeVapidToken = (audience, keys) => {
  const header = b64url(JSON.stringify({ typ: "JWT", alg: "ES256" }));
  const payload = b64url(JSON.stringify({ aud: audience, exp: Math.floor(Date.now() / 1000) + 12 * 60 * 60, sub: process.env.VAPID_SUBJECT || "mailto:admin@chatty.local" }));
  const unsigned = `${header}.${payload}`;
  const privateKey = createPrivateKey({ key: keys.jwk, format: "jwk" });
  return `${unsigned}.${sign("sha256", Buffer.from(unsigned), { key: privateKey, dsaEncoding: "ieee-p1363" }).toString("base64url")}`;
};

export const encryptPushPayload = (subscription, payload) => {
  const uaPublic = b64(subscription.keys.p256dh); const authSecret = b64(subscription.keys.auth);
  const ecdh = createECDH("prime256v1"); ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey(); const sharedSecret = ecdh.computeSecret(uaPublic);
  const keyInfo = Buffer.concat([Buffer.from("WebPush: info\0"), uaPublic, asPublic]);
  const ikm = hkdfExpand(hmac(authSecret, sharedSecret), keyInfo, 32);
  const salt = randomBytes(16);
  const prk = hmac(salt, ikm);
  const cek = hkdfExpand(prk, Buffer.from("Content-Encoding: aes128gcm\0"), 16);
  const nonce = hkdfExpand(prk, Buffer.from("Content-Encoding: nonce\0"), 12);
  const cipher = createCipheriv("aes-128-gcm", cek, nonce);
  const encrypted = Buffer.concat([cipher.update(Buffer.concat([Buffer.from(JSON.stringify(payload)), Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const rs = Buffer.alloc(4); rs.writeUInt32BE(4096);
  return Buffer.concat([salt, rs, Buffer.from([asPublic.length]), asPublic, encrypted]);
};

export const sendPushToUser = async (userId, payload) => {
  const keys = vapidKeys(); if (!keys) return { sent: 0, disabled: true };
  const user = await User.findById(userId).select("notificationPreferences.pushSubscriptions notificationPreferences.pushNotifications").lean();
  if (user?.notificationPreferences?.pushNotifications === false) return { sent: 0, disabled: true };
  const subscriptions = user?.notificationPreferences?.pushSubscriptions || []; let sent = 0;
  for (const subscription of subscriptions) {
    try {
      const endpoint = new URL(subscription.endpoint);
      const body = encryptPushPayload(subscription, payload);
      const token = makeVapidToken(endpoint.origin, keys);
      const response = await fetch(subscription.endpoint, { method: "POST", headers: { Authorization: `vapid t=${token}, k=${keys.publicKey}`, "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream", TTL: "86400", Urgency: "high" }, body, signal: AbortSignal.timeout(10000) });
      if (response.status === 404 || response.status === 410) await User.updateOne({ _id: userId }, { $pull: { "notificationPreferences.pushSubscriptions": { endpoint: subscription.endpoint } } });
      else if (response.ok) sent += 1;
      else console.warn("[WebPush] Provider rejected reminder push with status", response.status);
    } catch (error) { console.warn("[WebPush] Reminder push delivery failed:", error?.message || error); }
  }
  return { sent, disabled: false };
};

export const getVapidPublicKey = () => process.env.VAPID_PUBLIC_KEY?.trim() || null;
