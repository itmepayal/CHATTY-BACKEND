import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import request from "supertest";
import { io as ioClient } from "socket.io-client";
import { setupTestEnvironment, teardownTestEnvironment } from "./test-env.js";
import { createAndLoginUsers, TEST_PASSWORD } from "./auth-helper.js";
import DeviceKey from "../src/modules/e2ee/models/device-key.model.js";
import DeviceLinkRequest from "../src/modules/e2ee/models/device-link-request.model.js";
import { runDeviceLinkExpirySweep, stopDeviceLinkExpiryJob } from "../src/modules/e2ee/jobs/device-link-expiry.job.js";
import { setExpoPushTransport } from "../src/modules/notifications/services/expo-push.service.js";
import { processPendingOutboxBatch } from "../src/modules/notifications/services/push-outbox.service.js";
import {
  deviceLinkRequestIpLimiter,
  e2eeLinkRequestLimiter,
} from "../src/middlewares/rateLimit/e2ee-rate-limit.middleware.js";

const subtle = globalThis.crypto.subtle;
const enc = new TextEncoder();
const dec = new TextDecoder();

const bufToB64 = (buf) => Buffer.from(buf).toString("base64");
const b64ToBuf = (b64) => new Uint8Array(Buffer.from(b64, "base64"));
const bufToB64Url = (buf) => Buffer.from(buf).toString("base64url");
const b64UrlToBuf = (b64u) => new Uint8Array(Buffer.from(b64u, "base64url"));

async function computeWebCryptoPopMac({
  privateKey,
  serverEphemeralPublicKey,
  nonce,
  userId,
  deviceId,
  sessionId = "",
  challengeId,
  purpose = "device_verify",
  requestId = "",
}) {
  const peerPub = await subtle.importKey(
    "jwk",
    serverEphemeralPublicKey,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );
  const bits = await subtle.deriveBits(
    { name: "ECDH", public: peerPub },
    privateKey,
    256,
  );
  const hkdfKey = await subtle.importKey("raw", bits, "HKDF", false, ["deriveKey"]);
  const hmacKey = await subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: b64UrlToBuf(nonce),
      info: enc.encode("chatty-device-pop-v1"),
    },
    hkdfKey,
    { name: "HMAC", hash: "SHA-256", length: 256 },
    false,
    ["sign"],
  );
  const canonical = `chatty:device-pop:v1|${purpose}|${String(userId)}|${String(deviceId)}|${String(challengeId)}|${String(requestId || "")}`;
  const sig = await subtle.sign("HMAC", hmacKey, enc.encode(canonical));
  return bufToB64Url(sig);
}

async function loginFreshSession(app, port, email, deviceId) {
  const res = await request(app)
    .post("/api/v1/auth/login")
    .send({ email, password: TEST_PASSWORD })
    .expect(200);

  const cookieHeader = res.headers["set-cookie"] || [];
  const cookies = cookieHeader.map((c) => c.split(";")[0]).join("; ");
  const accessToken = cookieHeader
    .find((c) => c.startsWith("accessToken="))
    ?.split(";")[0]
    ?.split("=")[1];

  const socket = ioClient(`http://127.0.0.1:${port}`, {
    auth: { token: accessToken, deviceId },
    extraHeaders: { Cookie: cookies, "x-device-id": deviceId },
    transports: ["websocket"],
    reconnection: false,
  });

  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("Socket connect timeout")), 4000);
    socket.on("connect", () => {
      clearTimeout(t);
      resolve();
    });
    socket.on("connect_error", (err) => {
      clearTimeout(t);
      reject(err);
    });
  });

  return { cookies, accessToken, socket };
}

test("Passwordless Device Linking & Approval Flow (v2)", async (t) => {
  const env = await setupTestEnvironment();
  const app = env.app;
  const users = await createAndLoginUsers(app, env.port);
  const { alice, bob, charlie, david } = users;

  // Disconnect default alice socket so we can test explicit device-identified sockets cleanly
  alice.socket.disconnect();

  const aliceId = String(alice.user._id);
  const trustedDeviceId = "trusted-phone-1";
  const newDeviceId = "new-browser-2";

  // Generate account identity keypair on Alice's trusted phone
  const accountPair = await subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    true,
    ["deriveBits"],
  );
  const accountPrivJwk = await subtle.exportKey("jwk", accountPair.privateKey);
  const accountPubJwk = {
    kty: "EC",
    crv: "P-256",
    x: accountPrivJwk.x,
    y: accountPrivJwk.y,
  };

  let trustedSession;
  const sentExpoPushes = [];

  setExpoPushTransport(async ({ token, message }) => {
    sentExpoPushes.push({ token, message });
    return { ok: true, statusCode: 200, messageId: "expo-ticket-1", permanentInvalid: false };
  });

  try {
    await t.test("0. Setup Alice's trusted mobile device + Expo push endpoint", async () => {
    trustedSession = await loginFreshSession(
      app,
      env.port,
      "alice@test.com",
      trustedDeviceId,
    );

    const regRes = await request(app)
      .post("/api/v1/e2ee/devices")
      .set("Cookie", trustedSession.cookies)
      .set("x-device-id", trustedDeviceId)
      .send({
        deviceId: trustedDeviceId,
        publicKey: accountPubJwk,
        deviceName: "Pixel 8",
        platform: "android",
      })
      .expect(201);

    assert.equal(regRes.body?.data?.deviceId, trustedDeviceId);

    await request(app)
      .post("/api/v1/settings/notifications/push-endpoint")
      .set("Cookie", trustedSession.cookies)
      .send({
        provider: "expo",
        platform: "android",
        deviceId: trustedDeviceId,
        deviceName: "Pixel 8",
        token: "ExponentPushToken[test-trusted-phone-1]",
      })
      .expect(200);

    const listRes = await request(app)
      .get("/api/v1/devices")
      .set("Cookie", trustedSession.cookies)
      .set("x-device-id", trustedDeviceId)
      .expect(200);

    assert.equal(listRes.body?.data?.devices?.length, 1);
    assert.equal(listRes.body.data.devices[0].trusted, true);
    assert.equal(listRes.body.data.devices[0].current, true);
    assert.equal(listRes.body.data.devices[0].platform, "android");
  });

  await t.test(
    "1. New device creates link request, trusted device receives socket + Expo push, and only 1 pending request per device",
    async () => {
      const newSession = await loginFreshSession(
        app,
        env.port,
        "alice@test.com",
        newDeviceId,
      );

      const newDevPair = await subtle.generateKey(
        { name: "ECDH", namedCurve: "P-256" },
        false,
        ["deriveBits"],
      );
      const newDevPubJwk = await subtle.exportKey("jwk", newDevPair.publicKey);

      // Reject private key coordinate 'd'
      await request(app)
        .post("/api/v1/devices/link-request")
        .set("Cookie", newSession.cookies)
        .send({
          deviceId: newDeviceId,
          newDevicePublicKey: { ...newDevPubJwk, d: "secret-d" },
          deviceName: "Chrome on Linux",
          platform: "web",
        })
        .expect(400);

      // Wait for socket event on trusted device (and verify new device does NOT receive device:link_requested)
      let trustedReceived = null;
      let newDeviceReceived = false;
      trustedSession.socket.once("device:link_requested", (data) => {
        trustedReceived = data;
      });
      newSession.socket.once("device:link_requested", () => {
        newDeviceReceived = true;
      });

      const req1 = await request(app)
        .post("/api/v1/devices/link-request")
        .set("Cookie", newSession.cookies)
        .set("x-device-id", newDeviceId)
        .send({
          deviceId: newDeviceId,
          newDevicePublicKey: newDevPubJwk,
          deviceName: "Chrome on Linux",
          platform: "web",
        })
        .expect(201);

      const firstId = req1.body?.data?.requestId;
      assert.ok(firstId);
      assert.equal(req1.body?.data?.hasTrustedDevices, true);

      // Creating a second request from the same device replaces/expires the first one
      const req2 = await request(app)
        .post("/api/v1/devices/link-request")
        .set("Cookie", newSession.cookies)
        .set("x-device-id", newDeviceId)
        .send({
          deviceId: newDeviceId,
          newDevicePublicKey: newDevPubJwk,
          deviceName: "Chrome on Linux",
          platform: "web",
        })
        .expect(201);

      const secondId = req2.body?.data?.requestId;
      assert.notEqual(secondId, firstId);

      const pendingCount = await DeviceLinkRequest.countDocuments({
        userId: alice.user._id,
        deviceId: newDeviceId,
        status: "pending",
      });
      assert.equal(pendingCount, 1);

      await new Promise((r) => setTimeout(r, 200));
      assert.ok(trustedReceived, "Trusted device must receive device:link_requested");
      assert.equal(newDeviceReceived, false, "Requesting device must NOT receive device:link_requested");

      // Flush push outbox and verify Expo push was sent to trusted phone
      await processPendingOutboxBatch({ limit: 10 });
      assert.ok(
        sentExpoPushes.some(
          (p) =>
            p.token === "ExponentPushToken[test-trusted-phone-1]" &&
            p.message.data?.requestId,
        ),
        "Expo push should be delivered to trusted mobile device",
      );

      // Trusted device can also list pending requests via GET /devices/link-request/pending
      const pendingRes = await request(app)
        .get("/api/v1/devices/link-request/pending")
        .set("Cookie", trustedSession.cookies)
        .set("x-device-id", trustedDeviceId)
        .expect(200);
      assert.equal(pendingRes.body?.data?.requests?.length, 1);
      assert.equal(pendingRes.body.data.requests[0].requestId, secondId);

      // Auth check: trusted device cannot fetch GET /devices/link-request/:id
      await request(app)
        .get(`/api/v1/devices/link-request/${secondId}`)
        .set("Cookie", trustedSession.cookies)
        .set("x-device-id", trustedDeviceId)
        .expect(403);

      // Auth check: requesting device cannot approve itself
      await request(app)
        .post(`/api/v1/devices/link-request/${secondId}/approve`)
        .set("Cookie", newSession.cookies)
        .set("x-device-id", newDeviceId)
        .send({
          approverDeviceId: newDeviceId,
          encryptedPayload: {
            linkVersion: 2,
            ephemeralPublicKey: newDevPubJwk,
            iv: "dGVzdGl2MTIzNDU=",
            ciphertext: "dGVzdGNpcGhlcg==",
          },
        })
        .expect(403);

      // Auth check: Bob cannot approve Alice's request
      await request(app)
        .post(`/api/v1/devices/link-request/${secondId}/approve`)
        .set("Cookie", bob.cookies)
        .set("x-device-id", "bob-device")
        .send({
          approverDeviceId: "bob-device",
          encryptedPayload: {
            linkVersion: 2,
            ephemeralPublicKey: newDevPubJwk,
            iv: "dGVzdGl2MTIzNDU=",
            ciphertext: "dGVzdGNpcGhlcg==",
          },
        })
        .expect(403);

      // Trusted device encrypts account key material for new device using ECDH + HKDF-SHA256 + AES-256-GCM
      const ephPair = await subtle.generateKey(
        { name: "ECDH", namedCurve: "P-256" },
        true,
        ["deriveBits"],
      );
      const ephPubJwk = await subtle.exportKey("jwk", ephPair.publicKey);
      const targetPubKey = await subtle.importKey(
        "jwk",
        newDevPubJwk,
        { name: "ECDH", namedCurve: "P-256" },
        false,
        [],
      );
      const sharedBits = await subtle.deriveBits(
        { name: "ECDH", public: targetPubKey },
        ephPair.privateKey,
        256,
      );
      const hkdfKey = await subtle.importKey("raw", sharedBits, "HKDF", false, [
        "deriveKey",
      ]);
      const aesKey = await subtle.deriveKey(
        {
          name: "HKDF",
          hash: "SHA-256",
          salt: new Uint8Array(32),
          info: enc.encode("chatty-device-link-v2"),
        },
        hkdfKey,
        { name: "AES-GCM", length: 256 },
        false,
        ["encrypt"],
      );
      const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
      const aad = enc.encode(`chatty:link:v2|user=${aliceId}`);
      const plaintext = enc.encode(
        JSON.stringify({
          privateJwk: accountPrivJwk,
          recoveryKey: "TEST-RECOVERY-KEY",
          keyVersion: 1,
          history: [],
        }),
      );
      const cipherBuf = await subtle.encrypt(
        { name: "AES-GCM", iv, additionalData: aad },
        aesKey,
        plaintext,
      );

      const encryptedPayload = {
        linkVersion: 2,
        ephemeralPublicKey: {
          kty: "EC",
          crv: "P-256",
          x: ephPubJwk.x,
          y: ephPubJwk.y,
        },
        iv: bufToB64(iv),
        ciphertext: bufToB64(cipherBuf),
      };

      let approvedSocketEvent = null;
      newSession.socket.once("device:link_approved", (data) => {
        approvedSocketEvent = data;
      });

      await request(app)
        .post(`/api/v1/devices/link-request/${secondId}/approve`)
        .set("Cookie", trustedSession.cookies)
        .set("x-device-id", trustedDeviceId)
        .send({
          approverDeviceId: trustedDeviceId,
          encryptedPayload,
        })
        .expect(200);

      await new Promise((r) => setTimeout(r, 150));
      assert.ok(approvedSocketEvent, "New device should receive device:link_approved");
      assert.equal(approvedSocketEvent.requestId, secondId);

      // Single-use approval: approving again must fail with 409
      await request(app)
        .post(`/api/v1/devices/link-request/${secondId}/approve`)
        .set("Cookie", trustedSession.cookies)
        .set("x-device-id", trustedDeviceId)
        .send({
          approverDeviceId: trustedDeviceId,
          encryptedPayload,
        })
        .expect(409);

      // New device fetches status/payload once
      const fetchRes = await request(app)
        .get(`/api/v1/devices/link-request/${secondId}`)
        .set("Cookie", newSession.cookies)
        .set("x-device-id", newDeviceId)
        .expect(200);

      assert.equal(fetchRes.body?.data?.status, "approved");
      const receivedPayload = fetchRes.body?.data?.encryptedPayload;
      assert.ok(receivedPayload?.ciphertext);

      // Single-use payload retrieval: second GET must fail with 410 Gone
      await request(app)
        .get(`/api/v1/devices/link-request/${secondId}`)
        .set("Cookie", newSession.cookies)
        .set("x-device-id", newDeviceId)
        .expect(410);

      // New device decrypts with its non-extractable privateKey
      const approverPubImported = await subtle.importKey(
        "jwk",
        receivedPayload.ephemeralPublicKey,
        { name: "ECDH", namedCurve: "P-256" },
        false,
        [],
      );
      const decBits = await subtle.deriveBits(
        { name: "ECDH", public: approverPubImported },
        newDevPair.privateKey,
        256,
      );
      const decHkdfKey = await subtle.importKey("raw", decBits, "HKDF", false, [
        "deriveKey",
      ]);
      const decAesKey = await subtle.deriveKey(
        {
          name: "HKDF",
          hash: "SHA-256",
          salt: new Uint8Array(32),
          info: enc.encode("chatty-device-link-v2"),
        },
        decHkdfKey,
        { name: "AES-GCM", length: 256 },
        false,
        ["decrypt"],
      );
      const decryptedBuf = await subtle.decrypt(
        {
          name: "AES-GCM",
          iv: b64ToBuf(receivedPayload.iv),
          additionalData: aad,
        },
        decAesKey,
        b64ToBuf(receivedPayload.ciphertext),
      );
      const decryptedData = JSON.parse(dec.decode(decryptedBuf));
      assert.equal(decryptedData.privateJwk.d, accountPrivJwk.d);
      assert.equal(decryptedData.recoveryKey, "TEST-RECOVERY-KEY");

      const reqRes = await request(app)
        .post("/api/v1/e2ee/devices")
        .set("Cookie", newSession.cookies)
        .set("x-device-id", newDeviceId)
        .send({
          deviceId: newDeviceId,
          publicKey: accountPubJwk,
          deviceName: "Chrome on Linux",
          platform: "web",
        });
      // Direct self-registration without link completion must be rejected (403)
      assert.equal(reqRes.status, 403);

      // Issue PoP challenge & complete link verification with decrypted account private key
      const decPrivCrypto = await subtle.importKey(
        "jwk",
        decryptedData.privateJwk,
        { name: "ECDH", namedCurve: "P-256" },
        false,
        ["deriveBits"],
      );
      const chRes = await request(app)
        .post("/api/v1/devices/challenge")
        .set("Cookie", newSession.cookies)
        .set("x-device-id", newDeviceId)
        .send({
          deviceId: newDeviceId,
          purpose: "link_complete",
          requestId: secondId,
        })
        .expect(200);

      const proofMac = await computeWebCryptoPopMac({
        privateKey: decPrivCrypto,
        serverEphemeralPublicKey: chRes.body.data.serverEphemeralPublicKey,
        nonce: chRes.body.data.nonce,
        userId: aliceId,
        deviceId: newDeviceId,
        challengeId: chRes.body.data.challengeId,
        purpose: "link_complete",
        requestId: secondId,
      });

      const compRes = await request(app)
        .post(`/api/v1/devices/link-request/${secondId}/complete`)
        .set("Cookie", newSession.cookies)
        .set("x-device-id", newDeviceId)
        .send({
          deviceId: newDeviceId,
          challengeId: chRes.body.data.challengeId,
          proofMac,
          challengeNonce: fetchRes.body?.data?.challengeNonce,
          publicKey: accountPubJwk,
          deviceName: "Chrome on Linux",
          platform: "web",
        })
        .expect(200);

      assert.equal(compRes.body?.data?.verified, true);
      assert.equal(compRes.body?.data?.trustStatus, "verified");

      newSession.socket.disconnect();
    },
  );

  await t.test(
    "2. Deny revokes new device session, emits device:link_denied, and blocks further API calls",
    async () => {
      const attackerDeviceId = "attacker-browser-3";
      const attackerSession = await loginFreshSession(
        app,
        env.port,
        "alice@test.com",
        attackerDeviceId,
      );

      const attackerPair = await subtle.generateKey(
        { name: "ECDH", namedCurve: "P-256" },
        false,
        ["deriveBits"],
      );
      const attackerPub = await subtle.exportKey("jwk", attackerPair.publicKey);

      const reqRes = await request(app)
        .post("/api/v1/devices/link-request")
        .set("Cookie", attackerSession.cookies)
        .set("x-device-id", attackerDeviceId)
        .send({
          deviceId: attackerDeviceId,
          newDevicePublicKey: attackerPub,
          deviceName: "Firefox on Windows",
          platform: "web",
        })
        .expect(201);

      const reqId = reqRes.body?.data?.requestId;

      let deniedEvent = null;
      attackerSession.socket.once("device:link_denied", (data) => {
        deniedEvent = data;
      });

      const denyRes = await request(app)
        .post(`/api/v1/devices/link-request/${reqId}/deny`)
        .set("Cookie", trustedSession.cookies)
        .set("x-device-id", trustedDeviceId)
        .send({ approverDeviceId: trustedDeviceId })
        .expect(200);

      assert.equal(denyRes.body?.data?.status, "denied");
      assert.equal(denyRes.body?.data?.sessionRevoked, true);

      await new Promise((r) => setTimeout(r, 250));
      assert.ok(deniedEvent, "Denied device should receive device:link_denied");

      // Session is revoked -> protected endpoints return 401
      await request(app)
        .get("/api/v1/auth/check")
        .set("Cookie", attackerSession.cookies)
        .expect(401);

      attackerSession.socket.disconnect();
    },
  );

  await t.test("3. Expiry sweeper marks stale requests expired and revokes session", async () => {
    const expDeviceId = "expiring-device-4";
    const expSession = await loginFreshSession(
      app,
      env.port,
      "alice@test.com",
      expDeviceId,
    );

    const expPair = await subtle.generateKey(
      { name: "ECDH", namedCurve: "P-256" },
      false,
      ["deriveBits"],
    );
    const expPub = await subtle.exportKey("jwk", expPair.publicKey);

    const reqRes = await request(app)
      .post("/api/v1/devices/link-request")
      .set("Cookie", expSession.cookies)
      .set("x-device-id", expDeviceId)
      .send({
        deviceId: expDeviceId,
        newDevicePublicKey: expPub,
        deviceName: "Safari on Mac",
        platform: "web",
      })
      .expect(201);

    const reqId = reqRes.body.data.requestId;

    await DeviceLinkRequest.updateOne(
      { requestId: reqId },
      { $set: { expiresAt: new Date(Date.now() - 1000) } },
    );

    let expiredEvent = null;
    expSession.socket.once("device:link_expired", (data) => {
      expiredEvent = data;
    });

    const expiredCount = await runDeviceLinkExpirySweep();
    assert.ok(expiredCount >= 1);

    await new Promise((r) => setTimeout(r, 250));
    assert.ok(expiredEvent, "Expired device should receive device:link_expired");

    await request(app)
      .get("/api/v1/auth/check")
      .set("Cookie", expSession.cookies)
      .expect(401);

    expSession.socket.disconnect();
  });

  await t.test("4. DELETE /devices/:id revokes device and its login session", async () => {
    const devId = "removable-device-5";
    const devSession = await loginFreshSession(
      app,
      env.port,
      "alice@test.com",
      devId,
    );

    const devPair = await subtle.generateKey(
      { name: "ECDH", namedCurve: "P-256" },
      false,
      ["deriveBits"],
    );
    const devPub = await subtle.exportKey("jwk", devPair.publicKey);
    const reqRes = await request(app)
      .post("/api/v1/devices/link-request")
      .set("Cookie", devSession.cookies)
      .set("x-device-id", devId)
      .send({
        deviceId: devId,
        newDevicePublicKey: devPub,
        deviceName: "Work Laptop",
        platform: "web",
      })
      .expect(201);

    const reqId = reqRes.body.data.requestId;

    // Trusted Device A encrypts & approves Work Laptop
    const ephPair = await subtle.generateKey(
      { name: "ECDH", namedCurve: "P-256" },
      true,
      ["deriveBits"],
    );
    const ephPub = await subtle.exportKey("jwk", ephPair.publicKey);
    const targetPub = await subtle.importKey("jwk", devPub, { name: "ECDH", namedCurve: "P-256" }, false, []);
    const bits = await subtle.deriveBits({ name: "ECDH", public: targetPub }, ephPair.privateKey, 256);
    const hkdfKey = await subtle.importKey("raw", bits, "HKDF", false, ["deriveKey"]);
    const aesKey = await subtle.deriveKey(
      { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(32), info: enc.encode("chatty-device-link-v2") },
      hkdfKey,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt"],
    );
    const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
    const ct = await subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: enc.encode(`chatty:link:v2|user=${aliceId}`) },
      aesKey,
      enc.encode(JSON.stringify({ privateJwk: accountPrivJwk, recoveryKey: "K", keyVersion: 1, history: [] })),
    );
    await request(app)
      .post(`/api/v1/devices/link-request/${reqId}/approve`)
      .set("Cookie", trustedSession.cookies)
      .set("x-device-id", trustedDeviceId)
      .send({
        approverDeviceId: trustedDeviceId,
        encryptedPayload: {
          linkVersion: 2,
          ephemeralPublicKey: { kty: "EC", crv: "P-256", x: ephPub.x, y: ephPub.y },
          iv: bufToB64(iv),
          ciphertext: bufToB64(ct),
        },
      })
      .expect(200);

    const statusRes = await request(app)
      .get(`/api/v1/devices/link-request/${reqId}`)
      .set("Cookie", devSession.cookies)
      .set("x-device-id", devId)
      .expect(200);

    const acctPriv = await subtle.importKey("jwk", accountPrivJwk, { name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
    const chRes = await request(app)
      .post("/api/v1/devices/challenge")
      .set("Cookie", devSession.cookies)
      .set("x-device-id", devId)
      .send({ deviceId: devId, purpose: "link_complete", requestId: reqId })
      .expect(200);
    const proofMac = await computeWebCryptoPopMac({
      privateKey: acctPriv,
      serverEphemeralPublicKey: chRes.body.data.serverEphemeralPublicKey,
      nonce: chRes.body.data.nonce,
      userId: aliceId,
      deviceId: devId,
      challengeId: chRes.body.data.challengeId,
      purpose: "link_complete",
      requestId: reqId,
    });
    await request(app)
      .post(`/api/v1/devices/link-request/${reqId}/complete`)
      .set("Cookie", devSession.cookies)
      .set("x-device-id", devId)
      .send({
        deviceId: devId,
        challengeId: chRes.body.data.challengeId,
        proofMac,
        challengeNonce: statusRes.body.data.challengeNonce,
        publicKey: accountPubJwk,
        deviceName: "Work Laptop",
        platform: "web",
      })
      .expect(200);

    const delRes = await request(app)
      .delete(`/api/v1/devices/${devId}`)
      .set("Cookie", trustedSession.cookies)
      .set("x-device-id", trustedDeviceId)
      .expect(200);

    assert.equal(delRes.body?.data?.revoked, true);
    assert.equal(delRes.body?.data?.sessionRevoked, true);

    await request(app)
      .get("/api/v1/auth/check")
      .set("Cookie", devSession.cookies)
      .expect(401);

    const devDoc = await DeviceKey.findOne({
      userId: alice.user._id,
      deviceId: "removable-device-5",
    }).lean();
    assert.equal(devDoc?.isRevoked, true);
    assert.equal(devDoc?.trusted, false);

    devSession.socket.disconnect();
  });

  await t.test("5. Rate limiters enforce 429 per user and per IP on link-request", async () => {
    const prevEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "development";
    try {
      const limiterApp = express();
      limiterApp.set("trust proxy", true);
      limiterApp.use((req, _res, next) => {
        req.user = { _id: req.headers["x-test-user"] || "user-rl-1" };
        next();
      });
      limiterApp.post(
        "/link-request",
        e2eeLinkRequestLimiter,
        deviceLinkRequestIpLimiter,
        (_req, res) => res.json({ ok: true }),
      );

      for (let i = 0; i < 15; i++) {
        await request(limiterApp)
          .post("/link-request")
          .set("X-Test-User", "rl-user-1")
          .set("X-Forwarded-For", "198.51.100.10")
          .expect(200);
      }
      await request(limiterApp)
        .post("/link-request")
        .set("X-Test-User", "rl-user-1")
        .set("X-Forwarded-For", "198.51.100.10")
        .expect(429);

      // Per-IP limiter triggers at 30 across different users on same IP
      for (let i = 0; i < 15; i++) {
        await request(limiterApp)
          .post("/link-request")
          .set("X-Test-User", "rl-user-2")
          .set("X-Forwarded-For", "198.51.100.10")
          .expect(200);
      }
      await request(limiterApp)
        .post("/link-request")
        .set("X-Test-User", "rl-user-3")
        .set("X-Forwarded-For", "198.51.100.10")
        .expect(429);
    } finally {
      process.env.NODE_ENV = prevEnv;
    }
  });
  } finally {
    trustedSession?.socket?.disconnect();
    bob.socket?.disconnect();
    charlie.socket?.disconnect();
    david.socket?.disconnect();
    setExpoPushTransport(null);
    stopDeviceLinkExpiryJob();
    await teardownTestEnvironment();
  }
});
