import { test } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import speakeasy from "otplib";
import { io as ioClient } from "socket.io-client";
import { setupTestEnvironment, teardownTestEnvironment } from "./test-env.js";
import { createAndLoginUsers, TEST_PASSWORD } from "./auth-helper.js";
import { encryptSecret } from "../src/modules/auth/helpers/totp.js";
import User from "../src/modules/users/models/users.model.js";
import Group from "../src/modules/groups/models/group.model.js";
import Notification from "../src/modules/notifications/models/notification.model.js";
import { NotificationBroadcast } from "../src/modules/notifications/models/notification-broadcast.model.js";
import { NotificationDeliveryLog } from "../src/modules/notifications/models/notification-delivery-log.model.js";
import { reconcileDueBroadcasts } from "../src/modules/notifications/services/broadcast-scheduler.service.js";
import AdminAuditLog from "../src/modules/admin/audit/models/admin-audit-log.model.js";

test("Enterprise Super Admin Notification Control Center — Broadcasts, Audiences, Scheduling, Delivery Tracking, Retries & Real-Time", async (t) => {
  const env = await setupTestEnvironment();
  const { app, port } = env;
  const { alice, bob, charlie, david } = await createAndLoginUsers(app, port);

  const setupAdminAccount = async (userId, adminRoles) => {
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

  const superAdminToken = await setupAdminAccount(alice.user._id, ["super_admin"]);
  const supportAdminToken = await setupAdminAccount(bob.user._id, ["support_admin"]);

  const adminSocket = ioClient(`http://127.0.0.1:${port}/admin`, {
    transports: ["websocket"],
    auth: { token: superAdminToken },
    forceNew: true,
  });

  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Admin socket connect timeout")), 5000);
    adminSocket.on("connect", () => {
      clearTimeout(timer);
      resolve();
    });
    adminSocket.on("connect_error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });

  const waitEvent = (sock, evtName) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Timeout waiting for ${evtName}`)), 4000);
      sock.once(evtName, (payload) => {
        clearTimeout(timer);
        resolve(payload);
      });
    });

  await t.test("1. RBAC guards protect analytics, broadcasts, retry, and policy controls", async () => {
    await request(app)
      .get("/api/v1/admin/notifications")
      .set("Authorization", `Bearer ${charlie.accessToken}`)
      .expect(403);

    // support_admin lacks notifications.read -> 403
    await request(app)
      .get("/api/v1/admin/notifications")
      .set("Authorization", `Bearer ${supportAdminToken}`)
      .expect(403);

    const overviewRes = await request(app)
      .get("/api/v1/admin/notifications?range=7d")
      .set("Authorization", `Bearer ${superAdminToken}`)
      .expect(200);

    assert.equal(overviewRes.body.data.summary.pushDeliveryCount, null);
    assert.equal(overviewRes.body.data.summary.pushFailureCount, null);
    assert.equal(overviewRes.body.data.dataAvailability.webPushDeliveryTracked, false);
  });

  await t.test("2. Audience preview & group targeting resolve accurate counts", async () => {
    const grp = await Group.create({
      name: "Engineering Announcements",
      owner: alice.user._id,
      members: [
        { userId: alice.user._id, role: "admin" },
        { userId: david.user._id, role: "member" },
      ],
    });

    const previewAll = await request(app)
      .get("/api/v1/admin/notifications/audiences/preview?targetScope=all_active")
      .set("Authorization", `Bearer ${superAdminToken}`)
      .expect(200);
    assert.ok(previewAll.body.data.estimatedRecipients >= 4);

    const previewGroup = await request(app)
      .get(
        `/api/v1/admin/notifications/audiences/preview?targetScope=specific_groups&groupIds=${grp._id}`,
      )
      .set("Authorization", `Bearer ${superAdminToken}`)
      .expect(200);
    assert.equal(previewGroup.body.data.estimatedRecipients, 2);
  });

  await t.test("3. Broadcast dispatches accurately with DND suppression tracking, idempotency, real-time & read sync", async () => {
    // Set Charlie DND ON
    await User.findByIdAndUpdate(charlie.user._id, {
      $set: { "notificationPreferences.dndEnabled": true },
    });

    const userNotifPromise = waitEvent(david.socket, "notification:new");
    const adminBroadcastPromise = waitEvent(adminSocket, "admin:notification:broadcast");

    const idemKey = `test-idem-${Date.now()}`;
    const res1 = await request(app)
      .post("/api/v1/admin/notifications/broadcast")
      .set("Authorization", `Bearer ${superAdminToken}`)
      .send({
        title: "Platform Update v4.2",
        body: "New E2EE features are live now.",
        type: "feature_announcement",
        priority: "normal",
        targetScope: "specific_users",
        userIds: [String(charlie.user._id), String(david.user._id)],
        idempotencyKey: idemKey,
      })
      .expect(201);

    assert.equal(res1.body.data.recipientCount, 2);
    assert.equal(res1.body.data.dispatchedCount, 1); // David received, Charlie suppressed by DND
    assert.equal(res1.body.data.suppressedCount, 1);
    assert.equal(res1.body.data.socketDeliveredCount, 1);

    const userEvt = await userNotifPromise;
    assert.equal(userEvt.title, "Platform Update v4.2");

    const adminEvt = await adminBroadcastPromise;
    assert.equal(adminEvt.status, "completed");

    // Replay same idempotencyKey -> returns cached broadcast without duplicating notifications!
    const replayRes = await request(app)
      .post("/api/v1/admin/notifications/broadcast")
      .set("Authorization", `Bearer ${superAdminToken}`)
      .send({
        title: "Platform Update v4.2",
        body: "New E2EE features are live now.",
        type: "feature_announcement",
        priority: "normal",
        targetScope: "specific_users",
        userIds: [String(charlie.user._id), String(david.user._id)],
        idempotencyKey: idemKey,
      })
      .expect(200);
    assert.equal(replayRes.body.data.idempotentReplay, true);

    const davidNotifs = await Notification.find({
      recipientId: david.user._id,
      broadcastId: res1.body.data.broadcast.id,
    }).lean();
    assert.equal(davidNotifs.length, 1);

    // David marks notification as read -> read count & delivery log sync cleanly
    await request(app)
      .patch(`/api/v1/notifications/${davidNotifs[0]._id}/read`)
      .set("Authorization", `Bearer ${david.accessToken}`)
      .expect(200);

    const detailRes = await request(app)
      .get(`/api/v1/admin/notifications/broadcasts/${res1.body.data.broadcast.id}`)
      .set("Authorization", `Bearer ${superAdminToken}`)
      .expect(200);
    assert.equal(detailRes.body.data.broadcast.liveReadCount, 1);
    assert.equal(detailRes.body.data.deliveryBreakdown.read, 1);
    assert.equal(detailRes.body.data.deliveryBreakdown.suppressed, 1);

    // Reset Charlie DND
    await User.findByIdAndUpdate(charlie.user._id, {
      $set: { "notificationPreferences.dndEnabled": false },
    });
  });

  await t.test("4. Scheduled broadcasts can be edited, atomically executed once, and cancelled", async () => {
    const futureIso = new Date(Date.now() + 60 * 60 * 1000).toISOString();

    const schedRes = await request(app)
      .post("/api/v1/admin/notifications/broadcast")
      .set("Authorization", `Bearer ${superAdminToken}`)
      .send({
        title: "Scheduled Maintenance Window",
        body: "Brief restart scheduled.",
        type: "system_maintenance",
        priority: "high",
        targetScope: "specific_users",
        userIds: [String(charlie.user._id)],
        scheduledFor: futureIso,
        timezone: "Asia/Kolkata",
      })
      .expect(201);

    const scheduledId = schedRes.body.data.broadcast.id;
    assert.equal(schedRes.body.data.scheduled, true);

    // Edit scheduled broadcast
    const editRes = await request(app)
      .patch(`/api/v1/admin/notifications/broadcasts/${scheduledId}`)
      .set("Authorization", `Bearer ${superAdminToken}`)
      .send({ title: "Updated Maintenance Notice" })
      .expect(200);
    assert.equal(editRes.body.data.broadcast.title, "Updated Maintenance Notice");

    // Simulate due time passing & run atomic reconciler twice (second run must not duplicate!)
    await NotificationBroadcast.findByIdAndUpdate(scheduledId, {
      $set: { scheduledFor: new Date(Date.now() - 5000) },
    });
    const run1 = await reconcileDueBroadcasts({ now: new Date() });
    assert.equal(run1.processed, 1);
    const run2 = await reconcileDueBroadcasts({ now: new Date() });
    assert.equal(run2.processed, 0);

    const executed = await NotificationBroadcast.findById(scheduledId).lean();
    assert.equal(executed.status, "completed");
    assert.equal(executed.metrics.sentCount, 1);

    // Create another future scheduled broadcast and cancel it cleanly
    const cancelCreateRes = await request(app)
      .post("/api/v1/admin/notifications/broadcast")
      .set("Authorization", `Bearer ${superAdminToken}`)
      .send({
        title: "Cancelled Notice",
        body: "Should be cancelled before run.",
        type: "system_announcement",
        priority: "normal",
        targetScope: "admins_only",
        scheduledFor: new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString(),
      })
      .expect(201);

    const cancelRes = await request(app)
      .post(
        `/api/v1/admin/notifications/broadcasts/${cancelCreateRes.body.data.broadcast.id}/cancel`,
      )
      .set("Authorization", `Bearer ${superAdminToken}`)
      .send({ reason: "Maintenance postponed" })
      .expect(200);
    assert.equal(cancelRes.body.data.broadcast.status, "cancelled");
  });

  await t.test("5. Delivery failures support exponential-backoff retry & policy configuration is persisted and audited", async () => {
    const bcast = await NotificationBroadcast.create({
      title: "Retry Drill Announcement",
      body: "Testing failed delivery recovery.",
      type: "system_alert",
      priority: "critical",
      targetScope: "specific_users",
      targetUserIds: [charlie.user._id],
      status: "partial_failure",
      createdBy: alice.user._id,
      actorEmail: alice.user.email,
      metrics: { targetCount: 1, sentCount: 0, failedCount: 1 },
    });

    const failLog = await NotificationDeliveryLog.create({
      broadcastId: bcast._id,
      recipientId: charlie.user._id,
      type: "system_alert",
      priority: "critical",
      channel: "in_app_socket",
      status: "failed",
      attemptCount: 1,
      maxAttempts: 3,
      failureReason: "Transient database timeout",
      permanentFailure: false,
      retryHistory: [
        { attempt: 1, status: "failed", reason: "Transient database timeout" },
      ],
    });

    const delivList = await request(app)
      .get("/api/v1/admin/notifications/deliveries?status=failed")
      .set("Authorization", `Bearer ${superAdminToken}`)
      .expect(200);
    assert.ok(delivList.body.data.items.some((i) => i.id === String(failLog._id)));

    const retryRes = await request(app)
      .post(`/api/v1/admin/notifications/deliveries/${failLog._id}/retry`)
      .set("Authorization", `Bearer ${superAdminToken}`)
      .expect(200);
    assert.equal(retryRes.body.data.delivery.attemptCount, 2);
    assert.ok(["sent", "delivered"].includes(retryRes.body.data.delivery.status));

    // Update notification policy
    const polRes = await request(app)
      .patch("/api/v1/admin/notifications/policy")
      .set("Authorization", `Bearer ${superAdminToken}`)
      .send({
        maxBatchRecipients: 1500,
        maxRetryAttempts: 4,
        reason: "Adjusted batch ceiling for cluster capacity",
      })
      .expect(200);
    assert.equal(polRes.body.data.policy.maxBatchRecipients, 1500);
    assert.equal(polRes.body.data.policy.maxRetryAttempts, 4);

    // Audit trail captures all governance operations
    const auditRes = await request(app)
      .get("/api/v1/admin/notifications/audit-logs")
      .set("Authorization", `Bearer ${superAdminToken}`)
      .expect(200);
    assert.ok(auditRes.body.data.items.length >= 4);

    const dbAudits = await AdminAuditLog.countDocuments({
      action: { $regex: /^notification\./ },
    });
    assert.ok(dbAudits >= 4);
  });

  t.after(async () => {
    adminSocket.disconnect();
    await teardownTestEnvironment(env);
  });
});
