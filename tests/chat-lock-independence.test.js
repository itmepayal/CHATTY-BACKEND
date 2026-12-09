import test from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import { setupTestEnvironment, teardownTestEnvironment } from "./test-env.js";
import { createAndLoginUsers } from "./auth-helper.js";
import User from "../src/modules/users/models/users.model.js";

test("Chat Lock uses a separate PIN and remains independent of App Lock", async (t) => {
  const env = await setupTestEnvironment();
  t.after(async () => teardownTestEnvironment(env));
  const { alice, bob } = await createAndLoginUsers(env.app, env.port);
  const aliceId = String(alice.user._id || alice.user.id);
  const bobId = String(bob.user._id || bob.user.id);

  const setupChat = await request(env.app)
    .post("/api/v1/users/lock/setup")
    .set("Cookie", alice.cookies)
    .send({ pin: "2468", scope: "chat" });
  assert.equal(setupChat.status, 200, JSON.stringify(setupChat.body));
  assert.equal(setupChat.body.data.chatLockEnabled, true);

  let privacy = await request(env.app)
    .get("/api/v1/users/privacy")
    .set("Cookie", alice.cookies);
  assert.equal(privacy.body.data.appLockEnabled, false);
  assert.equal(privacy.body.data.chatLockEnabled, true);

  const lock = await request(env.app)
    .patch("/api/v1/users/privacy")
    .set("Cookie", alice.cookies)
    .send({ lockedChats: [bobId] });
  assert.equal(lock.status, 200, JSON.stringify(lock.body));
  privacy = await request(env.app)
    .get("/api/v1/users/privacy")
    .set("Cookie", alice.cookies);
  assert.deepEqual(privacy.body.data.lockedChats, [bobId]);

  const wrong = await request(env.app)
    .post("/api/v1/users/lock/verify")
    .set("Cookie", alice.cookies)
    .send({ pin: "1357", scope: bobId, chatId: bobId });
  assert.equal(wrong.status, 401);

  const verified = await request(env.app)
    .post("/api/v1/users/lock/verify")
    .set("Cookie", alice.cookies)
    .send({ pin: "2468", scope: bobId, chatId: bobId });
  assert.equal(verified.status, 200, JSON.stringify(verified.body));
  const aliceChatToken = verified.body.data.unlockToken;
  assert.ok(aliceChatToken);

  // A token issued for Alice cannot authorize Bob's separate locked conversation.
  await request(env.app)
    .patch("/api/v1/users/privacy")
    .set("Cookie", bob.cookies)
    .send({ lockedChats: [aliceId] });
  const unauthorized = await request(env.app)
    .get(`/api/v1/messages/${aliceId}`)
    .set("Cookie", bob.cookies)
    .set("X-Chat-Unlock-Token", aliceChatToken);
  assert.equal(unauthorized.status, 423);

  // App Lock setup/rotation leaves the independently stored Chat Lock PIN intact.
  const deviceId = "independence-test-device";
  const appSetup = await request(env.app)
    .post("/api/v1/users/lock/setup")
    .set("Cookie", alice.cookies)
    .set("X-Device-Id", deviceId)
    .send({ pin: "9876", scope: "app", deviceId, timeout: "30s" });
  assert.equal(appSetup.status, 200, JSON.stringify(appSetup.body));
  assert.equal(appSetup.body?.data?.appLockTimeout, "30s");
  const appRotate = await request(env.app)
    .post("/api/v1/users/lock/setup")
    .set("Cookie", alice.cookies)
    .set("X-Device-Id", deviceId)
    .send({ pin: "8642", scope: "app", deviceId });
  assert.equal(appRotate.status, 200, JSON.stringify(appRotate.body));

  const chatAgain = await request(env.app)
    .post("/api/v1/users/lock/verify")
    .set("Cookie", alice.cookies)
    .send({ pin: "2468", scope: bobId, chatId: bobId });
  assert.equal(chatAgain.status, 200, JSON.stringify(chatAgain.body));
  const stored = await User.findById(aliceId).select("+chatLockPinHash +deviceAppLocks");
  assert.ok(stored.chatLockPinHash);
  assert.equal(stored.chatLockPinHash.includes("2468"), false);
});
