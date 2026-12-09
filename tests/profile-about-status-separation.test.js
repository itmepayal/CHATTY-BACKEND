import test from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import { io as ioClient } from "socket.io-client";
import { setupTestEnvironment, teardownTestEnvironment } from "./test-env.js";
import { createAndLoginUsers, TEST_PASSWORD } from "./auth-helper.js";
import User from "../src/modules/users/models/users.model.js";

const waitForSocketEvent = (socket, eventName, timeoutMs = 4000, predicate = null) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(eventName, handler);
      reject(new Error(`Timed out waiting for socket event "${eventName}"`));
    }, timeoutMs);
    const handler = (payload) => {
      if (predicate && !predicate(payload)) return;
      clearTimeout(timer);
      socket.off(eventName, handler);
      resolve(payload);
    };
    socket.on(eventName, handler);
  });

test("About vs Custom Status Independent Data Separation & Cross-Device Sync Suite", async (t) => {
  const env = await setupTestEnvironment();
  let sessions;
  let aliceMobileSocket;

  t.after(async () => {
    try {
      aliceMobileSocket?.disconnect?.();
    } catch {}
    await teardownTestEnvironment(env, sessions?.allSessions);
  });

  sessions = await createAndLoginUsers(env.app, env.port, { makeContacts: true });
  const alice = sessions.alice;
  const bob = sessions.bob;
  const aliceId = String(alice.user._id);
  const aliceToken = alice.accessToken;
  const bobToken = bob.accessToken;

  // Connect a second concurrent session for Alice (Mobile device)
  const mobileLoginRes = await request(env.app)
    .post("/api/v1/auth/login")
    .set("User-Agent", "Chatty-Expo-Android/1.0")
    .send({
      email: "alice@test.com",
      password: TEST_PASSWORD,
      deviceId: "alice-mobile-about-status-1",
    });
  assert.equal(mobileLoginRes.status, 200);
  const mobileCookies = mobileLoginRes.headers["set-cookie"] || [];
  const aliceMobileToken =
    mobileLoginRes.body?.data?.token?.accessToken ||
    mobileLoginRes.body?.data?.accessToken ||
    mobileCookies
      .find((c) => c.startsWith("accessToken="))
      ?.split(";")[0]
      ?.split("=")[1];
  assert.ok(aliceMobileToken, "Expected mobile login accessToken");
  aliceMobileSocket = ioClient(`http://127.0.0.1:${env.port}`, {
    auth: { token: aliceMobileToken, deviceId: "alice-mobile-about-status-1" },
    transports: ["websocket"],
  });
  await new Promise((resolve, reject) => {
    aliceMobileSocket.once("connect", resolve);
    aliceMobileSocket.once("connect_error", reject);
  });

  await t.test("1-2. Edit About updates only bio; Edit Status updates only customStatus without modifying each other", async () => {
    // Seed initial unrelated fields too
    const initRes = await request(env.app)
      .patch("/api/v1/users/profile")
      .set("Authorization", `Bearer ${aliceToken}`)
      .send({
        fullName: "Alice Primary",
        location: "Ahmedabad",
        bio: "Initial About text",
        customStatus: "Available for chat",
      });
    assert.equal(initRes.status, 200);
    assert.equal(initRes.body.data.user.bio, "Initial About text");
    assert.equal(initRes.body.data.user.customStatus, "Available for chat");

    // Edit ONLY About -> customStatus & fullName & location unchanged
    const bioRes = await request(env.app)
      .patch("/api/v1/users/profile")
      .set("Authorization", `Bearer ${aliceToken}`)
      .send({ bio: "Updated About bio only" });
    assert.equal(bioRes.status, 200);
    assert.equal(bioRes.body.data.user.bio, "Updated About bio only");
    assert.equal(bioRes.body.data.user.customStatus, "Available for chat");
    assert.equal(bioRes.body.data.user.fullName, "Alice Primary");
    assert.equal(bioRes.body.data.user.location, "Ahmedabad");
    assert.equal(bioRes.body.data.user.status, "active");

    // Edit ONLY customStatus -> bio & other fields unchanged
    const statusRes = await request(env.app)
      .patch("/api/v1/users/profile")
      .set("Authorization", `Bearer ${aliceToken}`)
      .send({ customStatus: "In a deep focus session" });
    assert.equal(statusRes.status, 200);
    assert.equal(statusRes.body.data.user.customStatus, "In a deep focus session");
    assert.equal(statusRes.body.data.user.bio, "Updated About bio only");
    assert.equal(statusRes.body.data.user.fullName, "Alice Primary");
  });

  await t.test("3-4. Multiple sequential updates keep bio and customStatus strictly isolated", async () => {
    for (const nextBio of ["Bio v1", "Bio v2", "Bio v3"]) {
      const res = await request(env.app)
        .patch("/api/v1/users/profile")
        .set("Authorization", `Bearer ${aliceToken}`)
        .send({ bio: nextBio });
      assert.equal(res.status, 200);
      assert.equal(res.body.data.user.bio, nextBio);
      assert.equal(res.body.data.user.customStatus, "In a deep focus session");
    }

    for (const nextStatus of ["Coffee break", "Online", "Coding"]) {
      const res = await request(env.app)
        .patch("/api/v1/users/profile")
        .set("Authorization", `Bearer ${aliceToken}`)
        .send({ customStatus: nextStatus });
      assert.equal(res.status, 200);
      assert.equal(res.body.data.user.customStatus, nextStatus);
      assert.equal(res.body.data.user.bio, "Bio v3");
    }
  });

  await t.test("5-6. Clearing About preserves Status; clearing Status preserves About and returns explicit empty strings", async () => {
    // Clear bio
    const clearBioRes = await request(env.app)
      .patch("/api/v1/users/profile")
      .set("Authorization", `Bearer ${aliceToken}`)
      .send({ bio: "" });
    assert.equal(clearBioRes.status, 200);
    assert.equal(clearBioRes.body.data.user.bio, "");
    assert.equal(clearBioRes.body.data.user.customStatus, "Coding");
    assert.equal(clearBioRes.body.data.user.status, "active");

    // Re-set bio and clear customStatus
    await request(env.app)
      .patch("/api/v1/users/profile")
      .set("Authorization", `Bearer ${aliceToken}`)
      .send({ bio: "Restored About" });

    const clearStatusRes = await request(env.app)
      .patch("/api/v1/users/profile")
      .set("Authorization", `Bearer ${aliceToken}`)
      .send({ customStatus: "" });
    assert.equal(clearStatusRes.status, 200);
    assert.equal(clearStatusRes.body.data.user.customStatus, "");
    assert.equal(clearStatusRes.body.data.user.bio, "Restored About");
  });

  await t.test("7-10. Persistence across /users/me, /auth/check, contact view, and Web <-> Mobile real-time socket sync", async () => {
    // Mobile updates About; Web socket + Alice Mobile socket receive user:profile-updated
    const webNotice = waitForSocketEvent(
      alice.socket,
      "user:profile-updated",
      4000,
      (p) => String(p?.userId) === aliceId,
    );
    const bobNotice = waitForSocketEvent(
      bob.socket,
      "user:profile-updated",
      4000,
      (p) => String(p?.userId) === aliceId,
    );

    const mobilePatch = await request(env.app)
      .patch("/api/v1/users/profile")
      .set("Authorization", `Bearer ${aliceMobileToken}`)
      .send({ bio: "Mobile About update" });
    assert.equal(mobilePatch.status, 200);
    await Promise.all([webNotice, bobNotice]);

    // Web updates customStatus; Mobile socket receives user:profile-updated
    const mobileNotice = waitForSocketEvent(
      aliceMobileSocket,
      "user:profile-updated",
      4000,
      (p) => String(p?.userId) === aliceId,
    );
    const webPatch = await request(env.app)
      .patch("/api/v1/users/profile")
      .set("Authorization", `Bearer ${aliceToken}`)
      .send({ customStatus: "Web live status" });
    assert.equal(webPatch.status, 200);
    await mobileNotice;

    // Verify persistence on /users/me, /auth/check, DB, and Bob's viewer endpoint
    const [meRes, checkRes, viewerRes, dbUser] = await Promise.all([
      request(env.app)
        .get("/api/v1/users/me")
        .set("Authorization", `Bearer ${aliceToken}`),
      request(env.app)
        .get("/api/v1/auth/check")
        .set("Authorization", `Bearer ${aliceToken}`),
      request(env.app)
        .get(`/api/v1/users/${aliceId}/profile`)
        .set("Authorization", `Bearer ${bobToken}`),
      User.findById(aliceId).select("bio customStatus status").lean(),
    ]);

    assert.equal(meRes.status, 200);
    assert.equal(meRes.body.data.user.bio, "Mobile About update");
    assert.equal(meRes.body.data.user.customStatus, "Web live status");

    assert.equal(checkRes.status, 200);
    const checkUser = checkRes.body.data.user ?? checkRes.body.data;
    assert.equal(checkUser.bio, "Mobile About update");
    assert.equal(checkUser.customStatus, "Web live status");
    assert.equal(checkUser.status, "active");

    assert.equal(viewerRes.status, 200);
    assert.equal(viewerRes.body.data.user.bio, "Mobile About update");
    assert.equal(viewerRes.body.data.user.customStatus, "Web live status");

    assert.equal(dbUser.bio, "Mobile About update");
    assert.equal(dbUser.customStatus, "Web live status");
    assert.equal(dbUser.status, "active");
  });

  await t.test("11-12. Independent length validation, editable fullName, and ignoring forbidden account status injection", async () => {
    const tooLongBio = await request(env.app)
      .patch("/api/v1/users/profile")
      .set("Authorization", `Bearer ${aliceToken}`)
      .send({ bio: "a".repeat(161) });
    assert.equal(tooLongBio.status, 400);

    const tooLongStatus = await request(env.app)
      .patch("/api/v1/users/profile")
      .set("Authorization", `Bearer ${aliceToken}`)
      .send({ customStatus: "s".repeat(121) });
    assert.equal(tooLongStatus.status, 400);

    const nameOnly = await request(env.app)
      .patch("/api/v1/users/profile")
      .set("Authorization", `Bearer ${aliceToken}`)
      .send({ fullName: "Alice Renamed", status: "banned" });
    assert.equal(nameOnly.status, 200);
    assert.equal(nameOnly.body.data.user.fullName, "Alice Renamed");
    assert.equal(nameOnly.body.data.user.status, "active");
    assert.equal(nameOnly.body.data.user.bio, "Mobile About update");
    assert.equal(nameOnly.body.data.user.customStatus, "Web live status");
  });
});
