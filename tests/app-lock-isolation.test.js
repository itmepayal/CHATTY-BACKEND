import test from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import { setupTestEnvironment, teardownTestEnvironment } from "./test-env.js";
import { createAndLoginUsers, TEST_PASSWORD } from "./auth-helper.js";
import User from "../src/modules/users/models/users.model.js";

test("Cross-Platform Device-Specific App Lock & PIN Security Suite", async (t) => {
  const env = await setupTestEnvironment();
  t.after(async () => {
    await teardownTestEnvironment(env);
  });

  const { alice, bob } = await createAndLoginUsers(env.app, env.port);
  const aliceCookies = alice.cookies;
  const mobileDeviceId = "android-device-001";
  const webDeviceId = "web-browser-001";

  await t.test("1. Enabling Mobile App Lock with leading-zero PIN isolates Web & global auth payloads", async () => {
    // Enable on Mobile with leading-zero PIN "0123"
    const setupMob = await request(env.app)
      .post("/api/v1/users/lock/setup")
      .set("Cookie", aliceCookies)
      .set("X-Device-Id", mobileDeviceId)
      .set("X-Client-Platform", "android")
      .send({ pin: "0123", timeout: "5m", deviceId: mobileDeviceId, platform: "android" });

    assert.equal(setupMob.status, 200, JSON.stringify(setupMob.body));
    assert.equal(setupMob.body?.data?.appLockEnabled, true);
    assert.equal(setupMob.body?.data?.appLockTimeout, "5m");
    assert.ok(setupMob.body?.data?.unlockToken);

    // Mobile privacy query sees appLockEnabled: true
    const mobPrivacy = await request(env.app)
      .get("/api/v1/users/privacy")
      .query({ deviceId: mobileDeviceId })
      .set("Cookie", aliceCookies)
      .set("X-Device-Id", mobileDeviceId);
    assert.equal(mobPrivacy.status, 200);
    assert.equal(mobPrivacy.body?.data?.appLockEnabled, true);
    assert.equal(mobPrivacy.body?.data?.appLockTimeout, "5m");

    // Web browser privacy query MUST see appLockEnabled: false
    const webPrivacy = await request(env.app)
      .get("/api/v1/users/privacy")
      .query({ deviceId: webDeviceId })
      .set("Cookie", aliceCookies)
      .set("X-Device-Id", webDeviceId);
    assert.equal(webPrivacy.status, 200);
    assert.equal(webPrivacy.body?.data?.appLockEnabled, false);

    // /auth/check & /auth/login MUST NEVER leak appLockEnabled: true globally or expose deviceAppLocks / pinHash
    const checkRes = await request(env.app)
      .get("/api/v1/auth/check")
      .set("Cookie", aliceCookies)
      .set("X-Device-Id", webDeviceId);
    assert.equal(checkRes.status, 200);
    const checkUser = checkRes.body?.data || checkRes.body?.user || checkRes.body;
    assert.equal(checkUser.appLockEnabled, false);
    assert.equal(checkUser.deviceAppLocks, undefined);
    assert.equal(checkUser.appLockPinHash, undefined);
    assert.equal(JSON.stringify(checkRes.body).includes("0123"), false);

    const loginRes = await request(env.app)
      .post("/api/v1/auth/login")
      .set("X-Device-Id", webDeviceId)
      .set("X-Client-Platform", "web")
      .send({ email: "alice@test.com", password: TEST_PASSWORD });
    assert.equal(loginRes.status, 200);
    assert.equal(loginRes.body?.data?.appLockEnabled, false);
    assert.equal(loginRes.body?.data?.deviceAppLocks, undefined);
    assert.equal(loginRes.body?.data?.appLockPinHash, undefined);
  });

  await t.test("2. PIN verification rejects stripped/wrong PINs and preserves independent Web vs Mobile PINs", async () => {
    // Web is NOT configured yet -> verifying mobile PIN as Web fails cleanly
    const webVerifyBeforeSetup = await request(env.app)
      .post("/api/v1/users/lock/verify")
      .set("Cookie", aliceCookies)
      .set("X-Device-Id", webDeviceId)
      .send({ pin: "0123", scope: "app", deviceId: webDeviceId });
    assert.equal(webVerifyBeforeSetup.status, 400);

    // Mobile verifies leading-zero "0123"
    const mobOk = await request(env.app)
      .post("/api/v1/users/lock/verify")
      .set("Cookie", aliceCookies)
      .set("X-Device-Id", mobileDeviceId)
      .send({ pin: "0123", scope: "app", deviceId: mobileDeviceId });
    assert.equal(mobOk.status, 200);

    // Stripped leading zero ("123") and number coercion rejected
    const strippedFail = await request(env.app)
      .post("/api/v1/users/lock/verify")
      .set("Cookie", aliceCookies)
      .set("X-Device-Id", mobileDeviceId)
      .send({ pin: "123", scope: "app", deviceId: mobileDeviceId });
    assert.equal(strippedFail.status, 400);

    const wrongMob = await request(env.app)
      .post("/api/v1/users/lock/verify")
      .set("Cookie", aliceCookies)
      .set("X-Device-Id", mobileDeviceId)
      .send({ pin: "9999", scope: "app", deviceId: mobileDeviceId });
    assert.equal(wrongMob.status, 401);

    // Web configures its own independent 6-digit leading-zero PIN "045678"
    const setupWeb = await request(env.app)
      .post("/api/v1/users/lock/setup")
      .set("Cookie", aliceCookies)
      .set("X-Device-Id", webDeviceId)
      .set("X-Client-Platform", "web")
      .send({ pin: "045678", timeout: "15m", deviceId: webDeviceId, platform: "web" });
    assert.equal(setupWeb.status, 200);

    // Web unlocks with "045678" ONLY (not mobile "0123")
    const webCrossFail = await request(env.app)
      .post("/api/v1/users/lock/verify")
      .set("Cookie", aliceCookies)
      .set("X-Device-Id", webDeviceId)
      .send({ pin: "0123", scope: "app", deviceId: webDeviceId });
    assert.equal(webCrossFail.status, 401);

    const webOk = await request(env.app)
      .post("/api/v1/users/lock/verify")
      .set("Cookie", aliceCookies)
      .set("X-Device-Id", webDeviceId)
      .send({ pin: "045678", scope: "app", deviceId: webDeviceId });
    assert.equal(webOk.status, 200);

    // Mobile STILL unlocks with "0123" (Web setup did NOT overwrite Mobile PIN!)
    const mobStillOk = await request(env.app)
      .post("/api/v1/users/lock/verify")
      .set("Cookie", aliceCookies)
      .set("X-Device-Id", mobileDeviceId)
      .send({ pin: "0123", scope: "app", deviceId: mobileDeviceId });
    assert.equal(mobStillOk.status, 200);

    // Verify stored hash in MongoDB is bcrypt, NEVER plaintext
    const dbUser = await User.findOne({ email: "alice@test.com" }).select("+deviceAppLocks");
    assert.ok(dbUser.deviceAppLocks.length >= 2);
    for (const dev of dbUser.deviceAppLocks) {
      assert.ok(dev.pinHash.startsWith("$2"));
      assert.notEqual(dev.pinHash, "0123");
      assert.notEqual(dev.pinHash, "045678");
    }
  });

  await t.test("3. Brute-force lockout on Mobile is isolated from Web & disabling Mobile preserves Web lock", async () => {
    // Fail 5 times on Mobile -> 429 on Mobile
    for (let i = 0; i < 5; i++) {
      await request(env.app)
        .post("/api/v1/users/lock/verify")
        .set("Cookie", aliceCookies)
        .set("X-Device-Id", mobileDeviceId)
        .send({ pin: "9999", scope: "app", deviceId: mobileDeviceId });
    }
    const mobLockedOut = await request(env.app)
      .post("/api/v1/users/lock/verify")
      .set("Cookie", aliceCookies)
      .set("X-Device-Id", mobileDeviceId)
      .send({ pin: "0123", scope: "app", deviceId: mobileDeviceId });
    assert.equal(mobLockedOut.status, 429);

    // Web is NOT locked out!
    const webStillWorks = await request(env.app)
      .post("/api/v1/users/lock/verify")
      .set("Cookie", aliceCookies)
      .set("X-Device-Id", webDeviceId)
      .send({ pin: "045678", scope: "app", deviceId: webDeviceId });
    assert.equal(webStillWorks.status, 200);

    // Disable Mobile via password recovery -> Mobile disabled, Web still enabled!
    const mobDisable = await request(env.app)
      .post("/api/v1/users/lock/disable")
      .set("Cookie", aliceCookies)
      .set("X-Device-Id", mobileDeviceId)
      .send({ password: TEST_PASSWORD, deviceId: mobileDeviceId });
    assert.equal(mobDisable.status, 200);

    const mobPrivacyAfter = await request(env.app)
      .get("/api/v1/users/privacy")
      .query({ deviceId: mobileDeviceId })
      .set("Cookie", aliceCookies);
    assert.equal(mobPrivacyAfter.body?.data?.appLockEnabled, false);

    const webPrivacyAfter = await request(env.app)
      .get("/api/v1/users/privacy")
      .query({ deviceId: webDeviceId })
      .set("Cookie", aliceCookies);
    assert.equal(webPrivacyAfter.body?.data?.appLockEnabled, true);
  });

  await t.test("4. Locked chats enforcement (423 CHAT_LOCKED) & unlock token remain intact", async () => {
    const bobId = String(bob.user._id || bob.user.id);
    // Chat Lock uses its own account credential, independent from Web App Lock.
    const chatPinSetup = await request(env.app)
      .post("/api/v1/users/lock/setup")
      .set("Cookie", aliceCookies)
      .send({ pin: "0314", scope: "chat" });
    assert.equal(chatPinSetup.status, 200);

    // Lock conversation with Bob
    const patchRes = await request(env.app)
      .patch("/api/v1/users/privacy")
      .set("Cookie", aliceCookies)
      .set("X-Device-Id", webDeviceId)
      .send({ lockedChats: [bobId] });
    assert.equal(patchRes.status, 200);

    // Reading messages without unlock token fails with 423 CHAT_LOCKED
    const blockedMsgs = await request(env.app)
      .get(`/api/v1/messages/${bobId}`)
      .set("Cookie", aliceCookies)
      .set("X-Device-Id", webDeviceId);
    assert.equal(blockedMsgs.status, 423);

    // Unlock the specific chat with the dedicated Chat Lock PIN
    const chatUnlock = await request(env.app)
      .post("/api/v1/users/lock/verify")
      .set("Cookie", aliceCookies)
      .set("X-Device-Id", webDeviceId)
      .send({ pin: "0314", chatId: bobId, scope: bobId, deviceId: webDeviceId });
    assert.equal(chatUnlock.status, 200);
    const unlockToken = chatUnlock.body?.data?.unlockToken;
    assert.ok(unlockToken);

    // Reading messages WITH X-Chat-Unlock-Token succeeds
    const allowedMsgs = await request(env.app)
      .get(`/api/v1/messages/${bobId}`)
      .set("Cookie", aliceCookies)
      .set("X-Device-Id", webDeviceId)
      .set("X-Chat-Unlock-Token", unlockToken);
    assert.equal(allowedMsgs.status, 200);
  });
});
