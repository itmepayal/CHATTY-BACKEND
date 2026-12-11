import test from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import { io as ioClient } from "socket.io-client";
import { setupTestEnvironment, teardownTestEnvironment } from "./test-env.js";
import { createAndLoginUsers, TEST_PASSWORD } from "./auth-helper.js";
import User from "../src/modules/users/models/users.model.js";
import Contact from "../src/modules/contacts/models/contact.model.js";
import Message from "../src/modules/messaging/models/message.model.js";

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

test("Status Updates as Single Source of Truth for Contact Info Custom Status (12 Regression Scenarios)", async (t) => {
  const env = await setupTestEnvironment();
  let sessions;
  let aliceMobileSocket;
  let aliceMobileToken;

  t.after(async () => {
    try {
      aliceMobileSocket?.disconnect?.();
    } catch {}
    await teardownTestEnvironment(env, sessions?.allSessions);
  });

  sessions = await createAndLoginUsers(env.app, env.port, { makeContacts: false });
  const { alice, bob, charlie, david } = sessions;

  const aliceId = String(alice.user._id);
  const bobId = String(bob.user._id);
  const charlieId = String(charlie.user._id);

  // Contacts setup: Alice has Bob & Charlie as accepted contacts; David is unblocked and NOT a contact.
  await User.updateOne({ _id: aliceId }, { $set: { blockedUsers: [] } });
  await Contact.deleteMany({});
  await Contact.create([
    { ownerId: aliceId, contactId: bobId, nickname: "Bob" },
    { ownerId: bobId, contactId: aliceId, nickname: "Alice" },
    { ownerId: aliceId, contactId: charlieId, nickname: "Charlie" },
    { ownerId: charlieId, contactId: aliceId, nickname: "Alice" },
  ]);

  // Seed direct messages so sidebar.service.js includes Alice for Bob and Charlie
  await Message.deleteMany({});
  await Message.create([
    { senderId: aliceId, receiverId: bobId, text: "Hi Bob" },
    { senderId: aliceId, receiverId: charlieId, text: "Hi Charlie" },
  ]);

  // Seed Alice's Bio and Custom Status (with emoji)
  await User.findByIdAndUpdate(aliceId, {
    $set: {
      bio: "Senior engineer building Chatty",
      customStatus: "☕ Focusing on deep work",
      aboutVisibility: "everyone",
      statusVisibility: "contacts",
      statusExceptions: [],
      statusIncluded: [],
    },
  });

  // Connect a second concurrent Mobile session for Alice
  const mobileLoginRes = await request(env.app)
    .post("/api/v1/auth/login")
    .set("User-Agent", "Chatty-Expo-Android/1.0")
    .send({
      email: "alice@test.com",
      password: TEST_PASSWORD,
      deviceId: "alice-mobile-status-truth-1",
    });
  assert.equal(mobileLoginRes.status, 200);
  const mobileCookies = mobileLoginRes.headers["set-cookie"] || [];
  aliceMobileToken =
    mobileLoginRes.body?.data?.token?.accessToken ||
    mobileLoginRes.body?.data?.accessToken ||
    mobileCookies
      .find((c) => c.startsWith("accessToken="))
      ?.split(";")[0]
      ?.split("=")[1];
  assert.ok(aliceMobileToken, "Expected mobile access token");

  aliceMobileSocket = ioClient(`http://127.0.0.1:${env.port}`, {
    auth: { token: aliceMobileToken, deviceId: "alice-mobile-status-truth-1" },
    transports: ["websocket"],
  });
  await new Promise((resolve, reject) => {
    aliceMobileSocket.once("connect", resolve);
    aliceMobileSocket.once("connect_error", reject);
  });

  const getProfileAs = async (viewerCookies, targetId = aliceId) => {
    const res = await request(env.app)
      .get(`/api/v1/users/${targetId}/profile`)
      .set("Cookie", viewerCookies);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    return res.body.data.user;
  };

  const getContactAs = async (viewerCookies, targetId = aliceId) => {
    const res = await request(env.app)
      .get(`/api/v1/contacts/${targetId}`)
      .set("Cookie", viewerCookies);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    return res.body.data.contact ?? res.body.data;
  };

  const getSidebarAs = async (viewerCookies) => {
    const res = await request(env.app)
      .get("/api/v1/messages")
      .set("Cookie", viewerCookies);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    return Array.isArray(res.body.data)
      ? res.body.data
      : res.body.data.users ?? res.body.data;
  };

  await t.test("TEST 1 & 2: Status Updates = My contacts -> visible to accepted contact (Bob), hidden from non-contact (Dave)", async () => {
    const patchRes = await request(env.app)
      .patch("/api/v1/users/privacy")
      .set("Cookie", alice.cookies)
      .send({ statusVisibility: "contacts" });
    assert.equal(patchRes.status, 200);
    assert.equal("customStatusVisibility" in patchRes.body.data, false);
    assert.equal("customStatusExceptions" in patchRes.body.data, false);

    // Accepted contact Bob sees customStatus across /profile, /contacts/:id, and sidebar
    const [bobProfile, bobContact, bobSidebar, daveProfile] = await Promise.all([
      getProfileAs(bob.cookies),
      getContactAs(bob.cookies),
      getSidebarAs(bob.cookies),
      getProfileAs(david.cookies),
    ]);

    assert.equal(bobProfile.customStatus, "☕ Focusing on deep work");
    assert.equal(bobProfile.isCustomStatusRestricted, false);
    assert.equal(bobContact.customStatus, "☕ Focusing on deep work");
    assert.equal(bobContact.isCustomStatusRestricted, false);
    const aliceInBobSidebar = bobSidebar.find((u) => String(u.id || u._id) === aliceId);
    assert.ok(aliceInBobSidebar);
    assert.equal(aliceInBobSidebar.customStatus, "☕ Focusing on deep work");
    assert.equal(aliceInBobSidebar.isCustomStatusRestricted, false);

    // Non-contact Dave does NOT see customStatus
    assert.equal(daveProfile.customStatus, "");
    assert.equal(daveProfile.isCustomStatusRestricted, true);
    assert.equal("statusVisibility" in bobContact, false);
    assert.equal("statusIncluded" in bobContact, false);
    assert.equal("statusExceptions" in bobContact, false);
  });

  await t.test("TEST 3 & 4: Status Updates = My contacts, except... -> visible to non-excluded contact (Bob), hidden from excluded contact (Charlie) and non-contact (Dave)", async () => {
    const patchRes = await request(env.app)
      .patch("/api/v1/users/privacy")
      .set("Cookie", alice.cookies)
      .send({
        statusVisibility: "contacts_except",
        statusExceptions: [charlieId],
      });
    assert.equal(patchRes.status, 200);

    const [bobProfile, charlieProfile, charlieContact, charlieSidebar, daveProfile] =
      await Promise.all([
        getProfileAs(bob.cookies),
        getProfileAs(charlie.cookies),
        getContactAs(charlie.cookies),
        getSidebarAs(charlie.cookies),
        getProfileAs(david.cookies),
      ]);

    assert.equal(bobProfile.customStatus, "☕ Focusing on deep work");
    assert.equal(bobProfile.isCustomStatusRestricted, false);

    assert.equal(charlieProfile.customStatus, "");
    assert.equal(charlieProfile.isCustomStatusRestricted, true);
    assert.equal(charlieContact.customStatus, "");
    assert.equal(charlieContact.isCustomStatusRestricted, true);
    const aliceInCharlieSidebar = charlieSidebar.find((u) => String(u.id || u._id) === aliceId);
    assert.equal(aliceInCharlieSidebar.customStatus, "");
    assert.equal(aliceInCharlieSidebar.isCustomStatusRestricted, true);

    assert.equal(daveProfile.customStatus, "");
    assert.equal(daveProfile.isCustomStatusRestricted, true);
  });

  await t.test("TEST 5 & 6: Status Updates = Only share with... -> visible to selected contact (Charlie), hidden from non-selected contact (Bob) and non-contact (Dave)", async () => {
    const patchRes = await request(env.app)
      .patch("/api/v1/users/privacy")
      .set("Cookie", alice.cookies)
      .send({
        statusVisibility: "only_share_with",
        statusIncluded: [charlieId],
      });
    assert.equal(patchRes.status, 200);

    const [charlieProfile, charlieContact, bobProfile, bobContact, bobSidebar, daveProfile] =
      await Promise.all([
        getProfileAs(charlie.cookies),
        getContactAs(charlie.cookies),
        getProfileAs(bob.cookies),
        getContactAs(bob.cookies),
        getSidebarAs(bob.cookies),
        getProfileAs(david.cookies),
      ]);

    assert.equal(charlieProfile.customStatus, "☕ Focusing on deep work");
    assert.equal(charlieProfile.isCustomStatusRestricted, false);
    assert.equal(charlieContact.customStatus, "☕ Focusing on deep work");
    assert.equal(charlieContact.isCustomStatusRestricted, false);

    assert.equal(bobProfile.customStatus, "");
    assert.equal(bobProfile.isCustomStatusRestricted, true);
    assert.equal(bobContact.customStatus, "");
    assert.equal(bobContact.isCustomStatusRestricted, true);
    const aliceInBobSidebar = bobSidebar.find((u) => String(u.id || u._id) === aliceId);
    assert.equal(aliceInBobSidebar.customStatus, "");
    assert.equal(aliceInBobSidebar.isCustomStatusRestricted, true);

    assert.equal(daveProfile.customStatus, "");
    assert.equal(daveProfile.isCustomStatusRestricted, true);
  });

  await t.test("TEST 7 & 8: Independence between About Me and Status Updates", async () => {
    // TEST 7: About Me = Nobody, Status Updates = My contacts -> Bob sees Custom Status, NOT About Bio
    await request(env.app)
      .patch("/api/v1/users/privacy")
      .set("Cookie", alice.cookies)
      .send({ aboutVisibility: "nobody", statusVisibility: "contacts" });

    const test7Bob = await getProfileAs(bob.cookies);
    assert.equal(test7Bob.bio, "");
    assert.equal(test7Bob.isAboutRestricted, true);
    assert.equal(test7Bob.customStatus, "☕ Focusing on deep work");
    assert.equal(test7Bob.isCustomStatusRestricted, false);

    // TEST 8: About Me = Everyone, Status Updates = Only share with [charlieId] -> Bob sees About Bio, NOT Custom Status
    await request(env.app)
      .patch("/api/v1/users/privacy")
      .set("Cookie", alice.cookies)
      .send({
        aboutVisibility: "everyone",
        statusVisibility: "only_share_with",
        statusIncluded: [charlieId],
      });

    const test8Bob = await getProfileAs(bob.cookies);
    assert.equal(test8Bob.bio, "Senior engineer building Chatty");
    assert.equal(test8Bob.isAboutRestricted, false);
    assert.equal(test8Bob.customStatus, "");
    assert.equal(test8Bob.isCustomStatusRestricted, true);
  });

  await t.test("TEST 9 & 10: Mobile <-> Browser cross-device Status Updates sync and immediate Contact Info enforcement", async () => {
    // Mobile changes Status Updates to My contacts -> Web receives settings:updated & Bob receives user:profile-updated
    const webSyncPromise = waitForSocketEvent(
      alice.socket,
      "settings:updated",
      4000,
      (p) => p?.settings?.statusVisibility === "contacts",
    );
    const bobRefreshPromise = waitForSocketEvent(
      bob.socket,
      "user:profile-updated",
      4000,
      (p) => String(p?.userId) === aliceId,
    );

    const mobilePatch = await request(env.app)
      .patch("/api/v1/users/privacy")
      .set("Authorization", `Bearer ${aliceMobileToken}`)
      .set("X-Device-Id", "alice-mobile-status-truth-1")
      .send({ statusVisibility: "contacts" });
    assert.equal(mobilePatch.status, 200);

    const [webEvt] = await Promise.all([webSyncPromise, bobRefreshPromise]);
    assert.equal(webEvt.settings.statusVisibility, "contacts");
    assert.equal((await getProfileAs(bob.cookies)).customStatus, "☕ Focusing on deep work");

    // Browser changes Status Updates to contacts_except [bobId] -> Mobile receives settings:updated & Bob loses access
    const mobileSyncPromise = waitForSocketEvent(
      aliceMobileSocket,
      "settings:updated",
      4000,
      (p) =>
        p?.settings?.statusVisibility === "contacts_except" &&
        p?.settings?.statusExceptions?.includes(bobId),
    );
    const webPatch = await request(env.app)
      .patch("/api/v1/users/privacy")
      .set("Cookie", alice.cookies)
      .send({ statusVisibility: "contacts_except", statusExceptions: [bobId] });
    assert.equal(webPatch.status, 200);
    await mobileSyncPromise;

    const bobAfterWebPatch = await getProfileAs(bob.cookies);
    assert.equal(bobAfterWebPatch.customStatus, "");
    assert.equal(bobAfterWebPatch.isCustomStatusRestricted, true);
  });

  await t.test("TEST 11: Blocked viewer never accesses Custom Status even when statusVisibility is contacts or included", async () => {
    await request(env.app)
      .patch("/api/v1/users/privacy")
      .set("Cookie", alice.cookies)
      .send({
        statusVisibility: "only_share_with",
        statusIncluded: [charlieId],
      });

    // Alice blocks Charlie
    const blockRes = await request(env.app)
      .post(`/api/v1/users/${charlieId}/block`)
      .set("Cookie", alice.cookies);
    assert.equal(blockRes.status, 200);

    const charlieBlockedProfile = await getProfileAs(charlie.cookies);
    assert.equal(charlieBlockedProfile.customStatus, "");
    assert.equal(charlieBlockedProfile.isCustomStatusRestricted, true);

    // Unblock Charlie to keep clean state
    const unblockRes = await request(env.app)
      .delete(`/api/v1/users/${charlieId}/block`)
      .set("Cookie", alice.cookies);
    assert.equal(unblockRes.status, 200);
  });

  await t.test("TEST 12: Owner has empty Custom Status -> authorized viewer gets empty customStatus with isCustomStatusRestricted=false", async () => {
    // Re-add contact relationship after unblock (block removes contact links)
    await Contact.create([
      { ownerId: aliceId, contactId: charlieId, nickname: "Charlie" },
      { ownerId: charlieId, contactId: aliceId, nickname: "Alice" },
    ]);

    const clearRes = await request(env.app)
      .patch("/api/v1/users/profile")
      .set("Cookie", alice.cookies)
      .send({ customStatus: "" });
    assert.equal(clearRes.status, 200);

    await request(env.app)
      .patch("/api/v1/users/privacy")
      .set("Cookie", alice.cookies)
      .send({ statusVisibility: "contacts" });

    const charlieAuthorizedEmpty = await getProfileAs(charlie.cookies);
    assert.equal(charlieAuthorizedEmpty.customStatus, "");
    assert.equal(charlieAuthorizedEmpty.isCustomStatusRestricted, false);

    // Non-contact Dave still gets isCustomStatusRestricted=true
    const daveUnauthorizedEmpty = await getProfileAs(david.cookies);
    assert.equal(daveUnauthorizedEmpty.customStatus, "");
    assert.equal(daveUnauthorizedEmpty.isCustomStatusRestricted, true);
  });
});
