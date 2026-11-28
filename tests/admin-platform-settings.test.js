import { test } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import { io as ioClient } from "socket.io-client";
import speakeasy from "otplib";
import { setupTestEnvironment, teardownTestEnvironment } from "./test-env.js";
import { createAndLoginUsers, TEST_PASSWORD } from "./auth-helper.js";
import { encryptSecret } from "../src/modules/auth/helpers/totp.js";
import User from "../src/modules/users/models/users.model.js";
import Contact from "../src/modules/contacts/models/contact.model.js";
import Group from "../src/modules/groups/models/group.model.js";
import Story from "../src/modules/stories/models/story.model.js";
import AIUsage from "../src/modules/ai/models/ai-usage.model.js";
import AdminAuditLog from "../src/modules/admin/audit/models/admin-audit-log.model.js";
import SystemSetting from "../src/modules/admin/settings/system-setting.model.js";
import {
  getPlatformSettings,
  invalidateSettingsCache,
} from "../src/modules/admin/settings/settings.service.js";
import { CALL_SOCKET_EVENTS } from "../src/modules/calling/constants/call.constants.js";
import { resetTargetCooldowns } from "../src/modules/calling/signaling/callSignaling.js";

const TINY_PNG_BUFFER = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  "base64",
);

function emitAck(socket, event, payload, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`Timeout waiting for ack on ${event}`)),
      timeoutMs,
    );
    socket.emit(event, payload, (res) => {
      clearTimeout(timer);
      resolve(res);
    });
  });
}

function waitSocketEvent(socket, event, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`Timeout waiting for event ${event}`)),
      timeoutMs,
    );
    socket.once(event, (data) => {
      clearTimeout(timer);
      resolve(data);
    });
  });
}

test("Enterprise Platform Settings Full Stack Integration Suite", async (t) => {
  const env = await setupTestEnvironment();
  const { app, port } = env;

  const users = await createAndLoginUsers(app, port);
  const { alice, bob, charlie, david } = users;

  // Ensure mutual contact between Charlie and David for calling tests
  await Contact.create([
    { ownerId: charlie.user._id, contactId: david.user._id },
    { ownerId: david.user._id, contactId: charlie.user._id },
  ]);

  const aliceTotpRaw = speakeasy.authenticator.generateSecret();
  const bobTotpRaw = speakeasy.authenticator.generateSecret();

  await User.findByIdAndUpdate(alice.user._id, {
    $set: {
      role: "admin",
      adminRoles: ["super_admin"],
      adminRole: "super_admin",
      twoFactorEnabled: true,
      twoFactorSecret: encryptSecret(aliceTotpRaw),
      twoFactorEnrolledAt: new Date(),
      adminAuthorizationVersion: 1,
    },
  });

  await User.findByIdAndUpdate(bob.user._id, {
    $set: {
      role: "admin",
      adminRoles: ["moderator"],
      adminRole: "moderator",
      twoFactorEnabled: true,
      twoFactorSecret: encryptSecret(bobTotpRaw),
      twoFactorEnrolledAt: new Date(),
      adminAuthorizationVersion: 1,
    },
  });

  const loginAdmin = async (email, rawSecret) => {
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

  const superAdminToken = await loginAdmin("alice@test.com", aliceTotpRaw);
  const moderatorToken = await loginAdmin("bob@test.com", bobTotpRaw);

  await t.test(
    "1. Defaults, RBAC Guards, Strict Validation, Banner Sanitization, Public Filtering & Audit Log",
    async () => {
      // Unauthenticated cannot read/write /admin/settings
      await request(app).get("/api/v1/admin/settings").expect(401);
      await request(app)
        .patch("/api/v1/admin/settings")
        .send({ registrationEnabled: false })
        .expect(401);

      // Normal user cannot access /admin/settings
      await request(app)
        .get("/api/v1/admin/settings")
        .set("Authorization", `Bearer ${charlie.accessToken}`)
        .expect(403);

      // Moderator lacks settings.read / settings.update
      await request(app)
        .get("/api/v1/admin/settings")
        .set("Authorization", `Bearer ${moderatorToken}`)
        .expect(403);
      await request(app)
        .patch("/api/v1/admin/settings")
        .set("Authorization", `Bearer ${moderatorToken}`)
        .send({ maintenanceMode: true })
        .expect(403);

      // Super Admin reads defaults
      const initialRes = await request(app)
        .get("/api/v1/admin/settings")
        .set("Authorization", `Bearer ${superAdminToken}`)
        .expect(200);
      const initial = initialRes.body.data.settings;
      assert.equal(initial.maintenanceMode, false);
      assert.equal(initial.registrationEnabled, true);
      assert.equal(initial.aiAssistantEnabled, true);
      assert.equal(initial.storiesEnabled, true);
      assert.equal(initial.callsEnabled, true);
      assert.equal(initial.requireAdmin2FA, true);
      assert.equal(initial.maxGroupSize, 256);

      // Strict Zod validation rejections
      await request(app)
        .patch("/api/v1/admin/settings")
        .set("Authorization", `Bearer ${superAdminToken}`)
        .send({ unknownHackerKey: true })
        .expect(400);

      await request(app)
        .patch("/api/v1/admin/settings")
        .set("Authorization", `Bearer ${superAdminToken}`)
        .send({ maxGroupSize: 1 })
        .expect(400);

      await request(app)
        .patch("/api/v1/admin/settings")
        .set("Authorization", `Bearer ${superAdminToken}`)
        .send({ maxGroupSize: 1001 })
        .expect(400);

      await request(app)
        .patch("/api/v1/admin/settings")
        .set("Authorization", `Bearer ${superAdminToken}`)
        .send({ maxGroupSize: 12.5 })
        .expect(400);

      await request(app)
        .patch("/api/v1/admin/settings")
        .set("Authorization", `Bearer ${superAdminToken}`)
        .send({ maintenanceMessage: "x".repeat(301) })
        .expect(400);

      // Banner sanitization strips HTML brackets cleanly while preserving unicode + persists version bump + writes audit diff
      const updateRes = await request(app)
        .patch("/api/v1/admin/settings")
        .set("Authorization", `Bearer ${superAdminToken}`)
        .send({
          maintenanceMessage: "  <script>alert(1)</script>Planned upgrade tonight 🔧  ",
          maxGroupSize: 50,
          reason: "Integration test validation check",
        })
        .expect(200);

      assert.equal(
        updateRes.body.data.settings.maintenanceMessage,
        "scriptalert(1)/scriptPlanned upgrade tonight 🔧",
      );
      assert.equal(updateRes.body.data.settings.maxGroupSize, 50);
      assert.ok(updateRes.body.data.settings.configVersion >= 2);

      // Cache invalidation & DB persistence across explicit clear
      invalidateSettingsCache();
      const persisted = await getPlatformSettings({ fresh: true });
      assert.equal(persisted.maxGroupSize, 50);

      // Public settings endpoint exposes non-sensitive config and strips requireAdmin2FA/secrets
      const publicRes = await request(app).get("/api/v1/settings/public").expect(200);
      const pub = publicRes.body.data.settings;
      assert.equal(pub.maxGroupSize, 50);
      assert.equal(pub.maintenanceMode, false);
      assert.equal("requireAdmin2FA" in pub, false);
      assert.equal("defaultAiMonthlyQuota" in pub, false);

      const auditEntry = await AdminAuditLog.findOne({ action: "settings.update" })
        .sort({ createdAt: -1 })
        .lean();
      assert.ok(auditEntry);
      assert.equal(auditEntry.previousState.maxGroupSize, 256);
      assert.equal(auditEntry.newState.maxGroupSize, 50);
    },
  );

  await t.test(
    "2. Global Maintenance Mode Enforces 503 + Socket Rejection While Exempting Admin, Health & Public Config",
    async () => {
      await request(app)
        .patch("/api/v1/admin/settings")
        .set("Authorization", `Bearer ${superAdminToken}`)
        .send({
          maintenanceMode: true,
          maintenanceMessage: "Emergency database migration in progress.",
        })
        .expect(200);

      // Regular endpoints return 503 MAINTENANCE_MODE
      const userBlocked = await request(app)
        .get("/api/v1/stories/feed")
        .set("Authorization", `Bearer ${charlie.accessToken}`)
        .expect(503);
      assert.equal(userBlocked.body.code, "MAINTENANCE_MODE");
      assert.equal(userBlocked.body.maintenanceMode, true);
      assert.equal(
        userBlocked.body.message,
        "Emergency database migration in progress.",
      );

      await request(app)
        .get("/api/v1/groups")
        .set("Authorization", `Bearer ${charlie.accessToken}`)
        .expect(503);

      // New public registrations & normal logins are restricted during maintenance, while /auth/logout remains exempt
      await request(app)
        .post("/api/v1/auth/register")
        .send({ fullName: "Maint User", email: "maint-reg@test.com", password: TEST_PASSWORD })
        .expect(503);

      await request(app)
        .post("/api/v1/auth/logout")
        .send({})
        .expect(200);

      // Exempt routes continue working: /health, /settings/public, /admin/*
      await request(app).get("/api/v1/health").expect(200);
      const pubMaint = await request(app).get("/api/v1/settings/public").expect(200);
      assert.equal(pubMaint.body.data.settings.maintenanceMode, true);

      await request(app)
        .get("/api/v1/admin/dashboard")
        .set("Authorization", `Bearer ${superAdminToken}`)
        .expect(200);

      // New regular user socket connection is rejected during maintenance
      await assert.rejects(
        () =>
          new Promise((resolve, reject) => {
            const s = ioClient(`http://127.0.0.1:${port}`, {
              transports: ["websocket"],
              auth: { token: charlie.accessToken },
              reconnection: false,
            });
            s.on("connect", () => {
              s.close();
              resolve("CONNECTED");
            });
            s.on("connect_error", (err) => {
              s.close();
              reject(err);
            });
          }),
        /maintenance/i,
      );

      // Admin namespace still connects cleanly for recovery
      const adminSocketConnected = await new Promise((resolve, reject) => {
        const s = ioClient(`http://127.0.0.1:${port}/admin`, {
          transports: ["websocket"],
          auth: { token: superAdminToken },
          reconnection: false,
        });
        s.on("connect", () => {
          s.close();
          resolve(true);
        });
        s.on("connect_error", (err) => {
          s.close();
          reject(err);
        });
      });
      assert.equal(adminSocketConnected, true);

      // Turn off maintenance mode -> restores user endpoints immediately
      await request(app)
        .patch("/api/v1/admin/settings")
        .set("Authorization", `Bearer ${superAdminToken}`)
        .send({ maintenanceMode: false })
        .expect(200);

      await request(app)
        .get("/api/v1/stories/feed")
        .set("Authorization", `Bearer ${charlie.accessToken}`)
        .expect(200);
    },
  );

  await t.test(
    "3. Registration Control Blocks New Signups While Preserving Login & Blocking Role Elevation",
    async () => {
      await request(app)
        .patch("/api/v1/admin/settings")
        .set("Authorization", `Bearer ${superAdminToken}`)
        .send({ registrationEnabled: false })
        .expect(200);

      const closedReg = await request(app)
        .post("/api/v1/auth/register")
        .field("fullName", "New User Closed")
        .field("username", "newuserclosed")
        .field("email", "newuser-closed@test.com")
        .field("password", TEST_PASSWORD)
        .attach("avatar", TINY_PNG_BUFFER, "avatar.png")
        .expect(403);
      assert.equal(closedReg.body.code, "REGISTRATION_DISABLED");

      // Existing users still log in normally
      await request(app)
        .post("/api/v1/auth/login")
        .send({ email: "charlie@test.com", password: TEST_PASSWORD })
        .expect(200);

      // Re-enable registration -> signup works, but role elevation still forbidden
      await request(app)
        .patch("/api/v1/admin/settings")
        .set("Authorization", `Bearer ${superAdminToken}`)
        .send({ registrationEnabled: true })
        .expect(200);

      await request(app)
        .post("/api/v1/auth/register")
        .send({
          fullName: "Fake Admin",
          email: "fakeadmin@test.com",
          password: TEST_PASSWORD,
          role: "admin",
        })
        .expect(403);

      const allowedReg = await request(app)
        .post("/api/v1/auth/register")
        .field("fullName", "Valid Registrant")
        .field("username", "validregistrant")
        .field("email", "valid-reg@test.com")
        .field("password", TEST_PASSWORD)
        .attach("avatar", TINY_PNG_BUFFER, "avatar.png")
        .expect(201);
      assert.equal(allowedReg.body.data.role, "user");
      assert.equal(allowedReg.body.data.account.accountType, "user");
    },
  );

  await t.test(
    "4. AI Assistant Toggle Enforces HTTP & Socket Restrictions Without Clearing Quotas or Leaking Keys",
    async () => {
      process.env.GEMINI_API_KEY = "AIzaSy-DO-NOT-EVER-EXPOSE-THIS-KEY";
      const currentMonth = new Date().toISOString().slice(0, 7);
      await AIUsage.create({
        userId: charlie.user._id,
        month: currentMonth,
        textRequests: 7,
      });

      // Disable AI via admin settings
      await request(app)
        .patch("/api/v1/admin/settings")
        .set("Authorization", `Bearer ${superAdminToken}`)
        .send({ aiAssistantEnabled: false })
        .expect(200);

      const chatbotBlocked = await request(app)
        .post("/api/v1/ai/chatbot")
        .send({ messages: [{ role: "user", content: "Hello" }] })
        .expect(503);
      assert.equal(chatbotBlocked.body.code, "FEATURE_DISABLED");
      assert.equal(chatbotBlocked.body.feature, "aiAssistantEnabled");
      assert.equal(
        JSON.stringify(chatbotBlocked.body).includes("DO-NOT-EVER-EXPOSE"),
        false,
      );

      const correctBlocked = await request(app)
        .post("/api/v1/ai/correct")
        .set("Authorization", `Bearer ${charlie.accessToken}`)
        .send({ text: "teh quick fox" })
        .expect(503);
      assert.equal(correctBlocked.body.code, "FEATURE_DISABLED");

      const translateBlocked = await request(app)
        .post("/api/v1/calls/translate")
        .set("Authorization", `Bearer ${charlie.accessToken}`)
        .send({ text: "hello", sourceLang: "en", targetLang: "es" })
        .expect(503);
      assert.equal(translateBlocked.body.code, "FEATURE_DISABLED");
      assert.equal(translateBlocked.body.feature, "aiAssistantEnabled");

      // Usage & history endpoints remain accessible and quotas are preserved
      const usageRes = await request(app)
        .get("/api/v1/ai/usage")
        .set("Authorization", `Bearer ${charlie.accessToken}`)
        .expect(200);
      assert.equal(usageRes.body.data.textRequests, 7);

      // Socket AI caption blocked
      const aiErrPromise = waitSocketEvent(charlie.socket, "ai:error");
      charlie.socket.emit("ai:call:caption", { text: "hello", targetLanguage: "en" });
      const aiErr = await aiErrPromise;
      assert.equal(aiErr.code, "FEATURE_DISABLED");

      // Admin AI toggle endpoint stays synchronized with SystemSetting
      await request(app)
        .patch("/api/v1/admin/ai/feature-availability")
        .set("Authorization", `Bearer ${superAdminToken}`)
        .send({ aiAssistantEnabled: true, reason: "Re-enable via AI controller" })
        .expect(200);

      const reloaded = await getPlatformSettings({ fresh: true });
      assert.equal(reloaded.aiAssistantEnabled, true);
    },
  );

  await t.test(
    "5. Stories Toggle Blocks Access While Preserving Existing 24h Stories",
    async () => {
      const createdStory = await request(app)
        .post("/api/v1/stories")
        .set("Authorization", `Bearer ${charlie.accessToken}`)
        .send({
          mediaType: "text",
          textContent: "Preserved status message",
          privacy: "contacts",
        })
        .expect(201);
      const storyId = createdStory.body.data._id;

      await request(app)
        .patch("/api/v1/admin/settings")
        .set("Authorization", `Bearer ${superAdminToken}`)
        .send({ storiesEnabled: false })
        .expect(200);

      const createBlocked = await request(app)
        .post("/api/v1/stories")
        .set("Authorization", `Bearer ${charlie.accessToken}`)
        .send({
          mediaType: "text",
          textContent: "Should fail",
          privacy: "contacts",
        })
        .expect(503);
      assert.equal(createBlocked.body.code, "FEATURE_DISABLED");
      assert.equal(createBlocked.body.feature, "storiesEnabled");

      await request(app)
        .get("/api/v1/stories/feed")
        .set("Authorization", `Bearer ${charlie.accessToken}`)
        .expect(503);

      // Existing Story document remains intact in MongoDB
      const stillExists = await Story.findById(storyId).lean();
      assert.ok(stillExists);

      await request(app)
        .patch("/api/v1/admin/settings")
        .set("Authorization", `Bearer ${superAdminToken}`)
        .send({ storiesEnabled: true })
        .expect(200);

      await request(app)
        .get("/api/v1/stories/feed")
        .set("Authorization", `Bearer ${charlie.accessToken}`)
        .expect(200);
    },
  );

  await t.test(
    "6. Calling Toggle Blocks ICE & Socket Invites and Terminates Active Calls When Disabled",
    async () => {
      resetTargetCooldowns();
      await request(app)
        .get("/api/v1/calls/ice-servers")
        .set("Authorization", `Bearer ${charlie.accessToken}`)
        .expect(200);

      // Start an active 1:1 call between Charlie and David
      const incomingPromise = waitSocketEvent(
        david.socket,
        CALL_SOCKET_EVENTS.CALL_INCOMING,
      );
      const inviteAck = await emitAck(charlie.socket, CALL_SOCKET_EVENTS.CALL_INVITE, {
        to: String(david.user._id),
        type: "audio",
      });
      assert.equal(inviteAck.ok, true);
      const incoming = await incomingPromise;
      assert.equal(incoming.callId, inviteAck.callId);

      // Listen for forced termination when admin turns off callsEnabled
      const terminatedPromise = waitSocketEvent(
        charlie.socket,
        CALL_SOCKET_EVENTS.CALL_ENDED,
      );

      await request(app)
        .patch("/api/v1/admin/settings")
        .set("Authorization", `Bearer ${superAdminToken}`)
        .send({ callsEnabled: false, reason: "Disable calling test" })
        .expect(200);

      const terminatedEvent = await terminatedPromise;
      assert.equal(terminatedEvent.callId, inviteAck.callId);
      assert.equal(terminatedEvent.reason, "calls-disabled-by-admin");

      // Verify Call history record persisted cleanly without ObjectId cast corruption
      const { default: Call } = await import("../src/modules/calling/models/call.model.js");
      const persistedCall = await Call.findOne({ callId: inviteAck.callId }).lean();
      assert.ok(persistedCall);
      assert.equal(persistedCall.status, "cancelled");
      assert.ok(persistedCall.endedAt);

      // ICE servers blocked
      const iceBlocked = await request(app)
        .get("/api/v1/calls/ice-servers")
        .set("Authorization", `Bearer ${charlie.accessToken}`)
        .expect(503);
      assert.equal(iceBlocked.body.code, "FEATURE_DISABLED");
      assert.equal(iceBlocked.body.feature, "callsEnabled");

      // New 1:1 invite rejected
      const blockedInviteAck = await emitAck(
        charlie.socket,
        CALL_SOCKET_EVENTS.CALL_INVITE,
        {
          to: String(david.user._id),
          type: "audio",
        },
      );
      assert.equal(blockedInviteAck.ok, false);
      assert.equal(blockedInviteAck.reason, "calls-disabled");

      // New group call start rejected
      const groupRes = await request(app)
        .post("/api/v1/groups")
        .set("Authorization", `Bearer ${charlie.accessToken}`)
        .send({ name: "Call Disabled Group", members: [String(david.user._id)] })
        .expect(201);
      const blockedGcallAck = await emitAck(
        charlie.socket,
        CALL_SOCKET_EVENTS.GCALL_START,
        {
          groupId: groupRes.body.data.id || groupRes.body.data._id,
          type: "audio",
        },
      );
      assert.equal(blockedGcallAck.ok, false);
      assert.equal(blockedGcallAck.reason, "calls-disabled");

      // Re-enable calling -> ICE restores
      await request(app)
        .patch("/api/v1/admin/settings")
        .set("Authorization", `Bearer ${superAdminToken}`)
        .send({ callsEnabled: true })
        .expect(200);

      await request(app)
        .get("/api/v1/calls/ice-servers")
        .set("Authorization", `Bearer ${charlie.accessToken}`)
        .expect(200);
    },
  );

  await t.test(
    "7. Require Admin 2FA Live Enforcement on Logins, Existing Sessions & Fail-Closed DB Errors",
    async () => {
      // Promote David to analyst without 2FA
      await User.findByIdAndUpdate(david.user._id, {
        $set: {
          role: "admin",
          adminRoles: ["analytics_viewer"],
          adminRole: "analytics_viewer",
          twoFactorEnabled: false,
          twoFactorSecret: undefined,
          adminAuthorizationVersion: 1,
        },
      });

      // Temporarily allow requireAdmin2FA = false -> David logs in directly without 2FA
      await request(app)
        .patch("/api/v1/admin/settings")
        .set("Authorization", `Bearer ${superAdminToken}`)
        .send({ requireAdmin2FA: false })
        .expect(200);

      const davidNo2faLogin = await request(app)
        .post("/api/v1/admin/auth/login")
        .send({ email: "david@test.com", password: TEST_PASSWORD })
        .expect(200);
      assert.ok(davidNo2faLogin.body.data.token?.accessToken);
      const davidLegacyToken = davidNo2faLogin.body.data.token.accessToken;
      const davidLegacyRefresh = davidNo2faLogin.body.data.token.refreshToken;

      // David can access /admin/dashboard while requireAdmin2FA is false
      await request(app)
        .get("/api/v1/admin/dashboard")
        .set("Authorization", `Bearer ${davidLegacyToken}`)
        .expect(200);

      // Re-enable requireAdmin2FA -> blocks BOTH David's existing non-2FA session, refresh flow AND new non-2FA login
      await request(app)
        .patch("/api/v1/admin/settings")
        .set("Authorization", `Bearer ${superAdminToken}`)
        .send({ requireAdmin2FA: true })
        .expect(200);

      const existingSessionRejected = await request(app)
        .get("/api/v1/admin/dashboard")
        .set("Authorization", `Bearer ${davidLegacyToken}`)
        .expect(403);
      assert.equal(
        existingSessionRejected.body.code,
        "ADMIN_2FA_ENROLLMENT_REQUIRED",
      );

      // Refresh token flow also blocks non-2FA admin when requireAdmin2FA is turned back on
      const refreshBlocked = await request(app)
        .post("/api/v1/auth/refresh")
        .send({ refreshToken: davidLegacyRefresh })
        .expect(403);
      assert.equal(refreshBlocked.body.code, "ADMIN_2FA_ENROLLMENT_REQUIRED");

      const adminRefreshBlocked = await request(app)
        .post("/api/v1/admin/auth/refresh")
        .send({ refreshToken: davidLegacyRefresh })
        .expect(403);
      assert.equal(adminRefreshBlocked.body.code, "ADMIN_2FA_ENROLLMENT_REQUIRED");

      const newLoginRequiresEnroll = await request(app)
        .post("/api/v1/admin/auth/login")
        .send({ email: "david@test.com", password: TEST_PASSWORD })
        .expect(200);
      assert.equal(newLoginRequiresEnroll.body.data.mfaEnrollmentRequired, true);

      // Fail-closed security verification when SystemSetting read throws
      const origFind = SystemSetting.findOneAndUpdate;
      SystemSetting.findOneAndUpdate = () => {
        throw new Error("Simulated MongoDB outage");
      };
      try {
        await assert.rejects(
          () => getPlatformSettings({ fresh: true, failClosedSecurity: true }),
          /Security configuration store unavailable/,
        );
      } finally {
        SystemSetting.findOneAndUpdate = origFind;
      }

      // Restore David back to normal user
      await User.findByIdAndUpdate(david.user._id, {
        $set: {
          role: "user",
          adminRoles: [],
          adminRole: null,
        },
      });
    },
  );

  await t.test(
    "8. Dynamic Group Member Cap Enforces Creation, Concurrency-Safe Atomic Joins, Invites & Grandfathering",
    async () => {
      // Create extra normal users for concurrency cap test
      const extraUsers = await User.create([
        { fullName: "Cap User 1", email: "cap1@test.com", password: TEST_PASSWORD, status: "active" },
        { fullName: "Cap User 2", email: "cap2@test.com", password: TEST_PASSWORD, status: "active" },
        { fullName: "Cap User 3", email: "cap3@test.com", password: TEST_PASSWORD, status: "active" },
      ]);

      // Set maxGroupSize = 3
      await request(app)
        .patch("/api/v1/admin/settings")
        .set("Authorization", `Bearer ${superAdminToken}`)
        .send({ maxGroupSize: 3 })
        .expect(200);

      // Creating a 4-member group exceeds maxGroupSize = 3
      await request(app)
        .post("/api/v1/groups")
        .set("Authorization", `Bearer ${charlie.accessToken}`)
        .send({
          name: "Oversized Creation Attempt",
          members: [
            String(david.user._id),
            String(extraUsers[0]._id),
            String(extraUsers[1]._id),
          ],
        })
        .expect(400);

      // Create valid 1-member group (Charlie only) -> capacity left is 2
      const validGroup = await request(app)
        .post("/api/v1/groups")
        .set("Authorization", `Bearer ${charlie.accessToken}`)
        .send({ name: "Concurrency Cap Group", members: [] })
        .expect(201);
      const groupId = validGroup.body.data.id || validGroup.body.data._id;

      // Launch 3 parallel addMembers requests simultaneously against cap = 3
      const results = await Promise.all([
        request(app)
          .post(`/api/v1/groups/${groupId}/members`)
          .set("Authorization", `Bearer ${charlie.accessToken}`)
          .send({ memberIds: [String(extraUsers[0]._id)] }),
        request(app)
          .post(`/api/v1/groups/${groupId}/members`)
          .set("Authorization", `Bearer ${charlie.accessToken}`)
          .send({ memberIds: [String(extraUsers[1]._id)] }),
        request(app)
          .post(`/api/v1/groups/${groupId}/members`)
          .set("Authorization", `Bearer ${charlie.accessToken}`)
          .send({ memberIds: [String(extraUsers[2]._id)] }),
      ]);

      const succeeded = results.filter((r) => r.status === 200);
      const rejected = results.filter((r) => r.status === 400);
      assert.equal(
        succeeded.length,
        2,
        `Unexpected addMembers responses: ${JSON.stringify(
          results.map((r) => ({ status: r.status, body: r.body })),
        )}`,
      );
      assert.equal(rejected.length, 1);

      const finalGroup = await Group.findById(groupId).lean();
      assert.equal(finalGroup.members.length, 3);

      // Issue an invite while cap is temporarily 4, then reduce cap to 2 to test BOTH invite accept + grandfathering
      await request(app)
        .patch("/api/v1/admin/settings")
        .set("Authorization", `Bearer ${superAdminToken}`)
        .send({ maxGroupSize: 4 })
        .expect(200);

      const inviteCreate = await request(app)
        .post(`/api/v1/groups/${groupId}/invites`)
        .set("Authorization", `Bearer ${charlie.accessToken}`)
        .send({ invitedUserId: String(david.user._id) })
        .expect(201);

      // Lower maxGroupSize to 2 -> existing 3 members are preserved (grandfathered), new invite creation & accept blocked
      await request(app)
        .patch("/api/v1/admin/settings")
        .set("Authorization", `Bearer ${superAdminToken}`)
        .send({ maxGroupSize: 2 })
        .expect(200);

      const stillThree = await Group.findById(groupId).lean();
      assert.equal(stillThree.members.length, 3);

      await request(app)
        .post(`/api/v1/groups/${groupId}/invites`)
        .set("Authorization", `Bearer ${charlie.accessToken}`)
        .send({ invitedUserId: String(extraUsers[0]._id) })
        .expect(400);

      await request(app)
        .post(`/api/v1/groups/invites/${inviteCreate.body.data._id}/accept`)
        .set("Authorization", `Bearer ${david.accessToken}`)
        .expect(400);
    },
  );

  await teardownTestEnvironment(env);
});
