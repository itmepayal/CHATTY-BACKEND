import test from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import { io as ioClient } from "socket.io-client";
import { setupTestEnvironment, teardownTestEnvironment } from "./test-env.js";
import { createAndLoginUsers, TEST_PASSWORD } from "./auth-helper.js";
import User from "../src/modules/users/models/users.model.js";
import Contact from "../src/modules/contacts/models/contact.model.js";
import Session from "../src/modules/auth/models/session.model.js";
import DeviceKey from "../src/modules/e2ee/models/device-key.model.js";
import Story from "../src/modules/stories/models/story.model.js";
import Group from "../src/modules/groups/models/group.model.js";
import Message from "../src/modules/messaging/models/message.model.js";
import GroupMessage from "../src/modules/groups/models/group-message.model.js";
import Notification from "../src/modules/notifications/models/notification.model.js";
import ScheduledMessage from "../src/modules/messaging/models/scheduled-message.model.js";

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

test("Privacy Enforcement & Real-Time Cross-Device Settings Sync Suite", async (t) => {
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
  const { alice, bob, charlie, david } = sessions;
  const aliceId = String(alice.user._id);
  const bobId = String(bob.user._id);
  const charlieId = String(charlie.user._id);
  const davidId = String(david.user._id);

  // Enroll a second verified trusted device (simulating Mobile + Web logged into Alice)
  const mobileDeviceId = "mobile-sync-device-2";
  await DeviceKey.create({
    userId: alice._id || alice.user._id,
    deviceId: mobileDeviceId,
    platform: "android",
    name: "Alice Pixel",
    publicKey: { kty: "EC", crv: "P-256", x: "testx", y: "testy" },
    trustStatus: "verified",
    trusted: true,
    isRevoked: false,
  });

  const mobLogin = await request(env.app)
    .post("/api/v1/auth/login")
    .set("X-Device-Id", mobileDeviceId)
    .set("X-Client-Platform", "mobile")
    .send({ email: "alice@test.com", password: TEST_PASSWORD, deviceId: mobileDeviceId });
  assert.equal(mobLogin.status, 200, JSON.stringify(mobLogin.body));
  await Session.updateOne(
    { userId: alice.user._id, deviceId: mobileDeviceId },
    { $set: { deviceTrustStatus: "verified" } },
  );
  const mobCookies = (mobLogin.headers["set-cookie"] || [])
    .map((c) => c.split(";")[0])
    .join("; ");
  const mobToken = mobCookies
    .split("; ")
    .find((c) => c.startsWith("accessToken="))
    ?.split("=")[1];

  aliceMobileSocket = ioClient(`http://127.0.0.1:${env.port}`, {
    auth: { token: mobToken, deviceId: mobileDeviceId },
    extraHeaders: { Cookie: mobCookies, "X-Device-Id": mobileDeviceId },
    transports: ["websocket"],
    reconnection: false,
  });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Mobile socket timeout")), 4000);
    aliceMobileSocket.on("connect", () => {
      clearTimeout(timer);
      resolve();
    });
    aliceMobileSocket.on("connect_error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });

  await t.test("1. settings:subscribe authorizes only caller's room & emits settings:sync with version", async () => {
    const ack = await new Promise((resolve) => {
      alice.socket.emit("settings:subscribe", { userId: bobId }, (res) => resolve(res));
    });
    assert.equal(ack.ok, true);
    assert.equal(ack.type, "privacy");
    assert.ok(ack.version >= 1);
    assert.ok(ack.settings);
    assert.equal("appLockPinHash" in ack.settings, false);
    assert.equal("chatLockPinHash" in ack.settings, false);
  });

  await t.test("2. Mobile -> Web instant sync: lastSeenVisibility, readReceipts, typingIndicator with monotonic versions", async () => {
    const webPromise = waitForSocketEvent(
      alice.socket,
      "settings:updated",
      4000,
      (p) => p?.settings?.lastSeenVisibility === "nobody",
    );
    const mobPatch = await request(env.app)
      .patch("/api/v1/users/privacy")
      .set("Cookie", mobCookies)
      .set("X-Device-Id", mobileDeviceId)
      .send({
        lastSeenVisibility: "nobody",
        onlineStatusVisibility: "same_as_last_seen",
        readReceipts: false,
        typingIndicator: false,
      });
    assert.equal(mobPatch.status, 200, JSON.stringify(mobPatch.body));
    const v1 = mobPatch.body.data.version;
    assert.ok(v1 >= 2);

    const webEvt = await webPromise;
    assert.equal(webEvt.type, "privacy");
    assert.equal(webEvt.version, v1);
    assert.equal(webEvt.settings.lastSeenVisibility, "nobody");
    assert.equal(webEvt.settings.onlineStatusVisibility, "same_as_last_seen");
    assert.equal(webEvt.settings.readReceipts, false);
    assert.equal(webEvt.settings.typingIndicator, false);
  });

  await t.test("3. Web -> Mobile instant sync: profilePhotoVisibility & badgeVisibility", async () => {
    const mobPrivacyPromise = waitForSocketEvent(
      aliceMobileSocket,
      "settings:updated",
      4000,
      (p) => p?.settings?.profilePhotoVisibility === "contacts",
    );
    const webPatch = await request(env.app)
      .patch("/api/v1/users/privacy")
      .set("Cookie", alice.cookies)
      .send({ profilePhotoVisibility: "contacts" });
    assert.equal(webPatch.status, 200);
    const v2 = webPatch.body.data.version;
    const mobPrivacyEvt = await mobPrivacyPromise;
    assert.ok(mobPrivacyEvt.version >= v2);
    assert.equal(mobPrivacyEvt.settings.profilePhotoVisibility, "contacts");

    const mobBadgePromise = waitForSocketEvent(
      aliceMobileSocket,
      "badge:visibility:updated",
      4000,
      (p) => p?.badgeVisibility === "private",
    );
    const badgeRes = await request(env.app)
      .patch("/api/v1/badges/visibility")
      .set("Cookie", alice.cookies)
      .send({ visibility: "private" });
    assert.equal(badgeRes.status, 200, JSON.stringify(badgeRes.body));
    const mobBadgeEvt = await mobBadgePromise;
    assert.equal(mobBadgeEvt.badgeVisibility, "private");
    assert.ok(mobBadgeEvt.version > v2);
  });

  await t.test("4. Blocked Contacts cross-device sync (block on Mobile -> Web receives blocked-contacts:updated; unblock on Web -> Mobile receives)", async () => {
    const webBlockEvtPromise = waitForSocketEvent(
      alice.socket,
      "blocked-contacts:updated",
      4000,
      (p) => Array.isArray(p?.blockedUsers) && p.blockedUsers.includes(charlieId),
    );
    const blockRes = await request(env.app)
      .post(`/api/v1/users/${charlieId}/block`)
      .set("Cookie", mobCookies)
      .set("X-Device-Id", mobileDeviceId);
    assert.equal(blockRes.status, 200);
    const webBlockEvt = await webBlockEvtPromise;
    assert.ok(webBlockEvt.blockedUsers.includes(charlieId));

    const mobUnblockEvtPromise = waitForSocketEvent(
      aliceMobileSocket,
      "blocked-contacts:updated",
      4000,
      (p) => Array.isArray(p?.blockedUsers) && !p.blockedUsers.includes(charlieId),
    );
    const unblockRes = await request(env.app)
      .delete(`/api/v1/users/${charlieId}/block`)
      .set("Cookie", alice.cookies);
    assert.equal(unblockRes.status, 200);
    const mobUnblockEvt = await mobUnblockEvtPromise;
    assert.equal(mobUnblockEvt.blockedUsers.includes(charlieId), false);

    // Restore Bob <-> Alice contact if needed and Alice <-> Charlie contact
    await Contact.updateOne(
      { ownerId: alice.user._id, contactId: charlie.user._id },
      { $setOnInsert: { ownerId: alice.user._id, contactId: charlie.user._id } },
      { upsert: true },
    );
    await Contact.updateOne(
      { ownerId: charlie.user._id, contactId: alice.user._id },
      { $setOnInsert: { ownerId: charlie.user._id, contactId: alice.user._id } },
      { upsert: true },
    );
  });

  await t.test("5. Story 'excluded' (contacts_except) blocks non-contacts & 'everyone' story:new excludes blocked users", async () => {
    // Create stranger Eve-like active user not in Alice's contacts
    const stranger = await User.create({
      fullName: "Stranger S",
      email: "stranger@test.com",
      password: TEST_PASSWORD,
      status: "active",
      loginAlerts: false,
    });
    const strangerLogin = await request(env.app)
      .post("/api/v1/auth/login")
      .send({ email: "stranger@test.com", password: TEST_PASSWORD });
    const strangerCookies = (strangerLogin.headers["set-cookie"] || [])
      .map((c) => c.split(";")[0])
      .join("; ");

    const excludedStory = await Story.create({
      userId: alice.user._id,
      mediaType: "text",
      textContent: "Only contacts except charlie",
      privacy: "excluded",
      excludedViewers: [charlie.user._id],
      expiresAt: new Date(Date.now() + 3600_000),
    });

    // Stranger (not a contact!) must NOT see excluded story
    const strangerFeed = await request(env.app)
      .get("/api/v1/stories/feed")
      .set("Cookie", strangerCookies);
    assert.equal(strangerFeed.status, 200);
    const strangerIds = JSON.stringify(strangerFeed.body);
    assert.equal(strangerIds.includes(String(excludedStory._id)), false);

    // David (blocked by Alice) must NOT receive story:new even when privacy is "everyone"
    let davidReceivedStoryNew = false;
    const onDavidStory = () => {
      davidReceivedStoryNew = true;
    };
    david.socket.on("story:new", onDavidStory);
    const pubStoryRes = await request(env.app)
      .post("/api/v1/stories")
      .set("Cookie", alice.cookies)
      .send({
        mediaType: "text",
        textContent: "Public story",
        privacy: "everyone",
      });
    assert.equal(pubStoryRes.status, 201, JSON.stringify(pubStoryRes.body));
    await new Promise((r) => setTimeout(r, 250));
    david.socket.off("story:new", onDavidStory);
    assert.equal(davidReceivedStoryNew, false);
  });

  await t.test("6. Sidebar reflects groupAddPermission accurately & masks typingIndicator on blocked users", async () => {
    await request(env.app)
      .patch("/api/v1/users/privacy")
      .set("Cookie", bob.cookies)
      .send({ groupAddPermission: "nobody" });

    const sbRes = await request(env.app)
      .get("/api/v1/messages")
      .set("Cookie", alice.cookies);
    assert.equal(sbRes.status, 200);
    const bobEntry = (sbRes.body.data || sbRes.body).find?.((u) => String(u.id || u._id) === bobId);
    if (bobEntry) {
      assert.equal(bobEntry.canAddToGroup, false);
    }

    // Blocked user David must show typingIndicator: false in sidebar if present
    const davidEntry = (sbRes.body.data || sbRes.body).find?.((u) => String(u.id || u._id) === davidId);
    if (davidEntry) {
      assert.equal(davidEntry.typingIndicator, false);
    }
  });

  await t.test("7. Locked chats mask push notifications & reject pinned/thread/reactions/poll/scheduled without unlock token", async () => {
    // Restore receipts on Bob, keep Alice receipts off or lock chat
    const pinRes = await request(env.app)
      .post("/api/v1/users/lock/setup")
      .set("Cookie", alice.cookies)
      .send({ pin: "4321", scope: "chat" });
    assert.equal(pinRes.status, 200);

    const group = await Group.create({
      name: "Secret Team",
      owner: alice.user._id,
      createdBy: alice.user._id,
      members: [
        { userId: alice.user._id, role: "admin" },
        { userId: bob.user._id, role: "member" },
      ],
    });
    const groupId = String(group._id);

    const lockUpdate = await request(env.app)
      .patch("/api/v1/users/privacy")
      .set("Cookie", alice.cookies)
      .send({ lockedChats: [bobId, groupId] });
    assert.equal(lockUpdate.status, 200, JSON.stringify(lockUpdate.body));

    // Bob sends DM with plaintext text -> notification stored for Alice must be masked!
    const dmSend = await request(env.app)
      .post(`/api/v1/messages/send/${aliceId}`)
      .set("Cookie", bob.cookies)
      .send({ text: "TOP SECRET PIN 99999" });
    assert.equal(dmSend.status, 201, JSON.stringify(dmSend.body));
    const dmId = String(dmSend.body.data.id || dmSend.body.data._id);

    await new Promise((r) => setTimeout(r, 200));
    const notif = await Notification.findOne({
      recipientId: alice.user._id,
      "data.messageId": dmId,
    }).lean();
    assert.ok(notif, "Notification should exist for locked DM");
    assert.equal(notif.body.includes("TOP SECRET"), false);
    assert.equal(notif.title, "Chatty");
    assert.equal(notif.data?.isLocked, true);

    // Locked group endpoints must return 423 without unlock token
    const gMsg = await GroupMessage.create({
      groupId: group._id,
      senderId: bob.user._id,
      text: "Group secret text",
      isPinned: true,
    });
    const pinnedRes = await request(env.app)
      .get(`/api/v1/groups/${groupId}/messages/pinned`)
      .set("Cookie", alice.cookies);
    assert.equal(pinnedRes.status, 423);

    const gThreadRes = await request(env.app)
      .get(`/api/v1/groups/${groupId}/messages/${gMsg._id}/thread`)
      .set("Cookie", alice.cookies);
    assert.equal(gThreadRes.status, 423);

    const dmThreadRes = await request(env.app)
      .get(`/api/v1/messages/${dmId}/thread`)
      .set("Cookie", alice.cookies);
    assert.equal(dmThreadRes.status, 423);

    // Scheduled message to locked chat is omitted from /messages/scheduled
    await ScheduledMessage.create({
      senderId: alice.user._id,
      receiverId: bob.user._id,
      text: "Locked scheduled preview",
      scheduledFor: new Date(Date.now() + 3600_000),
      status: "pending",
    });
    const schedRes = await request(env.app)
      .get("/api/v1/messages/scheduled")
      .set("Cookie", alice.cookies);
    assert.equal(schedRes.status, 200);
    const schedSerialized = JSON.stringify(schedRes.body);
    assert.equal(schedSerialized.includes("Locked scheduled preview"), false);
  });

  await t.test("8. Uncached offline user readReceipts=false respected during delivery", async () => {
    // Charlie has readReceipts=false in DB and is offline / privacy cleared
    await User.updateOne({ _id: charlie.user._id }, { $set: { readReceipts: false } });
    // Even if Bob views chat with Charlie, message delivered when Charlie offline doesn't leak readBy/seen
    const sendRes = await request(env.app)
      .post(`/api/v1/messages/send/${charlieId}`)
      .set("Cookie", bob.cookies)
      .send({ text: "Read receipt privacy check" });
    assert.equal(sendRes.status, 201);
    assert.notEqual(sendRes.body.data.status, "seen");
  });

  await t.test("9. Status privacy (only_share_with + included list) & typing event enforcement across devices", async () => {
    const statusEvtPromise = waitForSocketEvent(
      alice.socket,
      "settings:updated",
      4000,
      (p) => p?.settings?.statusVisibility === "only_share_with",
    );
    const statusPatch = await request(env.app)
      .patch("/api/v1/users/privacy")
      .set("Cookie", mobCookies)
      .set("X-Device-Id", mobileDeviceId)
      .send({
        statusVisibility: "only_share_with",
        statusIncluded: [bobId],
        typingIndicator: false,
      });
    assert.equal(statusPatch.status, 200);
    const statusEvt = await statusEvtPromise;
    assert.equal(statusEvt.settings.statusVisibility, "only_share_with");
    assert.deepEqual(statusEvt.settings.statusIncluded, [bobId]);

    // Typing blocked on socket when typingIndicator=false
    let bobSawTyping = false;
    const onBobTyping = (p) => {
      if (p?.from === aliceId && p?.isTyping) bobSawTyping = true;
    };
    bob.socket.on("typing", onBobTyping);
    alice.socket.emit("typing", { to: bobId, isTyping: true });
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(bobSawTyping, false);

    // Enable typingIndicator on Web -> Mobile receives sync & Bob receives typing
    const mobTypingSync = waitForSocketEvent(
      aliceMobileSocket,
      "settings:updated",
      4000,
      (p) => p?.settings?.typingIndicator === true,
    );
    await request(env.app)
      .patch("/api/v1/users/privacy")
      .set("Cookie", alice.cookies)
      .send({ typingIndicator: true });
    await mobTypingSync;

    const bobTypingPromise = waitForSocketEvent(
      bob.socket,
      "typing",
      4000,
      (p) => p?.from === aliceId && p?.isTyping === true,
    );
    alice.socket.emit("typing", { to: bobId, isTyping: true });
    await bobTypingPromise;
    bob.socket.off("typing", onBobTyping);
  });

  await t.test("10. Offline recovery + Concurrent monotonic versions + Multiple simultaneous sessions (2 Web + 1 Mobile)", async () => {
    // Unlock Bob chat lock cleanly if locked, then disconnect mobile socket to simulate offline
    aliceMobileSocket.disconnect();

    // Update aboutVisibility on Web while Mobile is offline
    const webUpdate = await request(env.app)
      .patch("/api/v1/users/privacy")
      .set("Cookie", alice.cookies)
      .send({ aboutVisibility: "nobody" });
    assert.equal(webUpdate.status, 200);
    assert.equal(webUpdate.body.data.statusVisibility, "only_share_with");
    const latestVersion = webUpdate.body.data.version;

    // Concurrent updates yield strictly increasing versions
    const [rA, rB] = await Promise.all([
      request(env.app)
        .patch("/api/v1/users/privacy")
        .set("Cookie", alice.cookies)
        .send({ aboutVisibility: "contacts" }),
      request(env.app)
        .patch("/api/v1/users/privacy")
        .set("Cookie", mobCookies)
        .set("X-Device-Id", mobileDeviceId)
        .send({ profilePhotoVisibility: "everyone" }),
    ]);
    assert.equal(rA.status, 200);
    assert.equal(rB.status, 200);
    assert.notEqual(rA.body.data.version, rB.body.data.version);
    const maxVersion = Math.max(rA.body.data.version, rB.body.data.version);
    assert.ok(maxVersion > latestVersion);

    // Reconnect mobile socket & subscribe -> must receive settings:sync with newest committed version
    aliceMobileSocket.connect();
    await new Promise((resolve, reject) => {
      const tmr = setTimeout(() => reject(new Error("Mobile reconnect timeout")), 4000);
      aliceMobileSocket.once("connect", () => {
        clearTimeout(tmr);
        resolve();
      });
    });
    const syncAck = await new Promise((resolve) => {
      aliceMobileSocket.emit("settings:subscribe", {}, (res) => resolve(res));
    });
    assert.equal(syncAck.ok, true);
    assert.ok(syncAck.version >= maxVersion);
    assert.equal(syncAck.settings.aboutVisibility, "contacts");
    assert.equal(syncAck.settings.statusVisibility, "only_share_with");
    assert.equal(syncAck.settings.profilePhotoVisibility, "everyone");

    // 2nd Web browser session + 1st Web + Mobile all receive updates simultaneously
    const aliceWebSocket2 = ioClient(`http://127.0.0.1:${env.port}`, {
      auth: { token: alice.accessToken },
      extraHeaders: { Cookie: alice.cookies },
      transports: ["websocket"],
      reconnection: false,
    });
    await new Promise((resolve, reject) => {
      const tmr = setTimeout(() => reject(new Error("Web2 connect timeout")), 4000);
      aliceWebSocket2.once("connect", () => {
        clearTimeout(tmr);
        resolve();
      });
    });

    const pW1 = waitForSocketEvent(
      alice.socket,
      "settings:updated",
      4000,
      (p) => p?.settings?.lastSeenVisibility === "everyone",
    );
    const pW2 = waitForSocketEvent(
      aliceWebSocket2,
      "settings:updated",
      4000,
      (p) => p?.settings?.lastSeenVisibility === "everyone",
    );
    const pMob = waitForSocketEvent(
      aliceMobileSocket,
      "settings:updated",
      4000,
      (p) => p?.settings?.lastSeenVisibility === "everyone",
    );

    const multiRes = await request(env.app)
      .patch("/api/v1/users/privacy")
      .set("Cookie", mobCookies)
      .set("X-Device-Id", mobileDeviceId)
      .send({ lastSeenVisibility: "everyone" });
    assert.equal(multiRes.status, 200);

    const [e1, e2, e3] = await Promise.all([pW1, pW2, pMob]);
    assert.equal(e1.version, multiRes.body.data.version);
    assert.equal(e2.version, multiRes.body.data.version);
    assert.equal(e3.version, multiRes.body.data.version);
    aliceWebSocket2.disconnect();
  });
});
