import { test } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import speakeasy from "otplib";
import { io as ioClient } from "socket.io-client";
import { setupTestEnvironment, teardownTestEnvironment } from "./test-env.js";
import { createAndLoginUsers, TEST_PASSWORD } from "./auth-helper.js";
import { encryptSecret } from "../src/modules/auth/helpers/totp.js";
import User from "../src/modules/users/models/users.model.js";
import Contact from "../src/modules/contacts/models/contact.model.js";
import Story from "../src/modules/stories/models/story.model.js";
import StoryMetricEvent from "../src/modules/stories/models/story-metric-event.model.js";
import AdminAuditLog from "../src/modules/admin/audit/models/admin-audit-log.model.js";

const waitEvent = (sock, evtName, timeoutMs = 4000) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`Timeout waiting for socket event: ${evtName}`)),
      timeoutMs,
    );
    sock.once(evtName, (payload) => {
      clearTimeout(timer);
      resolve(payload);
    });
  });

test("Enterprise Story Tracking, View Count Consistency, Privacy & Super Admin Governance", async (t) => {
  const env = await setupTestEnvironment();
  const { app, port } = env;
  const { alice, bob, charlie, david } = await createAndLoginUsers(app, port);

  const setupAdminSession = async (userId, adminRoles) => {
    const rawSecret = speakeasy.authenticator.generateSecret();
    await User.findByIdAndUpdate(userId, {
      $set: {
        role: "admin",
        status: "active",
        adminRoles,
        adminRole: adminRoles[0],
        adminAuthorizationVersion: 1,
        twoFactorEnabled: true,
        twoFactorSecret: encryptSecret(rawSecret),
        twoFactorEnrolledAt: new Date(),
      },
    });
    const email = (await User.findById(userId).lean()).email;
    const step1 = await request(app)
      .post("/api/v1/admin/auth/login")
      .send({ email, password: TEST_PASSWORD })
      .expect(200);
    const code = speakeasy.authenticator.generate(rawSecret);
    const step2 = await request(app)
      .post("/api/v1/admin/auth/verify-2fa")
      .send({ challengeToken: step1.body.data.challengeToken, code })
      .expect(200);
    return step2.body.data.token.accessToken;
  };

  let superAdminToken;
  let restrictedAdminToken;
  let aliceStoryId;
  let secondStoryId;
  let adminSocket;

  t.after(async () => {
    try {
      adminSocket?.disconnect();
    } catch {}
    await teardownTestEnvironment();
  });

  await t.test("1. Setup Super Admin and unauthorized support_admin sessions", async () => {
    superAdminToken = await setupAdminSession(alice.user._id, ["super_admin"]);
    restrictedAdminToken = await setupAdminSession(david.user._id, ["support_admin"]);
    assert.ok(superAdminToken);
    assert.ok(restrictedAdminToken);
  });

  await t.test("2. Alice creates two stories and Admin KPI reflects 0 views initially", async () => {
    const res1 = await request(app)
      .post("/api/v1/stories")
      .set("Authorization", `Bearer ${alice.accessToken}`)
      .send({
        mediaType: "text",
        textContent: "Enterprise Story One",
        caption: "Launch update",
        privacy: "contacts",
      })
      .expect(201);
    aliceStoryId = res1.body.data._id;

    const res2 = await request(app)
      .post("/api/v1/stories")
      .set("Authorization", `Bearer ${alice.accessToken}`)
      .send({
        mediaType: "text",
        textContent: "Enterprise Story Two",
        privacy: "everyone",
      })
      .expect(201);
    secondStoryId = res2.body.data._id;

    const adminRes = await request(app)
      .get("/api/v1/admin/stories")
      .set("Authorization", `Bearer ${superAdminToken}`)
      .expect(200);

    assert.equal(adminRes.body.data.summary.totalActive, 2);
    assert.equal(adminRes.body.data.summary.totalViews, 0);
  });

  await t.test("3. Connect real-time /admin socket and subscribe to admin:stories", async () => {
    adminSocket = ioClient(`http://localhost:${port}/admin`, {
      auth: { token: superAdminToken },
      transports: ["websocket"],
      forceNew: true,
    });
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Admin socket timeout")), 5000);
      adminSocket.on("connect", () => {
        clearTimeout(timer);
        resolve();
      });
      adminSocket.on("connect_error", (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });
    await new Promise((resolve) => {
      adminSocket.emit("admin:subscribe", "admin:stories", resolve);
    });
  });

  await t.test("4. Bob views Alice's story -> real-time events & exact count=1 across owner, viewers modal, admin & analytics", async () => {
    const ownerViewedPromise = waitEvent(alice.socket, "story:viewed");
    const adminViewedPromise = waitEvent(adminSocket, "admin:story:viewed");

    const viewRes = await request(app)
      .post(`/api/v1/stories/${aliceStoryId}/view`)
      .set("Authorization", `Bearer ${bob.accessToken}`)
      .expect(200);

    assert.equal(viewRes.body.data.alreadyViewed, false);
    assert.equal(viewRes.body.data.viewCount, 1);
    assert.equal(viewRes.body.data.uniqueViewers, 1);

    const [ownerEvt, adminEvt] = await Promise.all([ownerViewedPromise, adminViewedPromise]);
    assert.equal(ownerEvt.storyId, String(aliceStoryId));
    assert.equal(ownerEvt.viewCount, 1);
    assert.equal(String(ownerEvt.viewer._id), String(bob.user._id));

    // Admin socket event MUST NOT expose viewer identity
    assert.equal(adminEvt.storyId, String(aliceStoryId));
    assert.equal(adminEvt.viewCount, 1);
    assert.equal(adminEvt.viewer, undefined);
    assert.equal(adminEvt.viewerId, undefined);

    // Check owner's /stories/my, /stories/feed, and /stories/:id/viewers all report 1
    const [myRes, feedRes, viewersRes, adminRes, platformAnalyticsRes] = await Promise.all([
      request(app)
        .get("/api/v1/stories/my")
        .set("Authorization", `Bearer ${alice.accessToken}`)
        .expect(200),
      request(app)
        .get("/api/v1/stories/feed")
        .set("Authorization", `Bearer ${alice.accessToken}`)
        .expect(200),
      request(app)
        .get(`/api/v1/stories/${aliceStoryId}/viewers`)
        .set("Authorization", `Bearer ${alice.accessToken}`)
        .expect(200),
      request(app)
        .get("/api/v1/admin/stories")
        .set("Authorization", `Bearer ${superAdminToken}`)
        .expect(200),
      request(app)
        .get("/api/v1/admin/analytics")
        .set("Authorization", `Bearer ${superAdminToken}`)
        .expect(200),
    ]);

    const myStory1 = myRes.body.data.find((s) => String(s._id) === String(aliceStoryId));
    assert.equal(myStory1.viewCount, 1);
    assert.equal(myStory1.uniqueViewers, 1);

    const selfGroup = feedRes.body.data.find((g) => g.isSelf);
    const feedStory1 = selfGroup.stories.find((s) => String(s._id) === String(aliceStoryId));
    assert.equal(feedStory1.viewCount, 1);

    assert.equal(viewersRes.body.data.totalViews, 1);
    assert.equal(viewersRes.body.data.viewers.length, 1);
    assert.equal(String(viewersRes.body.data.viewers[0].user._id), String(bob.user._id));

    assert.equal(adminRes.body.data.summary.totalViews, 1);
    assert.equal(adminRes.body.data.summary.uniqueViewers, 1);
    const adminRow = adminRes.body.data.items.find((i) => i.id === String(aliceStoryId));
    assert.equal(adminRow.viewsCount, 1);

    // Regression check: platform analytics previously queried $viewers (returning 0)
    const textEng = platformAnalyticsRes.body.data.distributions.storyEngagement24h.find(
      (s) => s.mediaType === "text",
    );
    assert.equal(textEng.count, 2);
    assert.equal(textEng.totalViews, 1);
  });

  await t.test("5. Duplicate view & owner self-view never inflate view count", async () => {
    const dupRes = await request(app)
      .post(`/api/v1/stories/${aliceStoryId}/view`)
      .set("Authorization", `Bearer ${bob.accessToken}`)
      .expect(200);
    assert.equal(dupRes.body.data.alreadyViewed, true);
    assert.equal(dupRes.body.data.viewCount, 1);

    const selfViewRes = await request(app)
      .post(`/api/v1/stories/${aliceStoryId}/view`)
      .set("Authorization", `Bearer ${alice.accessToken}`)
      .expect(200);
    assert.equal(selfViewRes.body.data.alreadyViewed, true);
    assert.equal(selfViewRes.body.data.viewCount, 1);

    const stored = await Story.findById(aliceStoryId).lean();
    assert.equal(stored.views.length, 1);
    assert.equal(stored.viewCount, 1);
  });

  await t.test("6. Concurrent rapid requests from Charlie do not double-count (atomic race protection)", async () => {
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        request(app)
          .post(`/api/v1/stories/${aliceStoryId}/view`)
          .set("Authorization", `Bearer ${charlie.accessToken}`)
          .expect(200),
      ),
    );

    const newlyCounted = results.filter((r) => r.body.data.alreadyViewed === false);
    assert.equal(newlyCounted.length, 1, "Only one concurrent request may record the view");

    const stored = await Story.findById(aliceStoryId).lean();
    assert.equal(stored.views.length, 2);
    assert.equal(stored.viewCount, 2);
  });

  await t.test("7. Privacy enforcement: non-owners never see viewer lists or identities in feed, viewers endpoint, or admin APIs", async () => {
    const [bobFeed, bobUserStories, adminDetail] = await Promise.all([
      request(app)
        .get("/api/v1/stories/feed")
        .set("Authorization", `Bearer ${bob.accessToken}`)
        .expect(200),
      request(app)
        .get(`/api/v1/stories/user/${alice.user._id}`)
        .set("Authorization", `Bearer ${bob.accessToken}`)
        .expect(200),
      request(app)
        .get(`/api/v1/admin/stories/${aliceStoryId}`)
        .set("Authorization", `Bearer ${superAdminToken}`)
        .expect(200),
    ]);

    const aliceGroupInBobFeed = bobFeed.body.data.find(
      (g) => String(g.user._id) === String(alice.user._id),
    );
    const storyInBobFeed = aliceGroupInBobFeed.stories.find(
      (s) => String(s._id) === String(aliceStoryId),
    );
    assert.equal(storyInBobFeed.views, undefined, "Feed must strip views array");
    assert.equal(storyInBobFeed.hasViewed, true);

    const storyInUserList = bobUserStories.body.data.find(
      (s) => String(s._id) === String(aliceStoryId),
    );
    assert.equal(storyInUserList.views, undefined, "User stories must strip views array");

    // Non-owner viewers endpoint -> 403
    await request(app)
      .get(`/api/v1/stories/${aliceStoryId}/viewers`)
      .set("Authorization", `Bearer ${bob.accessToken}`)
      .expect(403);

    // Admin story detail MUST NOT leak viewers or viewer PII
    assert.equal(adminDetail.body.data.views, undefined);
    assert.equal(adminDetail.body.data.viewers, undefined);
    assert.equal(adminDetail.body.data.viewsCount, 2);
    assert.ok(adminDetail.body.data.privacyNotice);

    // Unauthorized support_admin -> 403
    await request(app)
      .get("/api/v1/admin/stories")
      .set("Authorization", `Bearer ${restrictedAdminToken}`)
      .expect(403);
  });

  await t.test("8. Performance highlights, sorting, search & trends in Admin Stories dashboard", async () => {
    // Charlie reacts to story 1 -> preserves unique count=2 and records 1 reaction; blocked David gets 403
    await request(app)
      .post(`/api/v1/stories/${aliceStoryId}/react`)
      .set("Authorization", `Bearer ${david.accessToken}`)
      .send({ emoji: "🔥" })
      .expect(403);

    await request(app)
      .post(`/api/v1/stories/${aliceStoryId}/react`)
      .set("Authorization", `Bearer ${charlie.accessToken}`)
      .send({ emoji: "🔥" })
      .expect(200);

    const adminRes = await request(app)
      .get("/api/v1/admin/stories?sortBy=views&sortOrder=desc&search=Launch")
      .set("Authorization", `Bearer ${superAdminToken}`)
      .expect(200);

    assert.equal(adminRes.body.data.items.length, 1);
    assert.equal(adminRes.body.data.items[0].id, String(aliceStoryId));
    assert.equal(adminRes.body.data.items[0].viewsCount, 2);
    assert.equal(adminRes.body.data.items[0].reactionsCount, 1);
    assert.equal(adminRes.body.data.summary.totalViews, 2);
    assert.equal(adminRes.body.data.summary.uniqueViewers, 2);
    assert.equal(adminRes.body.data.performance.topStories[0].id, String(aliceStoryId));
    assert.equal(
      adminRes.body.data.performance.leastViewedStories[0].id,
      String(secondStoryId),
    );
    assert.ok(Array.isArray(adminRes.body.data.trends) && adminRes.body.data.trends.length === 7);

    // Verify metric events store NO plain viewerId field
    const metrics = await StoryMetricEvent.find({ eventType: "story_view" }).lean();
    assert.equal(metrics.length, 2);
    for (const m of metrics) {
      assert.ok(m.viewerHash && m.viewerHash.length === 64);
      assert.equal(m.viewerId, undefined);
    }
  });

  await t.test("9. Super Admin audited story deletion updates real-time clients and records audit trail", async () => {
    const deletedEventPromise = waitEvent(alice.socket, "story:deleted");

    await request(app)
      .delete(`/api/v1/admin/stories/${aliceStoryId}`)
      .set("Authorization", `Bearer ${superAdminToken}`)
      .send({ reason: "Policy audit verification" })
      .expect(200);

    const deletedEvt = await deletedEventPromise;
    assert.equal(deletedEvt.storyId, String(aliceStoryId));
    assert.equal(deletedEvt.removedByAdmin, true);

    const auditRes = await request(app)
      .get("/api/v1/admin/stories/audit-logs")
      .set("Authorization", `Bearer ${superAdminToken}`)
      .expect(200);

    assert.equal(auditRes.body.data.items.length, 1);
    assert.equal(auditRes.body.data.items[0].action, "story.delete");
    assert.equal(auditRes.body.data.items[0].reason, "Policy audit verification");

    const auditInDb = await AdminAuditLog.findOne({ targetId: String(aliceStoryId) }).lean();
    assert.ok(auditInDb);
  });
});
