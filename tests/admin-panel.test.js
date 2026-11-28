import { test } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import { io as ioClient } from "socket.io-client";
import speakeasy from "otplib";
import { setupTestEnvironment, teardownTestEnvironment } from "./test-env.js";
import { createAndLoginUsers, TEST_PASSWORD } from "./auth-helper.js";
import { encryptSecret } from "../src/modules/auth/helpers/totp.js";
import User from "../src/modules/users/models/users.model.js";
import Message from "../src/modules/messaging/models/message.model.js";
import Group from "../src/modules/groups/models/group.model.js";
import Report from "../src/modules/messaging/models/report.model.js";
import BootstrapState from "../src/modules/admin/bootstrap/bootstrap-state.model.js";
import AdminInvitation from "../src/modules/admin/admins/admin-invitation.model.js";
import AdminAuditLog from "../src/modules/admin/audit/models/admin-audit-log.model.js";
import { createInvitation, hashInvitationToken } from "../src/modules/admin/admins/admin-governance.service.js";
import { resolveEffectivePermissions } from "../src/modules/admin/rbac/permission.service.js";
import { ADMIN_ROLES } from "../src/modules/admin/rbac/roles.registry.js";
import { runMigration, verifyMigration } from "../scripts/migrate-admin-rbac.js";

test("Enterprise Unified Auth, Zero-Trust RBAC, Bootstrap, Invitation & Admin Panel Suite", async (t) => {
  const env = await setupTestEnvironment();
  const { app, port } = env;

  const users = await createAndLoginUsers(app, port);
  const { alice, bob, charlie, david } = users;

  const aliceTotpRaw = speakeasy.authenticator.generateSecret();
  const bobTotpRaw = speakeasy.authenticator.generateSecret();
  const charlieTotpRaw = speakeasy.authenticator.generateSecret();

  // Promote Alice -> super_admin, Bob -> moderator (all admins use encrypted 2FA)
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

  let aliceToken = "";
  let aliceRefresh = "";
  let bobToken = "";

  const loginAdminVia2FA = async (email, rawSecret, unifiedEndpoint = false) => {
    const step1 = await request(app)
      .post(unifiedEndpoint ? "/api/v1/auth/login" : "/api/v1/admin/auth/login")
      .send({ email, password: TEST_PASSWORD })
      .expect(200);
    assert.equal(step1.body.data.twoFactorRequired, true);
    const code = speakeasy.authenticator.generate(rawSecret);
    const step2 = await request(app)
      .post(
        unifiedEndpoint
          ? "/api/v1/auth/2fa/verify-login"
          : "/api/v1/admin/auth/verify-2fa",
      )
      .send({ challengeToken: step1.body.data.challengeToken, code })
      .expect(200);
    return step2.body.data;
  };

  await t.test("1. Canonical Multi-Role Permission Engine & Schema Invariants", async () => {
    const saPerms = resolveEffectivePermissions({
      role: "admin",
      status: "active",
      adminRoles: ["super_admin"],
    });
    assert.ok(saPerms.includes("admins.roles.assign"));
    assert.ok(saPerms.includes("settings.update"));

    const baseAdminPerms = resolveEffectivePermissions({
      role: "admin",
      status: "active",
      adminRoles: ["admin"],
    });
    assert.deepEqual(baseAdminPerms, []);

    const multiPerms = resolveEffectivePermissions({
      role: "admin",
      status: "active",
      adminRoles: ["user_admin", "analytics_viewer"],
      adminPermissions: ["audit.read"],
      adminPermissionDenials: ["users.ban", "analytics.read"],
    });
    assert.ok(multiPerms.includes("users.read"));
    assert.ok(multiPerms.includes("sessions.revoke"));
    assert.ok(multiPerms.includes("calls.read"));
    assert.ok(multiPerms.includes("audit.read"));
    assert.equal(multiPerms.includes("users.ban"), false);
    assert.equal(multiPerms.includes("analytics.read"), false);

    await assert.rejects(
      () =>
        User.create({
          fullName: "Invalid User",
          email: "invalid-role@test.com",
          password: TEST_PASSWORD,
          role: "user",
          adminRoles: ["moderator"],
        }),
      /Normal users cannot hold adminRoles/,
    );

    await assert.rejects(
      () =>
        User.create({
          fullName: "Mixed SA",
          email: "mixed-sa@test.com",
          password: TEST_PASSWORD,
          role: "admin",
          adminRoles: ["super_admin", "moderator"],
        }),
      /exclusive/,
    );
  });

  await t.test("2. One-Time Secure Super Admin Bootstrap & Re-Bootstrap Lock", async () => {
    process.env.ADMIN_BOOTSTRAP_SECRET = "super-secret-bootstrap-key-123456";
    await User.findByIdAndUpdate(alice.user._id, {
      $set: { role: "user", adminRoles: [], adminRole: null },
    });

    await request(app)
      .post("/api/v1/admin/bootstrap")
      .send({
        bootstrapSecret: "wrong-secret-000000000000",
        email: "david@test.com",
        password: TEST_PASSWORD,
      })
      .expect(403);

    const step1 = await request(app)
      .post("/api/v1/admin/bootstrap")
      .send({
        bootstrapSecret: process.env.ADMIN_BOOTSTRAP_SECRET,
        email: "david@test.com",
        password: TEST_PASSWORD,
      })
      .expect(202);
    assert.equal(step1.body.data.twoFactorEnrollmentRequired, true);

    const code = speakeasy.authenticator.generate(step1.body.data.secret);
    const step2 = await request(app)
      .post("/api/v1/admin/bootstrap")
      .send({
        bootstrapSecret: process.env.ADMIN_BOOTSTRAP_SECRET,
        email: "david@test.com",
        password: TEST_PASSWORD,
        totpCode: code,
      })
      .expect(201);
    assert.equal(step2.body.data.bootstrapped, true);

    await request(app)
      .post("/api/v1/admin/bootstrap")
      .send({
        bootstrapSecret: process.env.ADMIN_BOOTSTRAP_SECRET,
        email: "david@test.com",
        password: TEST_PASSWORD,
        totpCode: code,
      })
      .expect(409);

    await BootstrapState.deleteMany({});
    await User.findByIdAndUpdate(alice.user._id, {
      $set: { role: "admin", adminRoles: ["super_admin"], adminRole: "super_admin" },
    });
    await User.findByIdAndUpdate(david.user._id, {
      $set: {
        role: "user",
        adminRoles: [],
        adminRole: null,
        twoFactorEnabled: false,
        twoFactorSecret: undefined,
      },
    });
  });

  await t.test("3. Public Registration Guard, Unified Login & Mandatory Admin MFA Enrollment", async () => {
    // Public registration rejects privileged fields
    for (const payload of [
      { role: "admin" },
      { adminRoles: ["super_admin"] },
      { adminRole: "moderator" },
      { adminPermissions: ["users.ban"] },
      { adminPermissionDenials: ["users.read"] },
    ]) {
      await request(app)
        .post("/api/v1/auth/register")
        .send({
          fullName: "Attacker",
          email: `atk-${Date.now()}@test.com`,
          password: TEST_PASSWORD,
          ...payload,
        })
        .expect(403);
    }

    // Normal user login via unified /auth/login returns role-aware payload
    const normalLogin = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: "charlie@test.com", password: TEST_PASSWORD })
      .expect(200);
    assert.equal(normalLogin.body.data.account.accountType, "user");
    assert.deepEqual(normalLogin.body.data.account.adminRoles, []);
    assert.deepEqual(normalLogin.body.data.account.permissions, []);
    assert.equal(normalLogin.body.data.nextStep, "USER_DASHBOARD");

    // Non-admin blocked from /admin/auth/login
    await request(app)
      .post("/api/v1/admin/auth/login")
      .send({ email: "charlie@test.com", password: TEST_PASSWORD })
      .expect(403);

    // Unified /auth/login with ALL 8 admin roles verified & dynamic permission resolution
    const roleCheckEmail = david.user.email;
    const dTotp = speakeasy.authenticator.generateSecret();
    // Temporarily test login without 2FA -> MUST trigger mfaEnrollmentRequired & block enrollmentToken from API use!
    await User.findByIdAndUpdate(david.user._id, {
      $set: { role: "admin", adminRoles: ["ai_ops_admin"], adminRole: "ai_ops_admin", twoFactorEnabled: false },
    });
    const enrollStep1 = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: roleCheckEmail, password: TEST_PASSWORD })
      .expect(200);
    assert.equal(enrollStep1.body.data.mfaEnrollmentRequired, true);
    assert.ok(enrollStep1.body.data.enrollmentToken);
    assert.ok(enrollStep1.body.data.secret);

    // Enrollment token cannot access protected user or admin endpoints
    await request(app)
      .get("/api/v1/admin/dashboard")
      .set("Authorization", `Bearer ${enrollStep1.body.data.enrollmentToken}`)
      .expect(401);

    // Complete MFA enrollment cleanly
    const enrollCode = speakeasy.authenticator.generate(enrollStep1.body.data.secret);
    const enrollStep2 = await request(app)
      .post("/api/v1/auth/2fa/enroll-admin-mfa")
      .send({ enrollmentToken: enrollStep1.body.data.enrollmentToken, code: enrollCode })
      .expect(200);
    assert.equal(enrollStep2.body.data.account.accountType, "admin");
    assert.equal(enrollStep2.body.data.nextStep, "ADMIN_DASHBOARD");
    assert.ok(enrollStep2.body.data.token.accessToken);
    assert.ok(Array.isArray(enrollStep2.body.data.recoveryCodes));

    // Admin cannot disable mandatory 2FA
    await request(app)
      .post("/api/v1/auth/2fa/disable")
      .set("Authorization", `Bearer ${enrollStep2.body.data.token.accessToken}`)
      .send({ code: enrollCode })
      .expect(403);

    // Test unified login across every remaining role mapping dynamically
    await User.findByIdAndUpdate(david.user._id, {
      $set: { twoFactorEnabled: true, twoFactorSecret: encryptSecret(dTotp) },
    });
    for (const r of ADMIN_ROLES) {
      await User.findByIdAndUpdate(david.user._id, {
        $set: { role: "admin", adminRoles: [r], adminRole: r },
      });
      const logged = await loginAdminVia2FA(roleCheckEmail, dTotp, true);
      assert.deepEqual(logged.account.adminRoles, [r]);
      assert.equal(logged.account.accountType, "admin");
    }

    // Reset David back to normal user
    await User.findByIdAndUpdate(david.user._id, {
      $set: {
        role: "user",
        adminRoles: [],
        adminRole: null,
        twoFactorEnabled: false,
        twoFactorSecret: undefined,
      },
    });

    // Alice & Bob sign in for rest of suite
    const aliceData = await loginAdminVia2FA("alice@test.com", aliceTotpRaw, false);
    aliceToken = aliceData.token.accessToken;
    aliceRefresh = aliceData.token.refreshToken;
    const bobData = await loginAdminVia2FA("bob@test.com", bobTotpRaw, true);
    bobToken = bobData.token.accessToken;

    // Refresh token rotation
    const refreshRes = await request(app)
      .post("/api/v1/admin/auth/refresh")
      .send({ refreshToken: aliceRefresh })
      .expect(200);
    aliceToken = refreshRes.body.data.token.accessToken;
    aliceRefresh = refreshRes.body.data.token.refreshToken;
  });

  await t.test("4. Privilege Escalation Defense, Authorization Freshness & Atomic Last Super Admin Guard", async () => {
    await request(app)
      .patch(`/api/v1/admin/admins/${charlie.user._id}/roles`)
      .set("Authorization", `Bearer ${bobToken}`)
      .send({ adminRoles: ["super_admin"] })
      .expect(403);

    await request(app)
      .patch(`/api/v1/admin/admins/${alice.user._id}/roles`)
      .set("Authorization", `Bearer ${aliceToken}`)
      .send({ adminRoles: ["moderator"] })
      .expect(403);

    await request(app)
      .patch(`/api/v1/admin/admins/${bob.user._id}/roles`)
      .set("Authorization", `Bearer ${aliceToken}`)
      .send({ adminRoles: ["shadow_god_admin"] })
      .expect(400);

    // Promote Charlie (enable 2FA) -> multi-role [user_admin, analytics_viewer]
    await User.findByIdAndUpdate(charlie.user._id, {
      $set: {
        twoFactorEnabled: true,
        twoFactorSecret: encryptSecret(charlieTotpRaw),
        twoFactorEnrolledAt: new Date(),
      },
    });
    const promo = await request(app)
      .patch(`/api/v1/admin/admins/${charlie.user._id}/roles`)
      .set("Authorization", `Bearer ${aliceToken}`)
      .send({ adminRoles: ["user_admin", "analytics_viewer"], reason: "Multi-role test" })
      .expect(200);
    assert.deepEqual(promo.body.data.admin.adminRoles, ["user_admin", "analytics_viewer"]);

    const charlieData = await loginAdminVia2FA("charlie@test.com", charlieTotpRaw, true);
    const charlieToken = charlieData.token.accessToken;
    const charlieRefresh = charlieData.token.refreshToken;

    await request(app)
      .get("/api/v1/admin/analytics?days=7")
      .set("Authorization", `Bearer ${charlieToken}`)
      .expect(200);

    // Revoke Charlie -> existing access & refresh tokens immediately rejected (401)
    await request(app)
      .patch(`/api/v1/admin/admins/${charlie.user._id}/roles`)
      .set("Authorization", `Bearer ${aliceToken}`)
      .send({ adminRoles: [], reason: "Immediate revocation test" })
      .expect(200);

    await request(app)
      .get("/api/v1/admin/analytics?days=7")
      .set("Authorization", `Bearer ${charlieToken}`)
      .expect(401);
    await request(app)
      .post("/api/v1/admin/auth/refresh")
      .send({ refreshToken: charlieRefresh })
      .expect(401);

    // Atomic Concurrent Last Active Super Admin guard
    await request(app)
      .patch(`/api/v1/admin/admins/${bob.user._id}/roles`)
      .set("Authorization", `Bearer ${aliceToken}`)
      .send({ adminRoles: ["super_admin"], reason: "Test last-SA concurrency" })
      .expect(200);

    const bobSaData = await loginAdminVia2FA("bob@test.com", bobTotpRaw, false);
    const bobSaToken = bobSaData.token.accessToken;

    const [r1, r2] = await Promise.all([
      request(app)
        .patch(`/api/v1/admin/admins/${bob.user._id}/status`)
        .set("Authorization", `Bearer ${aliceToken}`)
        .send({ status: "deactivated", reason: "Concurrent deactivation 1" }),
      request(app)
        .patch(`/api/v1/admin/admins/${alice.user._id}/status`)
        .set("Authorization", `Bearer ${bobSaToken}`)
        .send({ status: "deactivated", reason: "Concurrent deactivation 2" }),
    ]);
    const codes = [r1.status, r2.status].sort();
    assert.equal(codes[0], 200);
    assert.ok(codes[1] >= 400);

    const activeSuperAdmins = await User.countDocuments({
      role: "admin",
      status: "active",
      adminRoles: "super_admin",
    });
    assert.equal(activeSuperAdmins, 1);

    // Restore Alice super_admin + Bob moderator
    await User.findByIdAndUpdate(alice.user._id, {
      $set: { role: "admin", status: "active", adminRoles: ["super_admin"], adminRole: "super_admin" },
    });
    await User.findByIdAndUpdate(bob.user._id, {
      $set: { role: "admin", status: "active", adminRoles: ["moderator"], adminRole: "moderator" },
    });
    await User.findByIdAndUpdate(charlie.user._id, {
      $set: { twoFactorEnabled: false, twoFactorSecret: undefined },
    });

    aliceToken = (await loginAdminVia2FA("alice@test.com", aliceTotpRaw, false)).token.accessToken;
    bobToken = (await loginAdminVia2FA("bob@test.com", bobTotpRaw, false)).token.accessToken;
  });

  await t.test("5. Enterprise Admin Invitation Lifecycle & Concurrent Acceptance", async () => {
    const noEmailRes = await request(app)
      .post("/api/v1/admin/admins/invitations")
      .set("Authorization", `Bearer ${aliceToken}`)
      .send({ email: "newadmin@test.com", roles: ["ai_ops_admin"] })
      .expect(201);
    assert.equal(noEmailRes.body.data.emailSent, false);
    assert.ok(noEmailRes.body.data.operationalBlocker);

    await request(app)
      .delete(`/api/v1/admin/admin-invitations/${noEmailRes.body.data.invitation.id}`)
      .set("Authorization", `Bearer ${aliceToken}`)
      .expect(200);

    let capturedUrl = "";
    const aliceDoc = await User.findById(alice.user._id).lean();
    await createInvitation({
      actor: aliceDoc,
      email: "david@test.com",
      roles: ["support_admin"],
      sendEmailFn: async (_to, { inviteUrl }) => {
        capturedUrl = inviteUrl;
      },
    });
    const rawInviteToken = new URL(capturedUrl).searchParams.get("token");
    const invDoc = await AdminInvitation.findOne({ email: "david@test.com", status: "pending" }).lean();
    assert.equal(invDoc.tokenHash, hashInvitationToken(rawInviteToken));

    // Re-login David cleanly
    const dLogin = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: "david@test.com", password: TEST_PASSWORD })
      .expect(200);
    const davidFreshToken = dLogin.body.data.token.accessToken;

    // 2FA required before accepting
    await request(app)
      .post("/api/v1/admin/admin-invitations/accept")
      .set("Authorization", `Bearer ${davidFreshToken}`)
      .send({ token: rawInviteToken })
      .expect(403);

    const dSecret = speakeasy.authenticator.generateSecret();
    await User.findByIdAndUpdate(david.user._id, {
      $set: { twoFactorEnabled: true, twoFactorSecret: encryptSecret(dSecret), twoFactorEnrolledAt: new Date() },
    });

    // Wrong email user cannot accept
    const cLogin = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: "charlie@test.com", password: TEST_PASSWORD })
      .expect(200);
    await request(app)
      .post("/api/v1/admin/admin-invitations/accept")
      .set("Authorization", `Bearer ${cLogin.body.data.token.accessToken}`)
      .send({ token: rawInviteToken })
      .expect(403);

    // Concurrent single-use acceptance
    const [a1, a2] = await Promise.all([
      request(app)
        .post("/api/v1/admin/admin-invitations/accept")
        .set("Authorization", `Bearer ${davidFreshToken}`)
        .send({ token: rawInviteToken }),
      request(app)
        .post("/api/v1/admin/admin-invitations/accept")
        .set("Authorization", `Bearer ${davidFreshToken}`)
        .send({ token: rawInviteToken }),
    ]);
    assert.deepEqual([a1.status, a2.status].sort(), [200, 409]);

    const promotedDavid = await User.findById(david.user._id).lean();
    assert.equal(promotedDavid.role, "admin");
    assert.deepEqual(promotedDavid.adminRoles, ["support_admin"]);
  });

  await t.test("6. Dashboard Accuracy, E2EE Zero-Knowledge & Moderation Lifecycle", async () => {
    await Message.create({
      senderId: alice.user._id,
      receiverId: charlie.user._id,
      text: "TOP_SECRET_E2EE_CIPHERTEXT",
      isEncrypted: true,
    });
    await User.findByIdAndUpdate(charlie.user._id, {
      $set: { encryptedPrivateKey: "SECRET_PRIVATE_KEY_BLOB" },
    });

    const t0 = performance.now();
    const dash = await request(app)
      .get("/api/v1/admin/dashboard")
      .set("Authorization", `Bearer ${aliceToken}`)
      .expect(200);
    const dashMs = performance.now() - t0;

    assert.ok(dash.body.data.kpis.totalUsers >= 5);
    assert.equal(dash.body.data.kpis.communitiesCount, null);
    assert.equal(dash.body.data.kpis.aiEstimatedCostUsd, null);
    console.log(`[PERF] GET /admin/dashboard measured latency: ${dashMs.toFixed(1)} ms`);

    const userRes = await request(app)
      .get(`/api/v1/admin/users/${charlie.user._id}`)
      .set("Authorization", `Bearer ${aliceToken}`)
      .expect(200);
    const payloadStr = JSON.stringify(userRes.body);
    assert.equal(payloadStr.includes("SECRET_PRIVATE_KEY_BLOB"), false);
    assert.equal(payloadStr.includes("TOP_SECRET_E2EE_CIPHERTEXT"), false);

    const report = await Report.create({
      reporterId: alice.user._id,
      reportedUserId: charlie.user._id,
      reason: "spam",
      details: "Test report",
    });
    await request(app)
      .post(`/api/v1/admin/moderation/reports/${report._id}/assign`)
      .set("Authorization", `Bearer ${bobToken}`)
      .send({})
      .expect(200);
    await request(app)
      .patch(`/api/v1/admin/moderation/reports/${report._id}`)
      .set("Authorization", `Bearer ${bobToken}`)
      .send({ status: "reviewed", actionTaken: "warning" })
      .expect(200);
  });

  await t.test("7. Protected /admin Socket.IO Auth & Room Authorization", async () => {
    const baseUrl = `http://127.0.0.1:${port}/admin`;
    const cLogin = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: "charlie@test.com", password: TEST_PASSWORD })
      .expect(200);

    await assert.rejects(
      () =>
        new Promise((resolve, reject) => {
          const s = ioClient(baseUrl, {
            transports: ["websocket"],
            auth: { token: cLogin.body.data.token.accessToken },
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
      /Forbidden|Unauthorized|Administrative/,
    );

    const bobAck = await new Promise((resolve, reject) => {
      const s = ioClient(baseUrl, {
        transports: ["websocket"],
        auth: { token: bobToken },
        reconnection: false,
      });
      s.on("connect", () => {
        s.emit("admin:subscribe", { channel: "admin:security" }, (ack) => {
          s.close();
          resolve(ack);
        });
      });
      s.on("connect_error", (err) => {
        s.close();
        reject(err);
      });
    });
    assert.equal(bobAck.ok, false);
    assert.equal(bobAck.code, "FORBIDDEN_CHANNEL");

    const aliceAck = await new Promise((resolve, reject) => {
      const s = ioClient(baseUrl, {
        transports: ["websocket"],
        auth: { token: aliceToken },
        reconnection: false,
      });
      s.on("connect", () => {
        s.emit("admin:subscribe", { channel: "admin:security" }, (ack) => {
          s.close();
          resolve(ack);
        });
      });
      s.on("connect_error", (err) => {
        s.close();
        reject(err);
      });
    });
    assert.equal(aliceAck.ok, true);
  });

  await t.test("8. RBAC Migration Script & Audit Append-Only Integrity", async () => {
    await User.updateOne(
      { _id: bob.user._id },
      { $set: { role: "admin", adminRole: "moderator", adminRoles: [] } },
    );
    await runMigration();
    const ok = await verifyMigration();
    assert.equal(ok, true);

    const bobMigrated = await User.findById(bob.user._id).lean();
    assert.deepEqual(bobMigrated.adminRoles, ["moderator"]);

    const auditDoc = await AdminAuditLog.findOne({}).lean();
    assert.ok(auditDoc);
    await assert.rejects(
      () => AdminAuditLog.updateOne({ _id: auditDoc._id }, { $set: { reason: "tamper" } }),
      /append-only/,
    );
  });

  await teardownTestEnvironment(env);
});
