import test from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import { setupTestEnvironment, teardownTestEnvironment } from "./test-env.js";
import { createAndLoginUsers } from "./auth-helper.js";
import User from "../src/modules/users/models/users.model.js";

const subtle = globalThis.crypto.subtle;
const ECDH_ALGO = { name: "ECDH", namedCurve: "P-256" };
const b64 = (buf) => Buffer.from(buf).toString("base64");

async function genKey() {
  const pair = await subtle.generateKey(ECDH_ALGO, true, ["deriveBits"]);
  return {
    pair,
    publicJwk: await subtle.exportKey("jwk", pair.publicKey),
  };
}

test("Backend E2EE Phase 3 Fixes: encryptionVersion, encryptedKey->wrappedKey, formatReply E2EE fields, PUT /users/me/public-key sync", async () => {
  const env = await setupTestEnvironment();
  try {
  const app = env.app;
  const users = await createAndLoginUsers(app, env.port);
  await User.updateMany({}, {
    $unset: {
      publicKey: 1,
      publicKeyUpdatedAt: 1,
      encryptedPrivateKey: 1,
      e2eeBackupVersion: 1,
      e2eeBackupUpdatedAt: 1,
    },
  });
  const alice = users.alice;
  const bob = users.bob;
  const aliceId = String(alice.user._id);
  const bobId = String(bob.user._id);

  const aliceKey = await genKey();
  const bobKey = await genKey();

  await request(app)
    .post("/api/v1/e2ee/keys")
    .set("Cookie", alice.cookies)
    .send({
      publicKey: aliceKey.publicJwk,
      encryptedPrivateKey: "aliceEncryptedBackupPayload1234567890",
      backupVersion: 1,
    })
    .expect(201);

  await request(app)
    .post("/api/v1/e2ee/devices")
    .set("Cookie", alice.cookies)
    .send({
      deviceId: "alice-dev-1",
      publicKey: aliceKey.publicJwk,
      deviceName: "Alice Phone",
    })
    .expect(201);

  await request(app)
    .post("/api/v1/e2ee/keys")
    .set("Cookie", bob.cookies)
    .send({
      publicKey: bobKey.publicJwk,
      encryptedPrivateKey: "bobEncryptedBackupPayload1234567890",
      backupVersion: 1,
    })
    .expect(201);

  // 1. PUT /users/me/public-key rejects silent desync when active DeviceKey differs
  const newKey = await genKey();
  await request(app)
    .put("/api/v1/users/me/public-key")
    .set("Cookie", alice.cookies)
    .send({ publicKey: newKey.publicJwk })
    .expect(409);

  // 2. Send encrypted message using encryptedKey alias -> normalized to wrappedKey + encryptionVersion persisted
  const iv = b64(crypto.getRandomValues(new Uint8Array(12)));
  const cipher = b64(crypto.getRandomValues(new Uint8Array(32)));
  const wrapIv = b64(crypto.getRandomValues(new Uint8Array(12)));

  const sendRes = await request(app)
    .post(`/api/v1/messages/send/${bobId}`)
    .set("Cookie", alice.cookies)
    .send({
      text: cipher,
      iv,
      encrypted: true,
      encryptionVersion: 1,
      senderDeviceId: "alice-dev-1",
      keyVersion: 1,
      algorithm: "ECDH-P256-HKDF-AES-256-GCM",
      keyEnvelopes: [
        {
          userId: bobId,
          deviceId: "default",
          encryptedKey: "v2:ephem:wrappedForBob123",
          iv: wrapIv,
          keyVersion: 1,
        },
        {
          userId: aliceId,
          deviceId: "alice-dev-1",
          wrappedKey: "v2:ephem:wrappedForAlice123",
          iv: wrapIv,
          keyVersion: 1,
        },
      ],
    })
    .expect(201);

  const parentMsg = sendRes.body.data;
  assert.equal(parentMsg.encryptionVersion, 1);
  assert.equal(parentMsg.keyEnvelopes.length, 2);
  assert.equal(parentMsg.keyEnvelopes[0].wrappedKey, "v2:ephem:wrappedForBob123");

  // 3. Reply to that encrypted message -> formatReply preserves iv, keyEnvelopes, algorithm, encryptionVersion
  const replyRes = await request(app)
    .post(`/api/v1/messages/send/${aliceId}`)
    .set("Cookie", bob.cookies)
    .send({
      text: cipher,
      iv,
      encrypted: true,
      replyTo: parentMsg.id,
      keyEnvelopes: [
        {
          userId: aliceId,
          deviceId: "alice-dev-1",
          wrappedKey: "v2:ephem:replyWrapped",
          iv: wrapIv,
        },
      ],
    })
    .expect(201);

  const replyQuote = replyRes.body.data.replyTo;
  assert.ok(replyQuote);
  assert.equal(replyQuote.encrypted, true);
  assert.equal(replyQuote.text, cipher);
  assert.equal(replyQuote.iv, iv);
  assert.equal(replyQuote.encryptionVersion, 1);
  assert.equal(replyQuote.algorithm, "ECDH-P256-HKDF-AES-256-GCM");
  assert.equal(replyQuote.keyEnvelopes.length, 2);
  } finally {
    await teardownTestEnvironment();
  }
});
