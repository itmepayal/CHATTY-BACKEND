import test from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import { io as ioClient } from "socket.io-client";
import { setupTestEnvironment, teardownTestEnvironment } from "./test-env.js";
import { createAndLoginUsers, TEST_PASSWORD } from "./auth-helper.js";
import User from "../src/modules/users/models/users.model.js";
import DeviceKey from "../src/modules/e2ee/models/device-key.model.js";
import DeviceLinkRequest from "../src/modules/e2ee/models/device-link-request.model.js";
import Session from "../src/modules/auth/models/session.model.js";
import { clearPopChallengesForTest } from "../src/modules/e2ee/utils/device-pop.util.js";

const subtle = globalThis.crypto.subtle;
const enc = new TextEncoder();
const dec = new TextDecoder();
const ECDH_ALGO = { name: "ECDH", namedCurve: "P-256" };

const bufToB64 = (buf) => Buffer.from(buf).toString("base64");
const b64ToBuf = (b64) => new Uint8Array(Buffer.from(b64, "base64"));
const bufToB64Url = (buf) => Buffer.from(buf).toString("base64url");
const b64UrlToBuf = (b64u) => new Uint8Array(Buffer.from(b64u, "base64url"));

async function computePopMac({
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
  const peerPub = await subtle.importKey("jwk", serverEphemeralPublicKey, ECDH_ALGO, false, []);
  const bits = await subtle.deriveBits({ name: "ECDH", public: peerPub }, privateKey, 256);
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

async function encryptLinkPayloadV2(userId, targetPublicJwk, payloadObj) {
  const ephPair = await subtle.generateKey(ECDH_ALGO, true, ["deriveBits"]);
  const ephPubJwk = await subtle.exportKey("jwk", ephPair.publicKey);
  const targetPub = await subtle.importKey("jwk", targetPublicJwk, ECDH_ALGO, false, []);
  const bits = await subtle.deriveBits({ name: "ECDH", public: targetPub }, ephPair.privateKey, 256);
  const hkdfKey = await subtle.importKey("raw", bits, "HKDF", false, ["deriveKey"]);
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
  const ct = await subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: enc.encode(`chatty:link:v2|user=${String(userId)}`) },
    aesKey,
    enc.encode(JSON.stringify(payloadObj)),
  );
  return {
    linkVersion: 2,
    ephemeralPublicKey: { kty: "EC", crv: "P-256", x: ephPubJwk.x, y: ephPubJwk.y },
    iv: bufToB64(iv),
    ciphertext: bufToB64(ct),
  };
}

async function decryptLinkPayloadV2(userId, recipientPrivateKey, payload) {
  const peerPub = await subtle.importKey("jwk", payload.ephemeralPublicKey, ECDH_ALGO, false, []);
  const bits = await subtle.deriveBits({ name: "ECDH", public: peerPub }, recipientPrivateKey, 256);
  const hkdfKey = await subtle.importKey("raw", bits, "HKDF", false, ["deriveKey"]);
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
    ["decrypt"],
  );
  const plain = await subtle.decrypt(
    { name: "AES-GCM", iv: b64ToBuf(payload.iv), additionalData: enc.encode(`chatty:link:v2|user=${String(userId)}`) },
    aesKey,
    b64ToBuf(payload.ciphertext),
  );
  return JSON.parse(dec.decode(plain));
}

async function loginWithDevice(app, port, email, deviceId, { connectSocket = true } = {}) {
  const reqBuilder = request(app).post("/api/v1/auth/login");
  if (deviceId) reqBuilder.set("x-device-id", deviceId);
  const res = await reqBuilder.send({ email, password: TEST_PASSWORD }).expect(200);

  const cookieHeader = res.headers["set-cookie"] || [];
  const cookies = cookieHeader.map((c) => c.split(";")[0]).join("; ");
  const accessToken = res.body?.data?.token?.accessToken;
  const refreshToken = res.body?.data?.token?.refreshToken;
  const deviceTrust = res.body?.data?.deviceTrust;

  let socket = null;
  if (connectSocket) {
    socket = ioClient(`http://127.0.0.1:${port}`, {
      auth: { token: accessToken, ...(deviceId ? { deviceId } : {}) },
      extraHeaders: {
        Cookie: cookies,
        ...(deviceId ? { "x-device-id": deviceId } : {}),
      },
      transports: ["websocket"],
      reconnection: false,
    });
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("Socket connect timeout")), 4000);
      socket.once("connect", () => {
        clearTimeout(t);
        resolve();
      });
      socket.once("connect_error", (err) => {
        clearTimeout(t);
        reject(err);
      });
    });
  }

  return { cookies, accessToken, refreshToken, deviceTrust, socket };
}

test("Trusted Device Verification & Bypass Prevention (All 15 Security Scenarios)", async (t) => {
  const env = await setupTestEnvironment();
  const { app, port } = env;
  const users = await createAndLoginUsers(app, port);
  const { alice, bob } = users;
  alice.socket?.disconnect();
  bob.socket?.disconnect();

  // Start Alice with clean uninitialized E2EE state (no legacy dummy keys)
  await User.updateOne(
    { _id: alice.user._id },
    {
      $unset: {
        publicKey: 1,
        encryptedPrivateKey: 1,
        publicKeyUpdatedAt: 1,
        e2eeBackupVersion: 1,
        initialTrustedDeviceId: 1,
        initialTrustedSessionId: 1,
      },
    },
  );
  await Session.deleteMany({ userId: alice.user._id });
  await DeviceKey.deleteMany({ userId: alice.user._id });
  await DeviceLinkRequest.deleteMany({ userId: alice.user._id });
  clearPopChallengesForTest();

  const aliceId = String(alice.user._id);
  const bobId = String(bob.user._id);
  const devAId = "device-A-trusted";
  const devBId = "device-B-new";
  const devCId = "device-C-revoked";

  const acctPair = await subtle.generateKey(ECDH_ALGO, true, ["deriveBits"]);
  const acctPrivJwk = await subtle.exportKey("jwk", acctPair.privateKey);
  const acctPubJwk = { kty: "EC", crv: "P-256", x: acctPrivJwk.x, y: acctPrivJwk.y };

  let sessionA;
  let sessionB;
  let sessionC;

  try {
    await t.test("Scenario 1: First device logs in cleanly and becomes trusted", async () => {
      sessionA = await loginWithDevice(app, port, "alice@test.com", devAId);
      assert.equal(sessionA.deviceTrust?.status, "verified");
      assert.equal(sessionA.deviceTrust?.requiresVerification, false);

      await request(app)
        .post("/api/v1/e2ee/keys")
        .set("Cookie", sessionA.cookies)
        .set("x-device-id", devAId)
        .send({
          publicKey: acctPubJwk,
          encryptedPrivateKey: "encryptedPrivateKeyBackupEnvelopeSampleData123456789",
          backupVersion: 1,
          deviceId: devAId,
          deviceName: "Pixel 9 (Device A)",
          platform: "android",
        })
        .expect(201);

      const listRes = await request(app)
        .get("/api/v1/devices")
        .set("Cookie", sessionA.cookies)
        .set("x-device-id", devAId)
        .expect(200);

      assert.equal(listRes.body.data.currentDeviceTrustStatus, "verified");
      assert.equal(listRes.body.data.devices.length, 1);
      assert.equal(listRes.body.data.devices[0].deviceId, devAId);
      assert.equal(listRes.body.data.devices[0].trustStatus, "verified");
      assert.equal(listRes.body.data.devices[0].trusted, true);
    });

    await t.test("Scenario 2: Second device logs in and remains pending_verification (even if spoofing X-Device-Id)", async () => {
      sessionB = await loginWithDevice(app, port, "alice@test.com", devBId);
      assert.equal(sessionB.deviceTrust?.status, "pending_verification");
      assert.equal(sessionB.deviceTrust?.requiresVerification, true);

      const devBDoc = await DeviceKey.findOne({ userId: aliceId, deviceId: devBId }).lean();
      assert.equal(devBDoc?.trustStatus, "pending_verification");
      assert.equal(devBDoc?.trusted, false);

      // Even if an attacker logs in spoofing Device A's deviceId string, server NEVER auto-trusts it!
      const spoofed = await loginWithDevice(app, port, "alice@test.com", devAId);
      assert.equal(spoofed.deviceTrust?.status, "pending_verification");
      spoofed.socket.disconnect();

      // Even if an attacker omits X-Device-Id entirely on login, server STILL marks session pending_verification!
      const headerless = await loginWithDevice(app, port, "alice@test.com", null, { connectSocket: false });
      assert.equal(headerless.deviceTrust?.status, "pending_verification");
      await request(app)
        .get(`/api/v1/messages/${bobId}`)
        .set("Cookie", headerless.cookies)
        .expect(403);
    });

    await t.test("Scenario 3: Second device cannot access chats before verification (REST & Socket.IO)", async () => {
      await request(app)
        .get("/api/v1/messages")
        .set("Cookie", sessionB.cookies)
        .set("x-device-id", devBId)
        .expect(403);

      await request(app)
        .get(`/api/v1/messages/${bobId}`)
        .set("Cookie", sessionB.cookies)
        .set("x-device-id", devBId)
        .expect(403);

      await request(app)
        .post(`/api/v1/messages/send/${bobId}`)
        .set("Cookie", sessionB.cookies)
        .set("x-device-id", devBId)
        .send({ text: "bypass message" })
        .expect(403);

      await request(app)
        .get("/api/v1/groups")
        .set("Cookie", sessionB.cookies)
        .set("x-device-id", devBId)
        .expect(403);

      // Bob sends a private message to Alice; Device B's pending socket MUST NOT receive newMessage!
      let bReceivedMessage = false;
      let aReceivedMessage = false;
      sessionB.socket.once("newMessage", () => {
        bReceivedMessage = true;
      });
      sessionA.socket.once("newMessage", () => {
        aReceivedMessage = true;
      });

      await request(app)
        .post(`/api/v1/messages/send/${aliceId}`)
        .set("Cookie", bob.cookies)
        .send({ text: "secret-only-for-verified-devices" })
        .expect(201);

      await new Promise((r) => setTimeout(r, 200));
      assert.equal(aReceivedMessage, true, "Trusted Device A must receive newMessage");
      assert.equal(bReceivedMessage, false, "Pending Device B MUST NOT receive newMessage");
    });

    await t.test("Scenario 4 & 14: Second device cannot self-register as trusted or access E2EE keys before authorization", async () => {
      // Attempt direct self-registration with forged trusted: true
      await request(app)
        .post("/api/v1/e2ee/devices")
        .set("Cookie", sessionB.cookies)
        .set("x-device-id", devBId)
        .send({
          deviceId: devBId,
          publicKey: acctPubJwk,
          deviceName: "Evil Self Trusted",
          trusted: true,
          isTrusted: true,
        })
        .expect(403);

      // Attempt self key registration
      await request(app)
        .post("/api/v1/e2ee/keys")
        .set("Cookie", sessionB.cookies)
        .set("x-device-id", devBId)
        .send({
          publicKey: acctPubJwk,
          encryptedPrivateKey: "fakeEncryptedPrivateKeyBackup1234567890123456",
          deviceId: devBId,
        })
        .expect(403);

      // Scenario 14: New device cannot access encrypted backup or peer public-key bundles
      await request(app)
        .get("/api/v1/e2ee/backup")
        .set("Cookie", sessionB.cookies)
        .set("x-device-id", devBId)
        .expect(403);

      await request(app)
        .post("/api/v1/e2ee/devices/public-keys")
        .set("Cookie", sessionB.cookies)
        .set("x-device-id", devBId)
        .send({ userIds: [bobId] })
        .expect(403);

      await request(app)
        .post("/api/v1/messages/e2ee/devices/public-keys")
        .set("Cookie", sessionB.cookies)
        .set("x-device-id", devBId)
        .send({ userIds: [bobId] })
        .expect(403);

      await request(app)
        .get(`/api/v1/e2ee/public-key/${aliceId}`)
        .set("Cookie", sessionB.cookies)
        .set("x-device-id", devBId)
        .expect(403);

      await request(app)
        .get("/api/v1/e2ee/mls/status")
        .set("Cookie", sessionB.cookies)
        .set("x-device-id", devBId)
        .expect(403);

      // Pending device cannot delete Trusted Device A either
      await request(app)
        .delete(`/api/v1/devices/${devAId}`)
        .set("Cookie", sessionB.cookies)
        .set("x-device-id", devBId)
        .expect(403);
    });

    await t.test("Scenario 6 & 7: Invalid and expired approvals are rejected", async () => {
      const bPair = await subtle.generateKey(ECDH_ALGO, false, ["deriveBits"]);
      const bPub = await subtle.exportKey("jwk", bPair.publicKey);

      const reqRes = await request(app)
        .post("/api/v1/devices/link-request")
        .set("Cookie", sessionB.cookies)
        .set("x-device-id", devBId)
        .send({
          deviceId: devBId,
          newDevicePublicKey: bPub,
          deviceName: "Device B Browser",
          platform: "web",
        })
        .expect(201);
      const reqId = reqRes.body.data.requestId;

      const fakePayload = {
        linkVersion: 2,
        ephemeralPublicKey: bPub,
        iv: "dGVzdGl2MTIzNDU=",
        ciphertext: "dGVzdGNpcGhlcg==",
      };

      // Self-approval from pending Device B is rejected
      await request(app)
        .post(`/api/v1/devices/link-request/${reqId}/approve`)
        .set("Cookie", sessionB.cookies)
        .set("x-device-id", devBId)
        .send({ approverDeviceId: devBId, encryptedPayload: fakePayload })
        .expect(403);

      // Cross-user approval from Bob is rejected
      await request(app)
        .post(`/api/v1/devices/link-request/${reqId}/approve`)
        .set("Cookie", bob.cookies)
        .send({ approverDeviceId: devAId, encryptedPayload: fakePayload })
        .expect(403);

      // Expired approval rejected with 410 Gone
      await DeviceLinkRequest.updateOne(
        { requestId: reqId },
        { $set: { expiresAt: new Date(Date.now() - 2000) } },
      );
      await request(app)
        .post(`/api/v1/devices/link-request/${reqId}/approve`)
        .set("Cookie", sessionA.cookies)
        .set("x-device-id", devAId)
        .send({ approverDeviceId: devAId, encryptedPayload: fakePayload })
        .expect(410);
    });

    await t.test("Scenario 5 & 8: Second device becomes trusted ONLY after valid approval + cryptographic PoP; replay rejected", async () => {
      // Wait: expired request revoked pending sessionB; log back in cleanly on Device B
      sessionB.socket.disconnect();
      sessionB = await loginWithDevice(app, port, "alice@test.com", devBId);
      assert.equal(sessionB.deviceTrust?.status, "pending_verification");

      const bPair = await subtle.generateKey(ECDH_ALGO, false, ["deriveBits"]);
      const bPub = await subtle.exportKey("jwk", bPair.publicKey);

      const reqRes = await request(app)
        .post("/api/v1/devices/link-request")
        .set("Cookie", sessionB.cookies)
        .set("x-device-id", devBId)
        .send({
          deviceId: devBId,
          newDevicePublicKey: bPub,
          deviceName: "Device B Browser",
          platform: "web",
        })
        .expect(201);
      const reqId = reqRes.body.data.requestId;

      const encPayload = await encryptLinkPayloadV2(aliceId, bPub, {
        privateJwk: acctPrivJwk,
        recoveryKey: "REC-KEY-VALID",
        keyVersion: 1,
        history: [],
      });

      await request(app)
        .post(`/api/v1/devices/link-request/${reqId}/approve`)
        .set("Cookie", sessionA.cookies)
        .set("x-device-id", devAId)
        .send({ approverDeviceId: devAId, encryptedPayload: encPayload })
        .expect(200);

      // Fetch encrypted payload once
      const statusRes = await request(app)
        .get(`/api/v1/devices/link-request/${reqId}`)
        .set("Cookie", sessionB.cookies)
        .set("x-device-id", devBId)
        .expect(200);
      const challengeNonce = statusRes.body.data.challengeNonce;
      assert.ok(challengeNonce);

      // Wrong PoP proof (signed with Device B's ephemeral key instead of decrypted account key!) MUST fail!
      const badCh = await request(app)
        .post("/api/v1/devices/challenge")
        .set("Cookie", sessionB.cookies)
        .set("x-device-id", devBId)
        .send({ deviceId: devBId, purpose: "link_complete", requestId: reqId })
        .expect(200);
      const badMac = await computePopMac({
        privateKey: bPair.privateKey,
        serverEphemeralPublicKey: badCh.body.data.serverEphemeralPublicKey,
        nonce: badCh.body.data.nonce,
        userId: aliceId,
        deviceId: devBId,
        challengeId: badCh.body.data.challengeId,
        purpose: "link_complete",
        requestId: reqId,
      });
      await request(app)
        .post(`/api/v1/devices/link-request/${reqId}/complete`)
        .set("Cookie", sessionB.cookies)
        .set("x-device-id", devBId)
        .send({
          deviceId: devBId,
          challengeId: badCh.body.data.challengeId,
          proofMac: badMac,
          challengeNonce,
          publicKey: acctPubJwk,
        })
        .expect(403);

      // Decrypt with Device B non-extractable key and complete valid PoP with decrypted account key
      const decData = await decryptLinkPayloadV2(aliceId, bPair.privateKey, statusRes.body.data.encryptedPayload);
      const acctPrivImported = await subtle.importKey("jwk", decData.privateJwk, ECDH_ALGO, false, ["deriveBits"]);

      const goodCh = await request(app)
        .post("/api/v1/devices/challenge")
        .set("Cookie", sessionB.cookies)
        .set("x-device-id", devBId)
        .send({ deviceId: devBId, purpose: "link_complete", requestId: reqId })
        .expect(200);
      const goodMac = await computePopMac({
        privateKey: acctPrivImported,
        serverEphemeralPublicKey: goodCh.body.data.serverEphemeralPublicKey,
        nonce: goodCh.body.data.nonce,
        userId: aliceId,
        deviceId: devBId,
        challengeId: goodCh.body.data.challengeId,
        purpose: "link_complete",
        requestId: reqId,
      });
      const completeRes = await request(app)
        .post(`/api/v1/devices/link-request/${reqId}/complete`)
        .set("Cookie", sessionB.cookies)
        .set("x-device-id", devBId)
        .send({
          deviceId: devBId,
          challengeId: goodCh.body.data.challengeId,
          proofMac: goodMac,
          challengeNonce,
          publicKey: acctPubJwk,
          deviceName: "Device B Browser",
          platform: "web",
        })
        .expect(200);

      assert.equal(completeRes.body.data.verified, true);
      assert.equal(completeRes.body.data.trustStatus, "verified");

      // Replay completion MUST be rejected (410/403)
      await request(app)
        .post(`/api/v1/devices/link-request/${reqId}/complete`)
        .set("Cookie", sessionB.cookies)
        .set("x-device-id", devBId)
        .send({
          deviceId: devBId,
          challengeId: goodCh.body.data.challengeId,
          proofMac: goodMac,
          challengeNonce,
          publicKey: acctPubJwk,
        })
        .expect((r) => assert.ok([409, 410].includes(r.status)));

      // Now Device B can read encrypted messages & E2EE backup!
      await request(app)
        .get(`/api/v1/messages/${bobId}`)
        .set("Cookie", sessionB.cookies)
        .set("x-device-id", devBId)
        .expect(200);

      await request(app)
        .get("/api/v1/e2ee/backup")
        .set("Cookie", sessionB.cookies)
        .set("x-device-id", devBId)
        .expect(200);
    });

    await t.test("Scenario 9, 10, 11, 12, 13: Device C verified, then revoked -> blocked across API, Socket, Refresh & Re-login while Device A unaffected", async () => {
      // First enroll Device C legitimately so we can test full revocation
      sessionC = await loginWithDevice(app, port, "alice@test.com", devCId);
      const cPair = await subtle.generateKey(ECDH_ALGO, false, ["deriveBits"]);
      const cPub = await subtle.exportKey("jwk", cPair.publicKey);
      const cReq = await request(app)
        .post("/api/v1/devices/link-request")
        .set("Cookie", sessionC.cookies)
        .set("x-device-id", devCId)
        .send({ deviceId: devCId, newDevicePublicKey: cPub, deviceName: "Phone C", platform: "ios" })
        .expect(201);
      const cReqId = cReq.body.data.requestId;
      const encC = await encryptLinkPayloadV2(aliceId, cPub, {
        privateJwk: acctPrivJwk,
        recoveryKey: "REC-KEY-VALID",
        keyVersion: 1,
        history: [],
      });
      await request(app)
        .post(`/api/v1/devices/link-request/${cReqId}/approve`)
        .set("Cookie", sessionA.cookies)
        .set("x-device-id", devAId)
        .send({ approverDeviceId: devAId, encryptedPayload: encC })
        .expect(200);
      const cStatus = await request(app)
        .get(`/api/v1/devices/link-request/${cReqId}`)
        .set("Cookie", sessionC.cookies)
        .set("x-device-id", devCId)
        .expect(200);
      const acctPriv = await subtle.importKey("jwk", acctPrivJwk, ECDH_ALGO, false, ["deriveBits"]);
      const cCh = await request(app)
        .post("/api/v1/devices/challenge")
        .set("Cookie", sessionC.cookies)
        .set("x-device-id", devCId)
        .send({ deviceId: devCId, purpose: "link_complete", requestId: cReqId })
        .expect(200);
      const cMac = await computePopMac({
        privateKey: acctPriv,
        serverEphemeralPublicKey: cCh.body.data.serverEphemeralPublicKey,
        nonce: cCh.body.data.nonce,
        userId: aliceId,
        deviceId: devCId,
        challengeId: cCh.body.data.challengeId,
        purpose: "link_complete",
        requestId: cReqId,
      });
      await request(app)
        .post(`/api/v1/devices/link-request/${cReqId}/complete`)
        .set("Cookie", sessionC.cookies)
        .set("x-device-id", devCId)
        .send({
          deviceId: devCId,
          challengeId: cCh.body.data.challengeId,
          proofMac: cMac,
          challengeNonce: cStatus.body.data.challengeNonce,
          publicKey: acctPubJwk,
          deviceName: "Phone C",
          platform: "ios",
        })
        .expect(200);

      // Listen for disconnect on Device C socket
      let cDisconnected = false;
      sessionC.socket.once("disconnect", () => {
        cDisconnected = true;
      });

      // Device A revokes Device C
      const revRes = await request(app)
        .delete(`/api/v1/devices/${devCId}`)
        .set("Cookie", sessionA.cookies)
        .set("x-device-id", devAId)
        .expect(200);
      assert.equal(revRes.body.data.revoked, true);

      await new Promise((r) => setTimeout(r, 150));
      assert.equal(cDisconnected, true, "Scenario 10a: Existing socket on Device C must disconnect");

      // Scenario 9: Revoked Device C cannot access APIs
      await request(app)
        .get("/api/v1/auth/check")
        .set("Cookie", sessionC.cookies)
        .set("x-device-id", devCId)
        .expect(401);

      await request(app)
        .get(`/api/v1/messages/${bobId}`)
        .set("Cookie", sessionC.cookies)
        .set("x-device-id", devCId)
        .expect(401);

      // Scenario 10b: Revoked Device C cannot reconnect through Socket.IO
      const reconnectErr = await new Promise((resolve) => {
        const s = ioClient(`http://127.0.0.1:${port}`, {
          auth: { token: sessionC.accessToken, deviceId: devCId },
          extraHeaders: { Cookie: sessionC.cookies, "x-device-id": devCId },
          transports: ["websocket"],
          reconnection: false,
        });
        s.once("connect", () => {
          s.disconnect();
          resolve(null);
        });
        s.once("connect_error", (err) => {
          s.disconnect();
          resolve(err?.message || "err");
        });
      });
      assert.ok(reconnectErr, "Revoked Device C Socket.IO reconnect must be rejected");

      // Scenario 11: Revoked refresh token cannot generate new access token
      await request(app)
        .post("/api/v1/auth/refresh")
        .set("x-device-id", devCId)
        .set("X-Refresh-Token", sessionC.refreshToken)
        .send({ refreshToken: sessionC.refreshToken })
        .expect(401);

      // Scenario 12: Re-login from revoked Device C does NOT bypass verification
      const reloginC = await loginWithDevice(app, port, "alice@test.com", devCId);
      assert.equal(reloginC.deviceTrust?.status, "pending_verification");
      assert.equal(reloginC.deviceTrust?.requiresVerification, true);

      // Auto-PoP (device_verify) with old key MUST BE REJECTED for revoked device!
      await request(app)
        .post("/api/v1/devices/challenge")
        .set("Cookie", reloginC.cookies)
        .set("x-device-id", devCId)
        .send({ deviceId: devCId, purpose: "device_verify" })
        .expect(403);

      // Protected chats & E2EE backup stay blocked with 403!
      await request(app)
        .get(`/api/v1/messages/${bobId}`)
        .set("Cookie", reloginC.cookies)
        .set("x-device-id", devCId)
        .expect(403);

      await request(app)
        .post("/api/v1/e2ee/devices")
        .set("Cookie", reloginC.cookies)
        .set("x-device-id", devCId)
        .send({ deviceId: devCId, publicKey: acctPubJwk, trusted: true })
        .expect(403);

      reloginC.socket.disconnect();

      // Scenario 13: Trusted Device A remains completely functional after revoking Device C
      await request(app)
        .get("/api/v1/auth/check")
        .set("Cookie", sessionA.cookies)
        .set("x-device-id", devAId)
        .expect(200);
      await request(app)
        .get(`/api/v1/messages/${bobId}`)
        .set("Cookie", sessionA.cookies)
        .set("x-device-id", devAId)
        .expect(200);
    });

    await t.test("Scenario 15: Simultaneous device enrollment race cannot grant two initial trusted devices", async () => {
      // Create a fresh user "race@test.com" cleanly
      const raceUser = await User.create({
        fullName: "Race Tester",
        username: "race_tester",
        email: "race@test.com",
        password: TEST_PASSWORD,
        role: "user",
        status: "active",
        loginAlerts: false,
      });

      const r1 = await loginWithDevice(app, port, "race@test.com", "race-dev-1", { connectSocket: false });
      const r2 = await loginWithDevice(app, port, "race@test.com", "race-dev-2", { connectSocket: false });

      const pair1 = await subtle.generateKey(ECDH_ALGO, true, ["deriveBits"]);
      const pub1 = await subtle.exportKey("jwk", pair1.publicKey);
      const pair2 = await subtle.generateKey(ECDH_ALGO, true, ["deriveBits"]);
      const pub2 = await subtle.exportKey("jwk", pair2.publicKey);

      const [res1, res2] = await Promise.all([
        request(app)
          .post("/api/v1/e2ee/keys")
          .set("Cookie", r1.cookies)
          .set("x-device-id", "race-dev-1")
          .send({
            publicKey: pub1,
            encryptedPrivateKey: "raceEncryptedKeyBackup12345678901234567890",
            deviceId: "race-dev-1",
            deviceName: "Race 1",
          }),
        request(app)
          .post("/api/v1/e2ee/keys")
          .set("Cookie", r2.cookies)
          .set("x-device-id", "race-dev-2")
          .send({
            publicKey: pub2,
            encryptedPrivateKey: "raceEncryptedKeyBackup98765432109876543210",
            deviceId: "race-dev-2",
            deviceName: "Race 2",
          }),
      ]);

      const statuses = [res1.status, res2.status].sort((a, b) => a - b);
      assert.equal(statuses[0], 201, "Exactly one device must win initial registration");
      assert.ok([403, 409].includes(statuses[1]), "Second racing device must be rejected");

      const winnerCookie = res1.status === 201 ? r1 : r2;
      const winnerDev = res1.status === 201 ? "race-dev-1" : "race-dev-2";
      const loserCookie = res1.status === 201 ? r2 : r1;
      const loserDev = res1.status === 201 ? "race-dev-2" : "race-dev-1";

      // Loser session MUST be downgraded to pending_verification & blocked from /messages
      await request(app)
        .get("/api/v1/messages")
        .set("Cookie", loserCookie.cookies)
        .set("x-device-id", loserDev)
        .expect(403);

      // Winner stays verified
      await request(app)
        .get("/api/v1/auth/check")
        .set("Cookie", winnerCookie.cookies)
        .set("x-device-id", winnerDev)
        .expect(200);

      const trustedDocs = await DeviceKey.find({ userId: raceUser._id, isRevoked: false, trusted: true }).lean();
      assert.equal(trustedDocs.length, 1);
      assert.equal(trustedDocs[0].deviceId, winnerDev);
    });
  } finally {
    sessionA?.socket?.disconnect();
    sessionB?.socket?.disconnect();
    sessionC?.socket?.disconnect();
    await teardownTestEnvironment();
  }
});
