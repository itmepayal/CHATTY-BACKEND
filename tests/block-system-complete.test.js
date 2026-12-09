import test from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import { setupTestEnvironment, teardownTestEnvironment } from "./test-env.js";
import { createAndLoginUsers, TEST_PASSWORD } from "./auth-helper.js";
import User from "../src/modules/users/models/users.model.js";
import Contact from "../src/modules/contacts/models/contact.model.js";
import ContactRequest, {
  CONTACT_REQUEST_STATUS,
} from "../src/modules/contacts/models/contact-request.model.js";
import Story from "../src/modules/stories/models/story.model.js";
import Badge from "../src/modules/badges/models/badge.model.js";
import UserBadge from "../src/modules/badges/models/user-badge.model.js";
import Message from "../src/modules/messaging/models/message.model.js";
import { isBlocked } from "../src/modules/privacy/services/block.service.js";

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

const ensureNoSocketEvent = (socket, eventName, waitMs = 350, predicate = null) =>
  new Promise((resolve, reject) => {
    const handler = (payload) => {
      if (!predicate || predicate(payload)) {
        clearTimeout(timer);
        socket.off(eventName, handler);
        reject(new Error(`Unexpected socket event "${eventName}" received while blocked`));
      }
    };
    const timer = setTimeout(() => {
      socket.off(eventName, handler);
      resolve();
    }, waitMs);
    socket.on(eventName, handler);
  });

test("Complete Block System: Automatic Contact Removal, Total Profile Privacy & Socket/Cache Enforcement", async (t) => {
  const env = await setupTestEnvironment();
  let sessions;

  t.after(async () => {
    await teardownTestEnvironment(env, sessions?.allSessions);
  });

  sessions = await createAndLoginUsers(env.app, env.port, { makeContacts: true });
  const alice = sessions.alice;
  const bob = sessions.bob;
  const charlie = sessions.charlie;
  const aliceId = String(alice.user._id);
  const bobId = String(bob.user._id);
  const aliceToken = alice.accessToken;
  const bobToken = bob.accessToken;

  // Populate rich profile data, badges, stories, and starred message for Alice & Bob
  const badge = await Badge.create({
    slug: "block-privacy-test-badge",
    name: "Privacy Champion",
    description: "Test badge",
    category: "community",
    visibility: "public",
    isActive: true,
    criteria: { type: "manual", threshold: 1 },
  });
  await Promise.all([
    User.findByIdAndUpdate(aliceId, {
      $set: {
        username: "alice_blk",
        phone: "+15550101001",
        bio: "Alice secret About",
        customStatus: "Alice secret Status",
        location: "Ahmedabad",
        website: "https://alice.example.com",
        avatar: { public_id: "alice_pic", url: "https://cdn.example.com/alice.jpg" },
        badgeVisibility: "public",
        featuredBadge: badge._id,
        aboutVisibility: "everyone",
        profilePhotoVisibility: "everyone",
        lastSeenVisibility: "everyone",
        onlineStatusVisibility: "everyone",
        showOnlineStatus: true,
      },
    }),
    User.findByIdAndUpdate(bobId, {
      $set: {
        username: "bob_blk",
        phone: "+15550101002",
        bio: "Bob About info",
        customStatus: "Bob Status info",
        location: "Mumbai",
        website: "https://bob.example.com",
        avatar: { public_id: "bob_pic", url: "https://cdn.example.com/bob.jpg" },
        badgeVisibility: "public",
        featuredBadge: badge._id,
        aboutVisibility: "everyone",
        profilePhotoVisibility: "everyone",
        lastSeenVisibility: "everyone",
        onlineStatusVisibility: "everyone",
        showOnlineStatus: true,
      },
    }),
    UserBadge.create({ userId: aliceId, badgeId: badge._id, badgeSlug: badge.slug, isFeatured: true }),
    UserBadge.create({ userId: bobId, badgeId: badge._id, badgeSlug: badge.slug, isFeatured: true }),
    Story.create({
      userId: aliceId,
      type: "text",
      text: "Alice private story",
      privacy: "contacts",
      expiresAt: new Date(Date.now() + 3600_000),
    }),
  ]);

  const seededMsg = await Message.create({
    senderId: aliceId,
    receiverId: bobId,
    text: "Hello before block",
    starredBy: [bobId, aliceId],
  });
  assert.ok(seededMsg._id);

  // Create a pending contact request Alice <-> Charlie, and also a stray pending request Bob -> Alice to test bidirectional invalidation
  const strayReq = await ContactRequest.create({
    senderId: bobId,
    recipientId: aliceId,
    note: "Please accept",
    status: CONTACT_REQUEST_STATUS.PENDING,
  });

  await t.test("1-7. Block triggers atomic bidirectional contact removal, request cancellation, and rejects re-add/requests", async () => {
    const bobRemovedEv = waitForSocketEvent(
      bob.socket,
      "contact:removed",
      4000,
      (p) => String(p?.contactId) === aliceId,
    );
    const bobInvalidatedEv = waitForSocketEvent(
      bob.socket,
      "contact:relationship-invalidated",
      4000,
      (p) => String(p?.userId) === aliceId,
    );
    const aliceBlockedEv = waitForSocketEvent(
      alice.socket,
      "contact:blocked",
      4000,
      (p) => String(p?.userId) === bobId,
    );

    const blockRes = await request(env.app)
      .post(`/api/v1/users/${bobId}/block`)
      .set("Authorization", `Bearer ${aliceToken}`);
    assert.equal(blockRes.status, 200);
    await Promise.all([bobRemovedEv, bobInvalidatedEv, aliceBlockedEv]);

    // Centralized isBlocked is bidirectional
    assert.equal(await isBlocked(aliceId, bobId), true);
    assert.equal(await isBlocked(bobId, aliceId), true);
    assert.equal(await isBlocked(aliceId, String(charlie.user._id)), false);

    // Contacts deleted in BOTH directions
    const [aHasB, bHasA] = await Promise.all([
      Contact.exists({ ownerId: aliceId, contactId: bobId }),
      Contact.exists({ ownerId: bobId, contactId: aliceId }),
    ]);
    assert.equal(Boolean(aHasB), false);
    assert.equal(Boolean(bHasA), false);

    // Contacts API returns neither
    const [aContacts, bContacts] = await Promise.all([
      request(env.app).get("/api/v1/contacts").set("Authorization", `Bearer ${aliceToken}`),
      request(env.app).get("/api/v1/contacts").set("Authorization", `Bearer ${bobToken}`),
    ]);
    assert.equal(aContacts.body.data.contacts.some((c) => String(c.id || c._id) === bobId), false);
    assert.equal(bContacts.body.data.contacts.some((c) => String(c.id || c._id) === aliceId), false);

    // Old pending requests invalidated
    const reqAfter = await ContactRequest.findById(strayReq._id).lean();
    assert.equal(reqAfter.status, CONTACT_REQUEST_STATUS.CANCELLED);

    // Neither can add or send contact request or accept old request
    const [addAB, addBA, reqAB, reqBA, bulkBA, acceptOld] = await Promise.all([
      request(env.app).post(`/api/v1/contacts/${bobId}`).set("Authorization", `Bearer ${aliceToken}`),
      request(env.app).post(`/api/v1/contacts/${aliceId}`).set("Authorization", `Bearer ${bobToken}`),
      request(env.app).post(`/api/v1/contacts/requests/${bobId}`).set("Authorization", `Bearer ${aliceToken}`),
      request(env.app).post(`/api/v1/contacts/requests/${aliceId}`).set("Authorization", `Bearer ${bobToken}`),
      request(env.app).post("/api/v1/contacts/bulk").set("Authorization", `Bearer ${bobToken}`).send({ contactIds: [aliceId] }),
      request(env.app).post(`/api/v1/contacts/requests/${strayReq._id}/accept`).set("Authorization", `Bearer ${aliceToken}`),
    ]);
    assert.equal(addAB.status, 403);
    assert.equal(addBA.status, 403);
    assert.equal(reqAB.status, 403);
    assert.equal(reqBA.status, 403);
    assert.equal(bulkBA.body.data.addedCount, 0);
    assert.equal(bulkBA.body.data.blockedCount, 1);
    assert.ok([400, 403].includes(acceptOld.status));
  });

  await t.test("8-14. Complete profile, bio, status/stories, lastSeen, online, badges, key, QR, starred & search privacy", async () => {
    const [
      bobViewsAliceProfile,
      aliceViewsBobProfile,
      bobViewsAliceBadges,
      aliceViewsBobBadges,
      bobStoryFeed,
      bobPublicKeyReq,
      bobQRReq,
      bobResolveQR,
      bobSearchAlice,
      aliceSearchBob,
      bobMutualWithAlice,
      bobStarredAlice,
    ] = await Promise.all([
      request(env.app).get(`/api/v1/users/${aliceId}/profile`).set("Authorization", `Bearer ${bobToken}`),
      request(env.app).get(`/api/v1/users/${bobId}/profile`).set("Authorization", `Bearer ${aliceToken}`),
      request(env.app).get(`/api/v1/badges/user/${aliceId}`).set("Authorization", `Bearer ${bobToken}`),
      request(env.app).get(`/api/v1/badges/user/${bobId}`).set("Authorization", `Bearer ${aliceToken}`),
      request(env.app).get("/api/v1/stories/feed").set("Authorization", `Bearer ${bobToken}`),
      request(env.app).get(`/api/v1/users/${aliceId}/public-key`).set("Authorization", `Bearer ${bobToken}`),
      request(env.app).get(`/api/v1/users/${aliceId}/qr`).set("Authorization", `Bearer ${bobToken}`),
      request(env.app).post("/api/v1/users/resolve-qr").set("Authorization", `Bearer ${bobToken}`).send({ payload: "alice_blk" }),
      request(env.app).get("/api/v1/contacts/search?q=alice_blk").set("Authorization", `Bearer ${bobToken}`),
      request(env.app).get("/api/v1/contacts/search?q=bob_blk").set("Authorization", `Bearer ${aliceToken}`),
      request(env.app).get(`/api/v1/contacts/mutual/${aliceId}`).set("Authorization", `Bearer ${bobToken}`),
      request(env.app).get(`/api/v1/users/starred-messages/${aliceId}`).set("Authorization", `Bearer ${bobToken}`),
    ]);

    // Profile endpoints scrub all private details in BOTH directions
    for (const u of [bobViewsAliceProfile.body.data.user, aliceViewsBobProfile.body.data.user]) {
      assert.equal(u.avatar, null);
      assert.equal(u.bio, "");
      assert.equal(u.customStatus, "");
      assert.equal(u.location, "");
      assert.equal(u.website, "");
      assert.equal(u.lastSeen, null);
      assert.equal(u.showOnlineStatus, false);
      assert.equal(u.featuredBadge, null);
      assert.equal(u.phone, undefined);
      assert.equal(u.email, undefined);
      assert.equal(u.canAddContact, false);
      assert.equal(u.canAddToGroup, false);
      assert.equal(u.isAboutRestricted, true);
      assert.equal(u.isPhotoRestricted, true);
      assert.equal(u.isLastSeenRestricted, true);
      assert.equal(u.isOnlineRestricted, true);
    }

    // Do not leak who blocked whom to the blocked user
    assert.equal(bobViewsAliceProfile.body.data.user.isBlocked, false);
    assert.equal(aliceViewsBobProfile.body.data.user.isBlocked, true);

    // Badges & featuredBadge hidden both directions
    assert.deepEqual(bobViewsAliceBadges.body.data.badges, []);
    assert.equal(bobViewsAliceBadges.body.data.featuredBadge, null);
    assert.deepEqual(aliceViewsBobBadges.body.data.badges, []);
    assert.equal(aliceViewsBobBadges.body.data.featuredBadge, null);

    // Stories feed excludes Alice from Bob
    const feedGroups = bobStoryFeed.body?.data?.feed || bobStoryFeed.body?.data || [];
    assert.equal(
      feedGroups.some((g) => String(g.user?._id || g.user?.id || "") === aliceId),
      false,
    );

    // E2EE public key & QR endpoint denied, QR resolve hides mutuals & private fields & blocks Add
    assert.equal(bobPublicKeyReq.status, 403);
    assert.equal(bobQRReq.status, 403);
    assert.equal(bobResolveQR.body.data.mutualCount, 0);
    assert.equal(bobResolveQR.body.data.canAddContact, false);
    assert.equal(bobResolveQR.body.data.user.bio, "");
    assert.equal(bobResolveQR.body.data.user.avatar, null);

    // Search excludes both directions + Mutual contacts empty + Starred messages blocked
    assert.equal(bobSearchAlice.body.data.users.some((u) => String(u._id || u.id) === aliceId), false);
    assert.equal(aliceSearchBob.body.data.users.some((u) => String(u._id || u.id) === bobId), false);
    assert.deepEqual(bobMutualWithAlice.body.data.mutualContacts, []);
    assert.equal(bobStarredAlice.status, 403);
  });

  await t.test("16-18. Existing Socket.IO connections enforce block immediately on typing, calls, and messaging", async () => {
    const noTyping = ensureNoSocketEvent(
      alice.socket,
      "typing",
      350,
      (p) => String(p?.from) === bobId,
    );
    bob.socket.emit("typing", { to: aliceId, isTyping: true });
    await noTyping;

    const callAck = await new Promise((resolve) => {
      bob.socket.emit("call:invite", { to: aliceId, type: "audio", callId: "blocked-call-1" }, resolve);
    });
    assert.equal(callAck.ok, false);
    assert.equal(callAck.reason, "not-allowed");

    const [msgBobToAlice, histBob] = await Promise.all([
      request(env.app).post(`/api/v1/messages/send/${aliceId}`).set("Authorization", `Bearer ${bobToken}`).send({ text: "Hi" }),
      request(env.app).get(`/api/v1/messages/${aliceId}`).set("Authorization", `Bearer ${bobToken}`),
    ]);
    assert.equal(msgBobToAlice.status, 403);
    assert.equal(histBob.status, 403);
  });

  await t.test("19-21. Unblock restores visibility per privacy settings WITHOUT recreating contacts/requests, and reverse block preserves full restrictions", async () => {
    // Unblock Bob by Alice
    const unblockRes = await request(env.app)
      .delete(`/api/v1/users/${bobId}/block`)
      .set("Authorization", `Bearer ${aliceToken}`);
    assert.equal(unblockRes.status, 200);
    assert.equal(await isBlocked(aliceId, bobId), false);

    // Contacts must NOT automatically restore
    const [aHasB, bHasA, allPending] = await Promise.all([
      Contact.exists({ ownerId: aliceId, contactId: bobId }),
      Contact.exists({ ownerId: bobId, contactId: aliceId }),
      ContactRequest.countDocuments({
        status: CONTACT_REQUEST_STATUS.PENDING,
        $or: [
          { senderId: aliceId, recipientId: bobId },
          { senderId: bobId, recipientId: aliceId },
        ],
      }),
    ]);
    assert.equal(Boolean(aHasB), false);
    assert.equal(Boolean(bHasA), false);
    assert.equal(allPending, 0);

    // Re-check after fresh login (persistence across logout/login)
    const relogin = await request(env.app)
      .post("/api/v1/auth/login")
      .send({ email: "alice@test.com", password: TEST_PASSWORD });
    assert.equal(relogin.status, 200);
    assert.equal(
      (relogin.body.data.blockedUsers || []).some((id) => String(id) === bobId),
      false,
    );

    // Now Bob blocks Alice (reverse block): ALL restrictions must remain active
    const reverseBlock = await request(env.app)
      .post(`/api/v1/users/${aliceId}/block`)
      .set("Authorization", `Bearer ${bobToken}`);
    assert.equal(reverseBlock.status, 200);
    assert.equal(await isBlocked(aliceId, bobId), true);

    const [aViewB, bViewA, reqAfterReverse] = await Promise.all([
      request(env.app).get(`/api/v1/users/${bobId}/profile`).set("Authorization", `Bearer ${aliceToken}`),
      request(env.app).get(`/api/v1/users/${aliceId}/profile`).set("Authorization", `Bearer ${bobToken}`),
      request(env.app).post(`/api/v1/contacts/requests/${bobId}`).set("Authorization", `Bearer ${aliceToken}`),
    ]);
    assert.equal(aViewB.body.data.user.bio, "");
    assert.equal(bViewA.body.data.user.bio, "");
    assert.equal(reqAfterReverse.status, 403);
  });
});
