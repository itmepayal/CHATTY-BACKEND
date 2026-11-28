import { test } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import speakeasy from "otplib";
import { setupTestEnvironment, teardownTestEnvironment } from "./test-env.js";
import { createAndLoginUsers, TEST_PASSWORD } from "./auth-helper.js";
import { encryptSecret } from "../src/modules/auth/helpers/totp.js";
import User from "../src/modules/users/models/users.model.js";
import Session from "../src/modules/auth/models/session.model.js";
import Message from "../src/modules/messaging/models/message.model.js";
import Group from "../src/modules/groups/models/group.model.js";
import Report from "../src/modules/messaging/models/report.model.js";
import AdminAuditLog from "../src/modules/admin/audit/models/admin-audit-log.model.js";
import { resolveEffectivePermissions } from "../src/modules/admin/rbac/permission.service.js";
import { ROLE_PERMISSIONS_MATRIX } from "../src/modules/admin/rbac/role-permissions.js";

test("Multi-Role Feature Access, Granular Permissions & Zero-Trust Enforcement (17 Scenarios)", async (t) => {
  const env = await setupTestEnvironment();
  const { app, port } = env;

  const { alice, bob, charlie, david } = await createAndLoginUsers(app, port);

  const loginUnifiedAdmin = async (email, rawSecret) => {
    const step1 = await request(app)
      .post("/api/v1/auth/login")
      .send({ email, password: TEST_PASSWORD })
      .expect(200);
    assert.equal(step1.body.data.twoFactorRequired, true);
    const code = speakeasy.authenticator.generate(rawSecret);
    const step2 = await request(app)
      .post("/api/v1/auth/2fa/verify-login")
      .send({ challengeToken: step1.body.data.challengeToken, code })
      .expect(200);
    return step2.body.data;
  };

  const configureAdmin = async (
    userId,
    { adminRoles = [], adminRole = null, adminPermissions = [], adminPermissionDenials = [], version = 1, status = "active" },
  ) => {
    const secretRaw = speakeasy.authenticator.generateSecret();
    await User.findByIdAndUpdate(userId, {
      $set: {
        role: "admin",
        status,
        adminRoles,
        adminRole,
        adminPermissions,
        adminPermissionDenials,
        adminAuthorizationVersion: version,
        twoFactorEnabled: true,
        twoFactorSecret: encryptSecret(secretRaw),
        twoFactorEnrolledAt: new Date(),
      },
    });
    return secretRaw;
  };

  const saSecret = await configureAdmin(alice.user._id, {
    adminRoles: ["super_admin"],
    adminRole: "super_admin",
  });
  const aliceAuth = await loginUnifiedAdmin("alice@test.com", saSecret);
  const superAdminToken = aliceAuth.token.accessToken;

  // Create target entities for endpoint authorization assertions
  const targetUser = charlie.user;
  await User.findByIdAndUpdate(targetUser._id, {
    $set: { encryptedPrivateKey: "SECRET_KEY_MATERIAL_DO_NOT_EXPOSURE" },
  });
  await Message.create({
    senderId: david.user._id,
    receiverId: targetUser._id,
    text: "E2EE_CIPHERTEXT_SAMPLE_PAYLOAD",
    isEncrypted: true,
  });
  const sampleGroup = await Group.create({
    name: "RBAC Moderated Group",
    owner: david.user._id,
    members: [
      { userId: david.user._id, role: "admin" },
      { userId: targetUser._id, role: "member" },
    ],
  });
  const sampleReport = await Report.create({
    reporterId: david.user._id,
    reportedUserId: targetUser._id,
    reason: "harassment",
    details: "Support and moderation inspection target",
  });

  await t.test("Case 1 & 16: Normal registration cannot assign admin roles; normal user blocked from all admin APIs", async () => {
    for (const badBody of [
      { role: "admin" },
      { adminRoles: ["super_admin"] },
      { adminRole: "user_admin" },
      { adminPermissions: ["users.ban"] },
    ]) {
      await request(app)
        .post("/api/v1/auth/register")
        .send({
          fullName: "Tamper Reg",
          email: `tamper-${Date.now()}-${Math.random()}@test.com`,
          password: TEST_PASSWORD,
          ...badBody,
        })
        .expect(403);
    }

    const normalRes = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: "david@test.com", password: TEST_PASSWORD })
      .expect(200);
    assert.equal(normalRes.body.data.account.accountType, "user");
    assert.deepEqual(normalRes.body.data.account.permissions, []);

    const normalToken = normalRes.body.data.token.accessToken;
    for (const path of [
      "/api/v1/admin/dashboard",
      "/api/v1/admin/users",
      "/api/v1/admin/moderation/reports",
      "/api/v1/admin/ai",
      "/api/v1/admin/security",
      "/api/v1/admin/analytics",
      "/api/v1/admin/roles",
      "/api/v1/admin/settings",
    ]) {
      await request(app)
        .get(path)
        .set("Authorization", `Bearer ${normalToken}`)
        .expect(403);
    }
  });

  await t.test("Case 2 & 8 & 9 & 10: Every single one of the 8 admin roles receives ONLY its authorized features", async () => {
    // 2a. Base "admin" receives ZERO permissions unless explicitly granted
    const baseSecret = await configureAdmin(bob.user._id, {
      adminRoles: ["admin"],
      adminRole: "admin",
      version: 2,
    });
    const baseToken = (await loginUnifiedAdmin("bob@test.com", baseSecret)).token.accessToken;
    await request(app)
      .get("/api/v1/admin/dashboard")
      .set("Authorization", `Bearer ${baseToken}`)
      .expect(403);
    await request(app)
      .get("/api/v1/admin/users")
      .set("Authorization", `Bearer ${baseToken}`)
      .expect(403);

    // 2b. user_admin
    const uaSecret = await configureAdmin(bob.user._id, {
      adminRoles: ["user_admin"],
      adminRole: "user_admin",
      version: 3,
    });
    const uaToken = (await loginUnifiedAdmin("bob@test.com", uaSecret)).token.accessToken;
    await request(app).get("/api/v1/admin/users").set("Authorization", `Bearer ${uaToken}`).expect(200);
    await request(app).get("/api/v1/admin/sessions").set("Authorization", `Bearer ${uaToken}`).expect(200);
    await request(app).get("/api/v1/admin/security").set("Authorization", `Bearer ${uaToken}`).expect(403);
    await request(app).get("/api/v1/admin/admins").set("Authorization", `Bearer ${uaToken}`).expect(403);

    // 2c & 9. moderator (can read/moderate reports & groups, NO security, NO E2EE keys/plaintext)
    const modSecret = await configureAdmin(bob.user._id, {
      adminRoles: ["moderator"],
      adminRole: "moderator",
      version: 4,
    });
    const modToken = (await loginUnifiedAdmin("bob@test.com", modSecret)).token.accessToken;
    const modRepRes = await request(app)
      .get(`/api/v1/admin/moderation/reports/${sampleReport._id}`)
      .set("Authorization", `Bearer ${modToken}`)
      .expect(200);
    const modPayload = JSON.stringify(modRepRes.body);
    assert.equal(modPayload.includes("SECRET_KEY_MATERIAL_DO_NOT_EXPOSURE"), false);
    assert.equal(modPayload.includes("E2EE_CIPHERTEXT_SAMPLE_PAYLOAD"), false);
    await request(app).get(`/api/v1/admin/groups/${sampleGroup._id}`).set("Authorization", `Bearer ${modToken}`).expect(200);
    await request(app).get("/api/v1/admin/security").set("Authorization", `Bearer ${modToken}`).expect(403);
    await request(app).get("/api/v1/admin/users").set("Authorization", `Bearer ${modToken}`).expect(403);

    // 2d & 10. support_admin (strictly read-only on users/sessions/reports; write operations blocked 403)
    const supSecret = await configureAdmin(bob.user._id, {
      adminRoles: ["support_admin"],
      adminRole: "support_admin",
      version: 5,
    });
    const supToken = (await loginUnifiedAdmin("bob@test.com", supSecret)).token.accessToken;
    await request(app).get("/api/v1/admin/users").set("Authorization", `Bearer ${supToken}`).expect(200);
    await request(app).get("/api/v1/admin/sessions").set("Authorization", `Bearer ${supToken}`).expect(200);
    await request(app).get("/api/v1/admin/moderation/reports").set("Authorization", `Bearer ${supToken}`).expect(200);
    await request(app)
      .post(`/api/v1/admin/users/${targetUser._id}/ban`)
      .set("Authorization", `Bearer ${supToken}`)
      .send({ reason: "Should be blocked" })
      .expect(403);
    await request(app)
      .post(`/api/v1/admin/users/${targetUser._id}/suspend`)
      .set("Authorization", `Bearer ${supToken}`)
      .send({ reason: "Should be blocked" })
      .expect(403);
    await request(app)
      .patch(`/api/v1/admin/moderation/reports/${sampleReport._id}`)
      .set("Authorization", `Bearer ${supToken}`)
      .send({ status: "reviewed" })
      .expect(403);

    // 2e. ai_ops_admin
    const aiSecret = await configureAdmin(bob.user._id, {
      adminRoles: ["ai_ops_admin"],
      adminRole: "ai_ops_admin",
      version: 6,
    });
    const aiToken = (await loginUnifiedAdmin("bob@test.com", aiSecret)).token.accessToken;
    await request(app).get("/api/v1/admin/ai").set("Authorization", `Bearer ${aiToken}`).expect(200);
    await request(app)
      .patch(`/api/v1/admin/ai/quotas/${targetUser._id}`)
      .set("Authorization", `Bearer ${aiToken}`)
      .send({ text: 750, reason: "AI ops quota update" })
      .expect(200);
    await request(app)
      .patch("/api/v1/admin/ai/feature-availability")
      .set("Authorization", `Bearer ${aiToken}`)
      .send({ aiAssistantEnabled: true, reason: "AI ops toggle" })
      .expect(200);
    await request(app).get("/api/v1/admin/users").set("Authorization", `Bearer ${aiToken}`).expect(403);

    // 2f. security_admin
    const secSecret = await configureAdmin(bob.user._id, {
      adminRoles: ["security_admin"],
      adminRole: "security_admin",
      version: 7,
    });
    const secToken = (await loginUnifiedAdmin("bob@test.com", secSecret)).token.accessToken;
    await request(app).get("/api/v1/admin/security").set("Authorization", `Bearer ${secToken}`).expect(200);
    await request(app).get("/api/v1/admin/audit-logs").set("Authorization", `Bearer ${secToken}`).expect(200);
    await request(app).get("/api/v1/admin/system/health").set("Authorization", `Bearer ${secToken}`).expect(200);
    await request(app).get("/api/v1/admin/sessions").set("Authorization", `Bearer ${secToken}`).expect(200);
    await request(app).get("/api/v1/admin/admins").set("Authorization", `Bearer ${secToken}`).expect(403);

    // 2g & 8. analytics_viewer (read-only analytics/calls/ai analytics; NO user PII, NO export, NO writes)
    const anSecret = await configureAdmin(bob.user._id, {
      adminRoles: ["analytics_viewer"],
      adminRole: "analytics_viewer",
      version: 8,
    });
    const anToken = (await loginUnifiedAdmin("bob@test.com", anSecret)).token.accessToken;
    await request(app).get("/api/v1/admin/analytics?days=7").set("Authorization", `Bearer ${anToken}`).expect(200);
    await request(app).get("/api/v1/admin/calls").set("Authorization", `Bearer ${anToken}`).expect(200);
    await request(app).get("/api/v1/admin/analytics/export").set("Authorization", `Bearer ${anToken}`).expect(403);
    await request(app).get(`/api/v1/admin/users/${targetUser._id}`).set("Authorization", `Bearer ${anToken}`).expect(403);
    await request(app)
      .post(`/api/v1/admin/users/${targetUser._id}/suspend`)
      .set("Authorization", `Bearer ${anToken}`)
      .send({ reason: "Blocked write" })
      .expect(403);
  });

  await t.test("Case 3 & 4 & 15: Multi-role union, explicit denials override, scoped dashboard & forged headers/body ignored", async () => {
    const mrSecret = await configureAdmin(bob.user._id, {
      adminRoles: ["user_admin", "moderator", "analytics_viewer"],
      adminRole: "user_admin",
      adminPermissionDenials: ["users.ban"],
      version: 9,
    });
    const mrAuth = await loginUnifiedAdmin("bob@test.com", mrSecret);
    const mrToken = mrAuth.token.accessToken;

    const expectedUnion = resolveEffectivePermissions({
      role: "admin",
      status: "active",
      adminRoles: ["user_admin", "moderator", "analytics_viewer"],
      adminPermissionDenials: ["users.ban"],
    });
    assert.deepEqual(
      new Set(mrAuth.account.permissions),
      new Set(expectedUnion),
    );
    assert.equal(expectedUnion.includes("users.ban"), false);
    assert.equal(expectedUnion.includes("users.suspend"), true);
    assert.equal(expectedUnion.includes("reports.resolve"), true);
    assert.equal(expectedUnion.includes("analytics.read"), true);

    // Scoped dashboard returns authorized sections ONLY (no audit logs or security events!)
    const dashRes = await request(app)
      .get("/api/v1/admin/dashboard")
      .set("Authorization", `Bearer ${mrToken}`)
      .expect(200);
    assert.equal(dashRes.body.data.visibleSections.users, true);
    assert.equal(dashRes.body.data.visibleSections.reports, true);
    assert.equal(dashRes.body.data.visibleSections.analytics, true);
    assert.equal(dashRes.body.data.visibleSections.security, false);
    assert.equal(dashRes.body.data.visibleSections.audit, false);
    assert.deepEqual(dashRes.body.data.recentAuditLogs, []);
    assert.deepEqual(dashRes.body.data.recentSecurityEvents, []);

    // Allowed write from union works
    await request(app)
      .get("/api/v1/admin/moderation/reports")
      .set("Authorization", `Bearer ${mrToken}`)
      .expect(200);

    // Explicit denial overrides user_admin grant -> 403
    await request(app)
      .post(`/api/v1/admin/users/${targetUser._id}/ban`)
      .set("Authorization", `Bearer ${mrToken}`)
      .send({ reason: "Denied permission check" })
      .expect(403);

    // Case 15: Forged request body / header cannot elevate permissions
    await request(app)
      .get("/api/v1/admin/security")
      .set("Authorization", `Bearer ${mrToken}`)
      .set("x-admin-roles", "super_admin")
      .expect(403);
    await request(app)
      .post(`/api/v1/admin/users/${targetUser._id}/ban`)
      .set("Authorization", `Bearer ${mrToken}`)
      .send({ reason: "Forged bypass", adminRoles: ["super_admin"], permissions: ["users.ban"] })
      .expect(403);
  });

  await t.test("Case 5 & 6 & 7 & 14: Super Admin exclusivity, anti-self-escalation, admin cannot create Super Admin & last SA protected", async () => {
    // Super Admin exclusivity on schema & API
    await request(app)
      .patch(`/api/v1/admin/admins/${bob.user._id}/roles`)
      .set("Authorization", `Bearer ${superAdminToken}`)
      .send({ adminRoles: ["super_admin", "moderator"], reason: "Should reject exclusive combo" })
      .expect(422);

    // Delegated admin holding explicit role/invite permissions still cannot assign Super Admin or escalate self
    const delegatedSecret = await configureAdmin(bob.user._id, {
      adminRoles: ["admin"],
      adminRole: "admin",
      adminPermissions: ["admins.roles.assign", "admins.create", "admins.read"],
      version: 10,
    });
    const delegatedToken = (await loginUnifiedAdmin("bob@test.com", delegatedSecret)).token.accessToken;

    await request(app)
      .patch(`/api/v1/admin/admins/${bob.user._id}/roles`)
      .set("Authorization", `Bearer ${delegatedToken}`)
      .send({ adminRoles: ["super_admin"], reason: "Self promote" })
      .expect(403);

    await request(app)
      .post("/api/v1/admin/admins/invitations")
      .set("Authorization", `Bearer ${delegatedToken}`)
      .send({ email: "rogue-sa@test.com", roles: ["super_admin"] })
      .expect(403);

    // Last active Super Admin cannot be removed or deactivated
    await request(app)
      .patch(`/api/v1/admin/admins/${alice.user._id}/status`)
      .set("Authorization", `Bearer ${superAdminToken}`)
      .send({ status: "deactivated", reason: "Self deactivation" })
      .expect(403);
  });

  await t.test("Case 11 & 12 & 13: Deactivation, role removal & stale adminAuthorizationVersion invalidate access immediately", async () => {
    const freshSecret = await configureAdmin(bob.user._id, {
      adminRoles: ["moderator"],
      adminRole: "moderator",
      version: 11,
    });
    const bobSessionAuth = await loginUnifiedAdmin("bob@test.com", freshSecret);
    const activeToken = bobSessionAuth.token.accessToken;

    await request(app)
      .get("/api/v1/admin/moderation/reports")
      .set("Authorization", `Bearer ${activeToken}`)
      .expect(200);

    // Case 13: Bumping adminAuthorizationVersion makes existing session stale -> 401
    await User.findByIdAndUpdate(bob.user._id, { $set: { adminAuthorizationVersion: 99 } });
    await request(app)
      .get("/api/v1/admin/moderation/reports")
      .set("Authorization", `Bearer ${activeToken}`)
      .expect(401);

    // Reset session version to match 99, then remove roles via API -> 401/403
    const reAuth = await loginUnifiedAdmin("bob@test.com", freshSecret);
    await request(app)
      .patch(`/api/v1/admin/admins/${bob.user._id}/roles`)
      .set("Authorization", `Bearer ${superAdminToken}`)
      .send({ adminRoles: [], reason: "Revoke roles" })
      .expect(200);

    const postRevoke = await request(app)
      .get("/api/v1/admin/moderation/reports")
      .set("Authorization", `Bearer ${reAuth.token.accessToken}`);
    assert.ok(postRevoke.status === 401 || postRevoke.status === 403);

    // Case 11: Restore moderator, then deactivate -> loses access
    const restoreSecret = await configureAdmin(bob.user._id, {
      adminRoles: ["moderator"],
      adminRole: "moderator",
      version: 100,
    });
    const modActive = (await loginUnifiedAdmin("bob@test.com", restoreSecret)).token.accessToken;
    await request(app)
      .patch(`/api/v1/admin/admins/${bob.user._id}/status`)
      .set("Authorization", `Bearer ${superAdminToken}`)
      .send({ status: "deactivated", reason: "Deactivate check" })
      .expect(200);

    const afterDeact = await request(app)
      .get("/api/v1/admin/moderation/reports")
      .set("Authorization", `Bearer ${modActive}`);
    assert.ok(afterDeact.status === 401 || afterDeact.status === 403);
  });

  await t.test("Case 17: Legacy adminRole compatibility preserved in auth & permissions", async () => {
    const legacySecret = speakeasy.authenticator.generateSecret();
    await User.findByIdAndUpdate(david.user._id, {
      $set: {
        role: "admin",
        status: "active",
        adminRole: "moderator",
        adminRoles: [],
        adminAuthorizationVersion: 1,
        twoFactorEnabled: true,
        twoFactorSecret: encryptSecret(legacySecret),
        twoFactorEnrolledAt: new Date(),
      },
    });

    const auth = await loginUnifiedAdmin("david@test.com", legacySecret);
    assert.deepEqual(auth.account.adminRoles, ["moderator"]);
    assert.ok(auth.account.permissions.includes("reports.read"));
    assert.deepEqual(
      new Set(auth.account.permissions),
      new Set(ROLE_PERMISSIONS_MATRIX.moderator),
    );

    await request(app)
      .get("/api/v1/admin/moderation/reports")
      .set("Authorization", `Bearer ${auth.token.accessToken}`)
      .expect(200);

    // Verify audit logs recorded non-empty trail with zero raw secrets
    const auditSample = await AdminAuditLog.find({}).limit(20).lean();
    assert.ok(auditSample.length >= 3);
    assert.equal(JSON.stringify(auditSample).includes("SECRET_KEY_MATERIAL"), false);
  });

  await t.test("Case 18: Legacy DB record with role='super_admin' (pre-RBAC migration) reconciles cleanly with mandatory 2FA", async () => {
    // Reproduce exact production DB state: raw collection update bypassing mongoose enum
    await User.collection.updateOne(
      { _id: charlie.user._id },
      {
        $set: {
          role: "super_admin",
          status: "active",
          twoFactorEnabled: false,
          adminRoles: [],
          adminRole: null,
        },
      },
    );

    const step1 = await request(app)
      .post("/api/v1/admin/auth/login")
      .send({ email: "charlie@test.com", password: TEST_PASSWORD })
      .expect(200);
    assert.equal(step1.body.data.mfaEnrollmentRequired, true);
    assert.ok(step1.body.data.enrollmentToken);
    assert.ok(step1.body.data.secret);

    const otp = speakeasy.authenticator.generate(step1.body.data.secret);
    const step2 = await request(app)
      .post("/api/v1/admin/auth/enroll-mfa")
      .send({ enrollmentToken: step1.body.data.enrollmentToken, code: otp })
      .expect(200);
    assert.deepEqual(step2.body.data.admin.adminRoles, ["super_admin"]);
    assert.ok(step2.body.data.admin.permissions.includes("admins.roles.assign"));

    await request(app)
      .get("/api/v1/admin/dashboard")
      .set("Authorization", `Bearer ${step2.body.data.token.accessToken}`)
      .expect(200);
  });

  await Session.deleteMany({});
  await teardownTestEnvironment(env);
});
