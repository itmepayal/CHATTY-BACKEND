import { test } from "node:test";
import assert from "node:assert/strict";
import { createECDH, randomBytes } from "node:crypto";
import request from "supertest";
import speakeasy from "otplib";
import { io as ioClient } from "socket.io-client";
import { setupTestEnvironment, teardownTestEnvironment } from "./test-env.js";
import { createAndLoginUsers, TEST_PASSWORD } from "./auth-helper.js";
import { encryptSecret } from "../src/modules/auth/helpers/totp.js";
import User from "../src/modules/users/models/users.model.js";
import Group from "../src/modules/groups/models/group.model.js";
import DeviceKey from "../src/modules/e2ee/models/device-key.model.js";
import Notification, { NOTIFICATION_TYPES } from "../src/modules/notifications/models/notification.model.js";
import { PushEndpoint } from "../src/modules/notifications/models/push-endpoint.model.js";
import { NotificationOutbox, OUTBOX_STATUSES } from "../src/modules/notifications/models/notification-outbox.model.js";
import { NotificationDeliveryLog } from "../src/modules/notifications/models/notification-delivery-log.model.js";
import { setFcmTransport } from "../src/modules/notifications/services/fcm.service.js";
import { setWebPushTransport } from "../src/modules/notifications/services/web-push.service.js";
import {
  enqueuePushForNotification,
  processPendingOutboxBatch,
  revokePushEndpointsByDevice,
} from "../src/modules/notifications/services/push-outbox.service.js";
import { dispatchNotificationWithOutcome } from "../src/modules/notifications/services/notification.service.js";
import { deliverMessage } from "../src/modules/messaging/services/delivery/message-delivery.service.js";
import { createStory } from "../src/modules/stories/services/story.service.js";
import { requestDeviceLink, revokeDevice } from "../src/modules/e2ee/services/e2ee.service.js";
import ScheduledMessage from "../src/modules/messaging/models/scheduled-message.model.js";
import { socketLimiter } from "../src/infrastructure/socket/socket-rate-limit.js";
import { isUserViewingChat } from "../src/infrastructure/socket/socket.js";

const makeWebPushSubscription = (suffix = "1") => {
  const client = createECDH("prime256v1");
  client.generateKeys();
  return {
    endpoint: `https://push.chatty.test/sub/${suffix}`,
    keys: {
      p256dh: client.getPublicKey().toString("base64url"),
      auth: randomBytes(16).toString("base64url"),
    },
  };
};

const waitTick = (ms = 80) => new Promise((r) => setTimeout(r, ms));

const waitFor = async (fn, timeoutMs = 4000, stepMs = 40) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await fn();
    if (val) return val;
    await waitTick(stepMs);
  }
  return await fn();
};

const emitWithAck = (socket, event, data, timeoutMs = 4000) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Ack timeout: ${event}`)), timeoutMs);
    socket.emit(event, data, (res) => {
      clearTimeout(timer);
      resolve(res);
    });
  });

const waitSocketEvent = (socket, event, timeoutMs = 4000) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Event timeout: ${event}`)), timeoutMs);
    socket.once(event, (payload) => {
      clearTimeout(timer);
      resolve(payload);
    });
  });

test("Notification Push Outbox Engine — Multi-Device FCM & Web Push, Active Suppression, E2EE Privacy, Calls, Retries, Cleanup & Telemetry", async () => {
  const prevDisableAuto = process.env.DISABLE_AUTO_OUTBOX_FLUSH;
  const prevVapidPub = process.env.VAPID_PUBLIC_KEY;
  const prevVapidPriv = process.env.VAPID_PRIVATE_KEY;

  const vapidEcdh = createECDH("prime256v1");
  vapidEcdh.generateKeys();
  process.env.VAPID_PUBLIC_KEY = vapidEcdh.getPublicKey().toString("base64url");
  process.env.VAPID_PRIVATE_KEY = vapidEcdh.getPrivateKey().toString("base64url");
  process.env.DISABLE_AUTO_OUTBOX_FLUSH = "true";

  let fcmCaptures = [];
  let webPushCaptures = [];
  let fcmMode = "ok"; // "ok" | "retry" | "unregistered"
  let webMode = "ok"; // "ok" | "retry" | "gone"

  setFcmTransport(async ({ token, payload }) => {
    fcmCaptures.push({ token, payload });
    if (fcmMode === "retry") {
      return { ok: false, statusCode: 503, permanentInvalid: false, error: "FCM upstream unavailable" };
    }
    if (fcmMode === "unregistered") {
      return { ok: false, statusCode: 404, permanentInvalid: true, error: "UNREGISTERED" };
    }
    return { ok: true, statusCode: 200, messageId: `projects/chatty/messages/m-${fcmCaptures.length}`, permanentInvalid: false };
  });

  setWebPushTransport(async ({ endpoint, headers, body, payload }) => {
    webPushCaptures.push({ endpoint, headers, bodyLength: body.length, payload });
    if (webMode === "retry") {
      return { ok: false, statusCode: 503, permanentInvalid: false, error: "HTTP 503" };
    }
    if (webMode === "gone") {
      return { ok: false, statusCode: 410, permanentInvalid: true, error: "Push subscription expired (410)" };
    }
    return { ok: true, statusCode: 201, messageId: `wp-${webPushCaptures.length}`, permanentInvalid: false };
  });

  const env = await setupTestEnvironment();
  const { app, port } = env;

  try {
    const { alice, bob, charlie } = await createAndLoginUsers(app, port);
    const aliceId = String(alice.user._id);
    const bobId = String(bob.user._id);
    const charlieId = String(charlie.user._id);

    // Ensure Alice & Bob are mutually connected contacts
    await User.updateOne({ _id: aliceId }, { $addToSet: { contacts: bobId } });
    await User.updateOne({ _id: bobId }, { $addToSet: { contacts: aliceId } });

    // ------------------------------------------------------------------
    // 1. Multi-device registration + token rotation + VAPID public key
    // ------------------------------------------------------------------
    const vapidRes = await request(app)
      .get("/api/v1/notifications/push/vapid-public-key")
      .set("Authorization", `Bearer ${bob.accessToken}`)
      .expect(200);
    assert.equal(vapidRes.body.data.vapidPublicKey, process.env.VAPID_PUBLIC_KEY);
    assert.equal(vapidRes.body.data.webPushSupported, true);

    const bobWebSubDesktop = makeWebPushSubscription("bob-desktop");
    const bobWebSubMobile = makeWebPushSubscription("bob-mob-browser");

    await request(app)
      .post("/api/v1/settings/notifications/push-endpoint")
      .set("Authorization", `Bearer ${bob.accessToken}`)
      .send({
        provider: "fcm",
        platform: "android",
        deviceId: "bob-pixel-8",
        deviceName: "Pixel 8",
        token: "fcm-token-bob-v1",
      })
      .expect(200);

    // Token rotation on same deviceId deactivates v1 cleanly
    await request(app)
      .post("/api/v1/settings/notifications/push-endpoint")
      .set("Authorization", `Bearer ${bob.accessToken}`)
      .send({
        provider: "fcm",
        platform: "android",
        deviceId: "bob-pixel-8",
        deviceName: "Pixel 8",
        token: "fcm-token-bob-v2",
      })
      .expect(200);

    await request(app)
      .post("/api/v1/settings/notifications/push-endpoint")
      .set("Authorization", `Bearer ${bob.accessToken}`)
      .send({
        provider: "web_push",
        platform: "web",
        deviceId: "bob-chrome-desktop",
        subscription: bobWebSubDesktop,
      })
      .expect(200);

    await request(app)
      .post("/api/v1/settings/notifications/push-endpoint")
      .set("Authorization", `Bearer ${bob.accessToken}`)
      .send({
        provider: "web_push",
        platform: "mobile_browser",
        deviceId: "bob-chrome-android",
        subscription: bobWebSubMobile,
      })
      .expect(200);

    const endpointsRes = await request(app)
      .get("/api/v1/settings/notifications/push-endpoints")
      .set("Authorization", `Bearer ${bob.accessToken}`)
      .expect(200);
    assert.equal(endpointsRes.body.data.endpoints.length, 3);
    const oldTokenDoc = await PushEndpoint.findOne({ token: "fcm-token-bob-v1" }).lean();
    assert.equal(oldTokenDoc.isActive, false);
    assert.equal(oldTokenDoc.isRevoked, true);

    // ------------------------------------------------------------------
    // 2. Offline / background DM push across 3 endpoints + E2EE privacy
    // ------------------------------------------------------------------
    await User.updateOne(
      { _id: bobId },
      { $set: { "notificationSettings.showPreview": true, "notificationSettings.previewPrivacy": "full" } },
    );

    const dmNotif = await deliverMessage({
      senderId: aliceId,
      receiverId: bobId,
      data: { text: "Hey Bob, lunch at 1pm?" },
    });
    assert.ok(dmNotif?.message?._id);

    const plainOutboxBefore = await waitFor(async () => {
      const rows = await NotificationOutbox.find({
        recipientId: bobId,
        type: "message_received",
      }).lean();
      return rows.length === 3 ? rows : null;
    });
    assert.equal(plainOutboxBefore?.length, 3);

    await processPendingOutboxBatch({ limit: 20 });
    assert.equal(fcmCaptures.length, 1);
    assert.equal(fcmCaptures[0].token, "fcm-token-bob-v2");
    assert.equal(fcmCaptures[0].payload.message.android.notification.channel_id, "chatty_messages_normal");
    assert.equal(webPushCaptures.length, 2);
    assert.match(webPushCaptures[0].headers.Authorization, /^vapid t=/);
    assert.equal(webPushCaptures[0].headers["Content-Encoding"], "aes128gcm");
    assert.ok(webPushCaptures[0].bodyLength > 80);

    // Strict E2EE privacy test: mark prior notification read first so 1st E2EE message
    // asserts "New message" / "You received a new encrypted message.", then 2nd tests grouping.
    await Notification.updateMany(
      { recipientId: bobId, isRead: false },
      { $set: { isRead: true } },
    );
    fcmCaptures = [];
    webPushCaptures = [];
    const secretPlaintext = "SUPER_SECRET_BANK_PIN_987654";
    await deliverMessage({
      senderId: aliceId,
      receiverId: bobId,
      data: {
        text: secretPlaintext,
        e2ee: true,
        encryptionVersion: 2,
        ciphertext: "base64ciphertext==",
      },
    });
    await waitFor(async () => {
      const rows = await NotificationOutbox.find({
        recipientId: bobId,
        status: OUTBOX_STATUSES.PENDING,
      }).lean();
      return rows.length >= 3 ? rows : null;
    });
    await processPendingOutboxBatch({ limit: 20 });

    const e2eeNotif = await Notification.findOne({
      recipientId: bobId,
      "data.isE2EE": true,
    })
      .sort({ createdAt: -1 })
      .lean();
    assert.equal(e2eeNotif.title, "New message");
    assert.equal(e2eeNotif.body, "You received a new encrypted message.");
    assert.equal(JSON.stringify(e2eeNotif).includes(secretPlaintext), false);
    assert.equal(JSON.stringify(fcmCaptures).includes(secretPlaintext), false);
    assert.equal(JSON.stringify(webPushCaptures).includes(secretPlaintext), false);
    assert.equal(fcmCaptures[0].payload.message.notification.title, "New message");
    assert.equal(fcmCaptures[0].payload.message.notification.body, "You received a new encrypted message.");

    // Second unread E2EE message triggers safe grouping ("Chatty" / "You have 2 new messages")
    fcmCaptures = [];
    webPushCaptures = [];
    await deliverMessage({
      senderId: aliceId,
      receiverId: bobId,
      data: { text: `${secretPlaintext}_2`, e2ee: true, encryptionVersion: 2 },
    });
    await waitFor(async () => {
      const rows = await NotificationOutbox.find({
        recipientId: bobId,
        status: OUTBOX_STATUSES.PENDING,
      }).lean();
      return rows.length >= 3 ? rows : null;
    });
    await processPendingOutboxBatch({ limit: 20 });
    assert.equal(fcmCaptures[0].payload.message.notification.title, "Chatty");
    assert.equal(fcmCaptures[0].payload.message.notification.body, "You have 2 new messages");

    // ------------------------------------------------------------------
    // 3. Active conversation suppression (`chat:open` -> suppressed; `chat:close` -> resumes)
    // ------------------------------------------------------------------
    fcmCaptures = [];
    webPushCaptures = [];
    bob.socket.emit("chat:open", aliceId);
    await waitFor(() => isUserViewingChat(bobId, aliceId));
    const activeMsg = await deliverMessage({
      senderId: aliceId,
      receiverId: bobId,
      data: { text: "Are you seeing this live?" },
    });
    assert.equal(activeMsg.message.status, "seen");
    await waitTick(120);
    await processPendingOutboxBatch({ limit: 20 });
    assert.equal(fcmCaptures.length, 0);
    assert.equal(webPushCaptures.length, 0);

    bob.socket.emit("chat:close");
    await waitTick(80);

    // ------------------------------------------------------------------
    // 4. Urgent Call Push + Silenced Privacy + Ephemeral Dismissal
    // ------------------------------------------------------------------
    socketLimiter.resetAll();
    const incomingPromise = waitSocketEvent(bob.socket, "call:incoming");
    const inviteAck = await emitWithAck(alice.socket, "call:invite", {
      to: bobId,
      type: "video",
    });
    assert.equal(inviteAck.ok, true);
    const incomingEvt = await incomingPromise;
    await waitFor(async () => {
      const rows = await NotificationOutbox.find({
        recipientId: bobId,
        type: "call_incoming_video",
        status: OUTBOX_STATUSES.PENDING,
      }).lean();
      return rows.length >= 3 ? rows : null;
    });

    await processPendingOutboxBatch({ limit: 20 });
    assert.equal(fcmCaptures.length, 1);
    assert.equal(fcmCaptures[0].payload.message.android.priority, "HIGH");
    assert.equal(fcmCaptures[0].payload.message.android.notification.channel_id, "chatty_calls_urgent_v2");
    assert.equal(webPushCaptures.length, 2);
    assert.equal(webPushCaptures[0].headers.Urgency, "high");

    // End/reject call -> collapse/dismissal silent push
    fcmCaptures = [];
    webPushCaptures = [];
    await emitWithAck(bob.socket, "call:reject", {
      callId: incomingEvt.callId,
      to: aliceId,
    });
    await waitFor(async () => {
      const rows = await NotificationOutbox.find({
        recipientId: bobId,
        type: "call_declined",
        status: OUTBOX_STATUSES.PENDING,
      }).lean();
      return rows.length >= 3 ? rows : null;
    });
    await processPendingOutboxBatch({ limit: 20 });
    assert.ok(fcmCaptures.length >= 1);
    assert.equal(fcmCaptures[0].payload.message.notification, undefined); // silentDataOnly!
    assert.equal(fcmCaptures[0].payload.message.data.type, "call_declined");
    assert.ok(webPushCaptures.length >= 2);
    assert.equal(webPushCaptures[0].payload.data.type, "call_declined");

    // ------------------------------------------------------------------
    // 5. Story @mention privacy enforcement (excluded contact must NOT get notified)
    // ------------------------------------------------------------------
    await User.updateOne({ _id: aliceId }, { $set: { username: "alice_test" } });
    await User.updateOne({ _id: charlieId }, { $set: { username: "charlie_test" } });
    await User.updateOne({ _id: bobId }, { $addToSet: { contacts: charlieId } });
    await User.updateOne({ _id: charlieId }, { $addToSet: { contacts: bobId } });

    await createStory({
      userId: bobId,
      mediaType: "text",
      textContent: "Shoutout @alice_test and @charlie_test!",
      privacy: "custom",
      allowedViewers: [aliceId], // Charlie intentionally NOT allowed
    });
    const aliceStoryMention = await waitFor(async () =>
      Notification.findOne({
        recipientId: aliceId,
        type: NOTIFICATION_TYPES.STORY_MENTION,
      }).lean(),
    );
    await waitTick(150);
    const charlieStoryMention = await Notification.findOne({
      recipientId: charlieId,
      type: NOTIFICATION_TYPES.STORY_MENTION,
    }).lean();
    assert.ok(aliceStoryMention);
    assert.equal(charlieStoryMention, null);

    // ------------------------------------------------------------------
    // 6. Group name & icon change notifications
    // ------------------------------------------------------------------
    const grpRes = await request(app)
      .post("/api/v1/groups")
      .set("Authorization", `Bearer ${alice.accessToken}`)
      .send({ name: "Launch Squad", memberIds: [bobId] })
      .expect(201);
    const groupId = String(
      grpRes.body.data?.group?._id ||
        grpRes.body.data?._id ||
        grpRes.body.data?.id ||
        grpRes.body.group?._id ||
        grpRes.body._id,
    );

    await request(app)
      .patch(`/api/v1/groups/${groupId}`)
      .set("Authorization", `Bearer ${alice.accessToken}`)
      .send({ name: "Launch Command" })
      .expect(200);
    const grpRenameNotif = await waitFor(async () =>
      Notification.findOne({
        recipientId: bobId,
        type: NOTIFICATION_TYPES.GROUP_INFO_UPDATED,
        "data.groupId": groupId,
      }).lean(),
    );
    assert.ok(grpRenameNotif);
    assert.match(grpRenameNotif.body, /changed the group name to/i);

    // ------------------------------------------------------------------
    // 7. Scheduled Message sent & failed notifications
    // ------------------------------------------------------------------
    const sentSched = await ScheduledMessage.create({
      senderId: aliceId,
      receiverId: bobId,
      text: "Happy birthday!",
      scheduledFor: new Date(Date.now() + 60_000),
      status: "pending",
    });
    await request(app)
      .post(`/api/v1/messages/scheduled/${sentSched._id}/send-now`)
      .set("Authorization", `Bearer ${alice.accessToken}`)
      .expect(200);
    const schedSentNotif = await waitFor(async () =>
      Notification.findOne({
        recipientId: aliceId,
        type: NOTIFICATION_TYPES.SCHEDULED_MESSAGE_SENT,
      }).lean(),
    );
    assert.ok(schedSentNotif);

    const failSched = await ScheduledMessage.create({
      senderId: charlieId,
      groupId: groupId, // Charlie is not a member of group -> fails send
      messageType: "group",
      text: "Should fail",
      scheduledFor: new Date(Date.now() + 60_000),
      status: "pending",
    });
    await request(app)
      .post(`/api/v1/messages/scheduled/${failSched._id}/send-now`)
      .set("Authorization", `Bearer ${charlie.accessToken}`);
    const schedFailNotif = await waitFor(async () =>
      Notification.findOne({
        recipientId: charlieId,
        type: NOTIFICATION_TYPES.SCHEDULED_MESSAGE_FAILED,
      }).lean(),
    );
    assert.ok(schedFailNotif);

    // ------------------------------------------------------------------
    // 8. Transient Retry (503) -> Exponential Backoff -> Recovery & Permanent Invalid (410 / UNREGISTERED) Cleanup
    // ------------------------------------------------------------------
    fcmCaptures = [];
    webPushCaptures = [];
    fcmMode = "retry";
    webMode = "ok";

    const retryNotif = await dispatchNotificationWithOutcome({
      recipientId: bobId,
      senderId: aliceId,
      type: NOTIFICATION_TYPES.CONTACT_REQUEST_ACCEPTED,
      title: "Contact Accepted",
      body: "Alice accepted your contact request.",
    });
    assert.ok(retryNotif.notificationId);
    const retryNotifDoc = await Notification.findById(retryNotif.notificationId).lean();
    assert.ok(retryNotifDoc);

    // Calling enqueue twice on same notification must be idempotent (zero duplicate jobs)
    await enqueuePushForNotification({
      recipientId: bobId,
      senderId: aliceId,
      notification: retryNotifDoc,
      payload: retryNotif.payload,
    });
    const retryJobsInitial = await NotificationOutbox.find({
      notificationId: retryNotif.notificationId,
    }).lean();
    assert.equal(retryJobsInitial.length, 3);

    await processPendingOutboxBatch({ limit: 20 });
    const fcmJobFailed = await NotificationOutbox.findOne({
      notificationId: retryNotif.notificationId,
      provider: "fcm",
    }).lean();
    assert.equal(fcmJobFailed.status, OUTBOX_STATUSES.FAILED);
    assert.equal(fcmJobFailed.attemptCount, 1);
    assert.ok(new Date(fcmJobFailed.nextAttemptAt).getTime() > Date.now() + 5000);

    // Force due & recover with fcmMode = "ok"
    await NotificationOutbox.updateOne(
      { _id: fcmJobFailed._id },
      { $set: { nextAttemptAt: new Date(Date.now() - 1000) } },
    );
    fcmMode = "ok";
    await processPendingOutboxBatch({ limit: 20 });
    const fcmJobRecovered = await NotificationOutbox.findById(fcmJobFailed._id).lean();
    assert.equal(fcmJobRecovered.status, OUTBOX_STATUSES.SENT);
    assert.equal(fcmJobRecovered.attemptCount, 2);

    // Permanent invalid 410 + UNREGISTERED auto-cleanup
    fcmMode = "unregistered";
    webMode = "gone";
    const cleanupOutcome = await dispatchNotificationWithOutcome({
      recipientId: bobId,
      senderId: aliceId,
      type: NOTIFICATION_TYPES.MESSAGE_RECEIVED,
      title: "Alice",
      body: "Trigger invalid cleanup",
      dedupKey: "invalid_cleanup_trigger_1",
    });
    assert.equal(cleanupOutcome.ok, true);
    assert.equal(cleanupOutcome.pushQueued, 3);
    await processPendingOutboxBatch({ limit: 20 });
    const remainingActiveEndpoints = await PushEndpoint.countDocuments({
      userId: bobId,
      isActive: true,
      isRevoked: false,
    });
    assert.equal(remainingActiveEndpoints, 0);

    // ------------------------------------------------------------------
    // 9. Security device link request (high priority) + Device revocation
    // ------------------------------------------------------------------
    await DeviceKey.create({
      userId: aliceId,
      deviceId: "alice-tablet-1",
      deviceName: "Galaxy Tab",
      platform: "android",
      publicKey: { kty: "EC", crv: "P-256", x: "a", y: "b" },
      fingerprint: "fp-alice-tab",
    });
    await request(app)
      .post("/api/v1/settings/notifications/push-endpoint")
      .set("Authorization", `Bearer ${alice.accessToken}`)
      .send({
        provider: "fcm",
        platform: "android",
        deviceId: "alice-tablet-1",
        token: "fcm-alice-tablet-1",
      })
      .expect(200);

    await requestDeviceLink(aliceId, {
      ephemeralPublicKey: { kty: "EC", crv: "P-256", x: "x", y: "y" },
      deviceId: "alice-laptop-new",
      deviceName: "MacBook Pro",
    });
    const devLinkNotif = await waitFor(async () =>
      Notification.findOne({
        recipientId: aliceId,
        type: NOTIFICATION_TYPES.SECURITY_DEVICE_LINK_REQUESTED,
      }).lean(),
    );
    assert.ok(devLinkNotif);
    assert.equal(devLinkNotif.priority, "high");

    // Revoking device revokes its PushEndpoint
    await revokeDevice(aliceId, "alice-tablet-1");
    const revokedTabletEp = await waitFor(async () => {
      const ep = await PushEndpoint.findOne({
        userId: aliceId,
        deviceId: "alice-tablet-1",
      }).lean();
      return ep && ep.isRevoked ? ep : null;
    });
    assert.equal(revokedTabletEp.isActive, false);
    assert.equal(revokedTabletEp.isRevoked, true);

    // Explicit helper check for device revocation
    await revokePushEndpointsByDevice(aliceId, "alice-tablet-1", "test");

    // ------------------------------------------------------------------
    // 10. Notification /opened + bulk mark-read + bulk delete + Admin Analytics
    // ------------------------------------------------------------------
    const listRes = await request(app)
      .get("/api/v1/notifications")
      .set("Authorization", `Bearer ${bob.accessToken}`)
      .expect(200);
    const firstId = listRes.body.data.items[0]?.id || listRes.body.data.items[0]?._id;
    const secondId = listRes.body.data.items[1]?.id || listRes.body.data.items[1]?._id;
    assert.ok(firstId && secondId);

    await request(app)
      .post(`/api/v1/notifications/${firstId}/opened`)
      .set("Authorization", `Bearer ${bob.accessToken}`)
      .expect(200);
    const openedNotif = await Notification.findById(firstId).lean();
    assert.ok(openedNotif.readAt);

    await request(app)
      .patch("/api/v1/notifications/mark-read-batch")
      .set("Authorization", `Bearer ${bob.accessToken}`)
      .send({ ids: [firstId, secondId] })
      .expect(200);

    await request(app)
      .delete("/api/v1/notifications/bulk-delete")
      .set("Authorization", `Bearer ${bob.accessToken}`)
      .send({ ids: [secondId] })
      .expect(200);
    const deletedDoc = await Notification.findById(secondId).lean();
    assert.equal(deletedDoc, null);

    // Elevate Charlie to super_admin for Admin Overview Telemetry check
    const rawSecret = speakeasy.authenticator.generateSecret();
    await User.findByIdAndUpdate(charlieId, {
      $set: {
        role: "admin",
        status: "active",
        adminRoles: ["super_admin"],
        adminRole: "super_admin",
        adminAuthorizationVersion: 1,
        twoFactorEnabled: true,
        twoFactorSecret: encryptSecret(rawSecret),
        twoFactorEnrolledAt: new Date(),
      },
    });
    const loginStep1 = await request(app)
      .post("/api/v1/admin/auth/login")
      .send({ email: charlie.user.email, password: TEST_PASSWORD })
      .expect(200);
    const totpCode = speakeasy.authenticator.generate(rawSecret);
    const loginStep2 = await request(app)
      .post("/api/v1/admin/auth/verify-2fa")
      .send({ challengeToken: loginStep1.body.data.challengeToken, code: totpCode })
      .expect(200);
    const superToken = loginStep2.body.data.token.accessToken;

    // Logout with deviceId revokes that device's active push endpoints automatically
    await request(app)
      .post("/api/v1/settings/notifications/push-endpoint")
      .set("Authorization", `Bearer ${alice.accessToken}`)
      .send({
        provider: "fcm",
        platform: "android",
        deviceId: "alice-logout-dev",
        token: "fcm-alice-logout-token",
      })
      .expect(200);
    await request(app)
      .post("/api/v1/auth/logout")
      .set("Authorization", `Bearer ${alice.accessToken}`)
      .send({ deviceId: "alice-logout-dev" })
      .expect(200);
    const aliceLogoutEp = await PushEndpoint.findOne({
      userId: aliceId,
      deviceId: "alice-logout-dev",
    }).lean();
    assert.equal(aliceLogoutEp.isActive, false);
    assert.equal(aliceLogoutEp.isRevoked, true);

    const overviewRes = await request(app)
      .get("/api/v1/admin/notifications")
      .set("Authorization", `Bearer ${superToken}`)
      .expect(200);
    const summary = overviewRes.body.data.summary;
    assert.equal(summary.webPushDeliveryTracked, true);
    assert.ok(summary.pushDeliveryCount >= 1);
    assert.ok(summary.pushFailureCount >= 1);
    assert.ok(summary.invalidTokenCount >= 1);
    assert.ok(summary.outbox);
    assert.ok(summary.endpointsByPlatform);
  } finally {
    setFcmTransport(null);
    setWebPushTransport(null);
    if (prevDisableAuto === undefined) delete process.env.DISABLE_AUTO_OUTBOX_FLUSH;
    else process.env.DISABLE_AUTO_OUTBOX_FLUSH = prevDisableAuto;
    if (prevVapidPub === undefined) delete process.env.VAPID_PUBLIC_KEY;
    else process.env.VAPID_PUBLIC_KEY = prevVapidPub;
    if (prevVapidPriv === undefined) delete process.env.VAPID_PRIVATE_KEY;
    else process.env.VAPID_PRIVATE_KEY = prevVapidPriv;
    await teardownTestEnvironment();
  }
});
