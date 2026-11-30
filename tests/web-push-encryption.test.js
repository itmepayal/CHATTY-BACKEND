import test from "node:test";
import assert from "node:assert/strict";
import { createECDH, randomBytes } from "node:crypto";
import { encryptPushPayload, sendPushToUser } from "../src/modules/notifications/services/web-push.service.js";
import User from "../src/modules/users/models/users.model.js";

test("encodes an encrypted aes128gcm push record for a P-256 subscription", () => {
  const client = createECDH("prime256v1"); client.generateKeys();
  const subscription = { keys: { p256dh: client.getPublicKey().toString("base64url"), auth: randomBytes(16).toString("base64url") } };
  const encrypted = encryptPushPayload(subscription, { title: "Reminder", body: "Call" });
  assert.equal(encrypted.length > 16 + 4 + 1 + 65 + 16, true);
  assert.equal(encrypted.readUInt32BE(16), 4096);
  assert.equal(encrypted[20], 65);
  assert.equal(encrypted[21], 4);
});

test("signs and sends a VAPID-authorized push when a subscription exists", async () => {
  const ecdh = createECDH("prime256v1"); ecdh.generateKeys();
  const previousEnv = { publicKey: process.env.VAPID_PUBLIC_KEY, privateKey: process.env.VAPID_PRIVATE_KEY };
  const previousFind = User.findById; const previousFetch = globalThis.fetch;
  process.env.VAPID_PUBLIC_KEY = ecdh.getPublicKey().toString("base64url");
  process.env.VAPID_PRIVATE_KEY = ecdh.getPrivateKey().toString("base64url");
  const client = createECDH("prime256v1"); client.generateKeys();
  User.findById = () => ({ select() { return this; }, async lean() { return { notificationPreferences: { pushSubscriptions: [{ endpoint: "https://push.example.test/send", keys: { p256dh: client.getPublicKey().toString("base64url"), auth: randomBytes(16).toString("base64url") } }] } }; } });
  let sentRequest;
  globalThis.fetch = async (_url, request) => { sentRequest = request; return { ok: true, status: 201 }; };
  try {
    const result = await sendPushToUser("user-1", { title: "Reminder", body: "Call" });
    assert.equal(result.sent, 1);
    assert.match(sentRequest.headers.Authorization, /^vapid t=.+, k=.+$/);
    assert.equal(sentRequest.headers["Content-Encoding"], "aes128gcm");
  } finally {
    User.findById = previousFind; globalThis.fetch = previousFetch;
    if (previousEnv.publicKey === undefined) delete process.env.VAPID_PUBLIC_KEY; else process.env.VAPID_PUBLIC_KEY = previousEnv.publicKey;
    if (previousEnv.privateKey === undefined) delete process.env.VAPID_PRIVATE_KEY; else process.env.VAPID_PRIVATE_KEY = previousEnv.privateKey;
  }
});
