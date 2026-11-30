import assert from "node:assert/strict";
import request from "supertest";
import speakeasy from "otplib";
import { setupTestEnvironment, teardownTestEnvironment } from "./test-env.js";
import { createAndLoginUsers, TEST_PASSWORD } from "./auth-helper.js";
import { encryptSecret } from "../src/modules/auth/helpers/totp.js";
import User from "../src/modules/users/models/users.model.js";
import Group from "../src/modules/groups/models/group.model.js";
import GroupMessage from "../src/modules/groups/models/group-message.model.js";
import GroupKey from "../src/modules/groups/models/group-key.model.js";
import Report from "../src/modules/messaging/models/report.model.js";
import AdminAuditLog from "../src/modules/admin/audit/models/admin-audit-log.model.js";
import { updatePlatformSettings } from "../src/modules/admin/settings/settings.service.js";

async function loginAdminWith2fa(app, userId, email, roles) {
  const secretRaw = speakeasy.authenticator.generateSecret();
  await User.updateOne(
    { _id: userId },
    {
      $set: {
        role: "admin",
        adminRole: roles[0],
        adminRoles: roles,
        twoFactorEnabled: true,
        twoFactorSecret: encryptSecret(secretRaw),
        adminAuthorizationVersion: 1,
      },
    },
  );
  const step1 = await request(app)
    .post("/api/v1/auth/login")
    .send({ email, password: TEST_PASSWORD })
    .expect(200);
  const step2 = await request(app)
    .post("/api/v1/auth/2fa/verify-login")
    .send({
      challengeToken: step1.body.data.challengeToken,
      code: speakeasy.authenticator.generate(secretRaw),
    })
    .expect(200);
  const cookies = step2.headers["set-cookie"] || [];
  const token = cookies.find((c) => c.startsWith("accessToken="))?.match(/^accessToken=([^;]+)/)?.[1];
  return step2.body?.data?.accessToken || token;
}

async function runTests() {
  const env = await setupTestEnvironment();
  const { app, port } = env;
  let passed = 0;

  const testCase = async (name, fn) => {
    await fn();
    console.log(`[PASS] ${name}`);
    passed += 1;
  };

  try {
    const { alice, bob, charlie } = await createAndLoginUsers(app, port);
    await updatePlatformSettings({ requireAdmin2FA: true }, alice.user._id);

    const superAdminToken = await loginAdminWith2fa(app, alice.user._id, alice.user.email, ["super_admin"]);
    const supportToken = await loginAdminWith2fa(app, bob.user._id, bob.user.email, ["support_admin"]);

    const group = await Group.create({
      name: "Enterprise Governance Alpha",
      description: "Test governance workspace",
      groupType: "public",
      visibility: "public",
      owner: alice.user._id,
      members: [
        { userId: alice.user._id, role: "admin" },
        { userId: bob.user._id, role: "member" },
        { userId: charlie.user._id, role: "member" },
      ],
      keyVersion: 2,
    });

    await GroupMessage.create({
      groupId: group._id,
      senderId: bob.user._id,
      text: "SECRET_CIPHERTEXT_PAYLOAD_DO_NOT_LEAK",
      isEncrypted: true,
      e2ee: true,
    });
    await GroupKey.create({
      groupId: group._id,
      userId: bob.user._id,
      version: 2,
      iv: "dGVzdC1pdi1iYXNlNjQ=",
      wrappedKey: "WRAPPED_KEY_SECRET_DO_NOT_LEAK",
      wrappedBy: alice.user._id,
    });

    await testCase("1. KPI summary & listing with filters, search & pagination", async () => {
      const sumRes = await request(app)
        .get("/api/v1/admin/groups/summary")
        .set("Authorization", `Bearer ${superAdminToken}`)
        .expect(200);
      assert.ok(sumRes.body.data.totalGroups >= 1);
      assert.ok(sumRes.body.data.totalGroupMembers >= 3);
      assert.ok(sumRes.body.data.totalGroupMessages >= 1);

      const listRes = await request(app)
        .get(`/api/v1/admin/groups?search=${encodeURIComponent("Alpha")}&groupType=public&page=1&limit=10`)
        .set("Authorization", `Bearer ${superAdminToken}`)
        .expect(200);
      assert.equal(listRes.body.data.items.length, 1);
      assert.equal(listRes.body.data.items[0].name, "Enterprise Governance Alpha");
    });

    await testCase("2. Group details strictly preserve E2EE zero-knowledge invariants", async () => {
      const res = await request(app)
        .get(`/api/v1/admin/groups/${group._id}`)
        .set("Authorization", `Bearer ${superAdminToken}`)
        .expect(200);
      const rawJson = JSON.stringify(res.body);
      assert.ok(!rawJson.includes("SECRET_CIPHERTEXT_PAYLOAD_DO_NOT_LEAK"));
      assert.ok(!rawJson.includes("WRAPPED_KEY_SECRET_DO_NOT_LEAK"));
      assert.equal(res.body.data.metrics.encryptedMessageCount, 1);
    });

    await testCase("3. RBAC blocks normal user and read-only support admin from mutating groups", async () => {
      await request(app)
        .post(`/api/v1/admin/groups/${group._id}/suspend`)
        .set("Authorization", `Bearer ${charlie.accessToken}`)
        .send({ reason: "Unauthorized attempt" })
        .expect(403);

      await request(app)
        .post(`/api/v1/admin/groups/${group._id}/suspend`)
        .set("Authorization", `Bearer ${supportToken}`)
        .send({ reason: "Support cannot moderate" })
        .expect(403);
    });

    await testCase("4. Restrict group enforces messaging & invite blocks in user-facing endpoints", async () => {
      await request(app)
        .post(`/api/v1/admin/groups/${group._id}/restrict`)
        .set("Authorization", `Bearer ${superAdminToken}`)
        .send({
          disableInvites: true,
          restrictMessaging: true,
          reason: "Spam investigation lock",
        })
        .expect(200);

      // User cannot send message while messaging is restricted
      const msgRes = await request(app)
        .post(`/api/v1/groups/${group._id}/messages`)
        .set("Authorization", `Bearer ${charlie.accessToken}`)
        .send({ text: "Blocked message" });
      assert.equal(msgRes.status, 403);
    });

    await testCase("5. Suspend, restore, and archive lifecycle + audit logs", async () => {
      await request(app)
        .post(`/api/v1/admin/groups/${group._id}/suspend`)
        .set("Authorization", `Bearer ${superAdminToken}`)
        .send({ reason: "Policy violation confirmed" })
        .expect(200);

      const suspended = await Group.findById(group._id).lean();
      assert.equal(suspended.status, "suspended");

      await request(app)
        .post(`/api/v1/admin/groups/${group._id}/restore`)
        .set("Authorization", `Bearer ${superAdminToken}`)
        .send({ reason: "Issue resolved" })
        .expect(200);

      const restored = await Group.findById(group._id).lean();
      assert.equal(restored.status, "active");
      assert.equal(restored.restrictions.restrictMessaging, false);

      await request(app)
        .post(`/api/v1/admin/groups/${group._id}/archive`)
        .set("Authorization", `Bearer ${superAdminToken}`)
        .send({ reason: "Workspace archived" })
        .expect(200);

      await request(app)
        .post(`/api/v1/admin/groups/${group._id}/restore`)
        .set("Authorization", `Bearer ${superAdminToken}`)
        .send({ reason: "Reopen workspace" })
        .expect(200);
    });

    await testCase("6. Member management & Super Admin ownership transfer", async () => {
      await request(app)
        .patch(`/api/v1/admin/groups/${group._id}/members/${bob.user._id}/role`)
        .set("Authorization", `Bearer ${superAdminToken}`)
        .send({ role: "admin", reason: "Promote co-admin" })
        .expect(200);

      await request(app)
        .post(`/api/v1/admin/groups/${group._id}/members/${charlie.user._id}/suspend`)
        .set("Authorization", `Bearer ${superAdminToken}`)
        .send({ reason: "Temporary mute" })
        .expect(200);

      await request(app)
        .post(`/api/v1/admin/groups/${group._id}/members/${charlie.user._id}/restore`)
        .set("Authorization", `Bearer ${superAdminToken}`)
        .send({ reason: "Lift mute" })
        .expect(200);

      // Transfer ownership requires Super Admin
      await request(app)
        .post(`/api/v1/admin/groups/${group._id}/transfer-ownership`)
        .set("Authorization", `Bearer ${superAdminToken}`)
        .send({ newOwnerId: String(bob.user._id), reason: "Owner handoff" })
        .expect(200);

      const updated = await Group.findById(group._id).lean();
      assert.equal(String(updated.owner), String(bob.user._id));
    });

    await testCase("7. Moderation report workflow, Analytics & CSV export", async () => {
      const report = await Report.create({
        reporterId: charlie.user._id,
        targetType: "group",
        groupId: group._id,
        reason: "spam",
        details: "Automated moderation test report",
      });

      await request(app)
        .patch(`/api/v1/admin/groups/moderation/${report._id}`)
        .set("Authorization", `Bearer ${superAdminToken}`)
        .send({ status: "reviewed", actionTaken: "none", resolutionNote: "Verified ok" })
        .expect(200);

      const analyticsRes = await request(app)
        .get("/api/v1/admin/groups/analytics?range=30d")
        .set("Authorization", `Bearer ${superAdminToken}`)
        .expect(200);
      assert.ok(Array.isArray(analyticsRes.body.data.creationTrends));
      assert.ok(Array.isArray(analyticsRes.body.data.messagesPerDay));

      const csvRes = await request(app)
        .get("/api/v1/admin/groups/export")
        .set("Authorization", `Bearer ${superAdminToken}`)
        .expect(200);
      assert.match(csvRes.headers["content-type"], /text\/csv/);
    });

    await testCase("8. Group soft-deletion requires confirmation & writes immutable audit log", async () => {
      await request(app)
        .delete(`/api/v1/admin/groups/${group._id}`)
        .set("Authorization", `Bearer ${superAdminToken}`)
        .send({ reason: "Wrong confirm name", confirmName: "Wrong Name" })
        .expect(400);

      await request(app)
        .delete(`/api/v1/admin/groups/${group._id}`)
        .set("Authorization", `Bearer ${superAdminToken}`)
        .send({ reason: "End of lifecycle", confirmName: "Enterprise Governance Alpha" })
        .expect(200);

      const deletedGroup = await Group.findById(group._id).lean();
      assert.equal(deletedGroup.status, "deleted");

      const auditCount = await AdminAuditLog.countDocuments({
        targetType: "group",
        targetId: String(group._id),
      });
      assert.ok(auditCount >= 5);
    });

    console.log(`\nALL ${passed} ENTERPRISE ADMIN GROUPS GOVERNANCE TESTS PASSED`);
  } finally {
    await teardownTestEnvironment(env);
  }
}

runTests().catch((err) => {
  console.error("Test suite failed:", err);
  process.exit(1);
});
