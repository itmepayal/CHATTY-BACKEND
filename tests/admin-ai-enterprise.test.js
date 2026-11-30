import { test } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import speakeasy from "otplib";
import { setupTestEnvironment, teardownTestEnvironment } from "./test-env.js";
import { createAndLoginUsers, TEST_PASSWORD } from "./auth-helper.js";
import { encryptSecret } from "../src/modules/auth/helpers/totp.js";
import User from "../src/modules/users/models/users.model.js";
import AIUsage from "../src/modules/ai/models/ai-usage.model.js";
import AIRequestLog from "../src/modules/ai/models/ai-request-log.model.js";
import AdminAuditLog from "../src/modules/admin/audit/models/admin-audit-log.model.js";

test("Super Admin AI Control Center — Telemetry, Governance, Quotas, Provider Security & Zero Regression", async (t) => {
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
  const aiOpsToken = await setupAdminAccount(bob.user._id, ["ai_ops_admin"]);
  const moderatorToken = await setupAdminAccount(david.user._id, ["moderator"]);

  await t.test("1. RBAC guards protect AI Control Center & restrict Super Admin endpoints", async () => {
    await request(app)
      .get("/api/v1/admin/ai")
      .set("Authorization", `Bearer ${charlie.accessToken}`)
      .expect(403);

    await request(app)
      .get("/api/v1/admin/ai")
      .set("Authorization", `Bearer ${moderatorToken}`)
      .expect(403);

    const overviewRes = await request(app)
      .get("/api/v1/admin/ai?range=7d")
      .set("Authorization", `Bearer ${aiOpsToken}`)
      .expect(200);

    assert.equal(overviewRes.body.data.aiAssistantEnabled, true);
    assert.ok(Array.isArray(overviewRes.body.data.features));
    assert.equal(overviewRes.body.data.features.length, 13);
    assert.equal(overviewRes.body.data.metrics.costEstimation.available, false);
    assert.equal(overviewRes.body.data.metrics.estimatedCostUsd, null);

    // Non-super-admin cannot change primary Gemini model, provider test, default quotas, or emergency abort
    await request(app)
      .post("/api/v1/admin/ai/provider/test")
      .set("Authorization", `Bearer ${aiOpsToken}`)
      .expect(403);

    await request(app)
      .patch("/api/v1/admin/ai/provider/config")
      .set("Authorization", `Bearer ${aiOpsToken}`)
      .send({ primaryModel: "gemini-2.5-flash" })
      .expect(403);

    await request(app)
      .patch("/api/v1/admin/ai/quotas-defaults")
      .set("Authorization", `Bearer ${aiOpsToken}`)
      .send({ enforceUserQuotas: true })
      .expect(403);

    await request(app)
      .post("/api/v1/admin/ai/abort-active")
      .set("Authorization", `Bearer ${aiOpsToken}`)
      .send({ reason: "Unauthorized attempt" })
      .expect(403);
  });

  await t.test("2. Existing user AI endpoints work & emit sanitized operational telemetry without storing prompts", async () => {
    const secretText = "teh meeting password=super_secret_123 is AIzaSyFakeKey999999999999999";
    const correctRes = await request(app)
      .post("/api/v1/ai/correct")
      .set("Authorization", `Bearer ${charlie.accessToken}`)
      .send({ text: secretText })
      .expect(200);
    assert.ok(correctRes.body.data.corrected);

    await request(app)
      .post("/api/v1/ai/image/avatar")
      .set("Authorization", `Bearer ${charlie.accessToken}`)
      .send({ name: "Charlie" })
      .expect(200);

    await request(app)
      .post("/api/v1/ai/security/privacy")
      .set("Authorization", `Bearer ${charlie.accessToken}`)
      .send({ text: "Check clean message" })
      .expect(200);

    const logsRes = await request(app)
      .get("/api/v1/admin/ai/logs?range=24h")
      .set("Authorization", `Bearer ${superAdminToken}`)
      .expect(200);

    const logs = logsRes.body.data.logs;
    assert.ok(logs.length >= 3);
    assert.ok(logs.some((l) => l.feature === "writing.correct"));
    assert.ok(logs.some((l) => l.feature === "image.avatar"));
    assert.ok(logs.some((l) => l.feature === "security.privacy"));

    // Verify user prompt / sensitive string NEVER stored in AIRequestLog
    const serialized = JSON.stringify(logs);
    assert.equal(serialized.includes("super_secret_123"), false);
    assert.equal(serialized.includes("AIzaSyFakeKey"), false);
  });

  await t.test("3. Provider health test reports honest unconfigured state without secrets, and Super Admin updates models", async () => {
    const testRes = await request(app)
      .post("/api/v1/admin/ai/provider/test")
      .set("Authorization", `Bearer ${superAdminToken}`)
      .expect(200);

    assert.equal(testRes.body.data.ok, false);
    assert.ok(["unconfigured", "error"].includes(testRes.body.data.status));
    if (process.env.GEMINI_API_KEY) {
      assert.equal(
        JSON.stringify(testRes.body).includes(process.env.GEMINI_API_KEY),
        false,
      );
    }

    await request(app)
      .patch("/api/v1/admin/ai/provider/config")
      .set("Authorization", `Bearer ${superAdminToken}`)
      .send({
        geminiEnabled: false,
        primaryModel: "gemini-2.5-flash",
        fallbackModels: ["gemini-3.5-flash-lite"],
        reason: "Testing runtime model routing policy",
      })
      .expect(200);

    // Reject unknown model name
    await request(app)
      .patch("/api/v1/admin/ai/provider/config")
      .set("Authorization", `Bearer ${superAdminToken}`)
      .send({ primaryModel: "unknown-nonexistent-model" })
      .expect(400);

    // Restore Gemini enabled
    const restored = await request(app)
      .patch("/api/v1/admin/ai/provider/config")
      .set("Authorization", `Bearer ${superAdminToken}`)
      .send({
        geminiEnabled: true,
        primaryModel: "gemini-3.8-flash",
        reason: "Restore default Gemini configuration",
      })
      .expect(200);
    assert.equal(restored.body.data.provider.primaryModel, "gemini-3.8-flash");
  });

  await t.test("4. Per-feature toggle, user restriction, and strict monthly quota enforcement work & audit cleanly", async () => {
    // Disable smart_replies feature
    await request(app)
      .patch("/api/v1/admin/ai/features/smart_replies")
      .set("Authorization", `Bearer ${aiOpsToken}`)
      .send({
        enabled: false,
        disabledReason: "Smart replies temporarily paused for maintenance",
        reason: "Governance test disable",
      })
      .expect(200);

    await request(app)
      .post("/api/v1/ai/smart-reply")
      .set("Authorization", `Bearer ${charlie.accessToken}`)
      .send({ lastMessage: "See you soon!" })
      .expect(403);

    // Other AI features remain working!
    await request(app)
      .post("/api/v1/ai/correct")
      .set("Authorization", `Bearer ${charlie.accessToken}`)
      .send({ text: "teh quick test" })
      .expect(200);

    // Re-enable smart_replies
    await request(app)
      .patch("/api/v1/admin/ai/features/smart_replies")
      .set("Authorization", `Bearer ${aiOpsToken}`)
      .send({ enabled: true, reason: "Restore smart replies" })
      .expect(200);

    await request(app)
      .post("/api/v1/ai/smart-reply")
      .set("Authorization", `Bearer ${charlie.accessToken}`)
      .send({ lastMessage: "See you soon!" })
      .expect(200);

    // Restrict Charlie from AI entirely
    await request(app)
      .patch(`/api/v1/admin/ai/users/${charlie.user._id}/restriction`)
      .set("Authorization", `Bearer ${aiOpsToken}`)
      .send({
        aiDisabled: true,
        reason: "Suspicious automated AI bursts",
      })
      .expect(200);

    await request(app)
      .post("/api/v1/ai/correct")
      .set("Authorization", `Bearer ${charlie.accessToken}`)
      .send({ text: "blocked test" })
      .expect(403);

    // Restore Charlie AI access
    await request(app)
      .patch(`/api/v1/admin/ai/users/${charlie.user._id}/restriction`)
      .set("Authorization", `Bearer ${aiOpsToken}`)
      .send({
        aiDisabled: false,
        blockedFeatures: [],
        customDailyCap: null,
        reason: "Cleared review",
      })
      .expect(200);

    // Enable strict quota enforcement and cap Charlie's monthly text quota to current usage
    await request(app)
      .patch("/api/v1/admin/ai/quotas-defaults")
      .set("Authorization", `Bearer ${superAdminToken}`)
      .send({
        enforceUserQuotas: true,
        defaultAiMonthlyQuota: { text: 500, images: 50, voiceMinutes: 60, analysis: 200 },
        reason: "Enable hard quota enforcement",
      })
      .expect(200);

    const month = new Date().toISOString().slice(0, 7);
    const charlieUsage = await AIUsage.findOne({ userId: charlie.user._id, month }).lean();
    assert.ok(charlieUsage);

    await request(app)
      .patch(`/api/v1/admin/ai/quotas/${charlie.user._id}`)
      .set("Authorization", `Bearer ${aiOpsToken}`)
      .send({
        text: charlieUsage.textRequests,
        month,
        reason: "Set strict cap equal to current usage",
      })
      .expect(200);

    await request(app)
      .post("/api/v1/ai/correct")
      .set("Authorization", `Bearer ${charlie.accessToken}`)
      .send({ text: "over quota test" })
      .expect(429);

    // Raise Charlie quota and confirm access resumes cleanly
    await request(app)
      .patch(`/api/v1/admin/ai/quotas/${charlie.user._id}`)
      .set("Authorization", `Bearer ${aiOpsToken}`)
      .send({
        text: charlieUsage.textRequests + 100,
        month,
        reason: "Quota increased",
      })
      .expect(200);

    await request(app)
      .post("/api/v1/ai/correct")
      .set("Authorization", `Bearer ${charlie.accessToken}`)
      .send({ text: "resumed after quota bump" })
      .expect(200);

    // Inspect user AI detail & audit logs
    const detailRes = await request(app)
      .get(`/api/v1/admin/ai/users/${charlie.user._id}`)
      .set("Authorization", `Bearer ${aiOpsToken}`)
      .expect(200);
    assert.equal(String(detailRes.body.data.user._id), String(charlie.user._id));
    assert.ok(detailRes.body.data.recentLogs.length > 0);

    const auditRes = await request(app)
      .get("/api/v1/admin/ai/audit-logs")
      .set("Authorization", `Bearer ${aiOpsToken}`)
      .expect(200);
    assert.ok(auditRes.body.data.logs.length >= 5);
    assert.ok(
      auditRes.body.data.logs.some((a) => a.action === "ai.feature.policy_updated"),
    );

    // Emergency abort endpoint succeeds and audits
    const abortRes = await request(app)
      .post("/api/v1/admin/ai/abort-active")
      .set("Authorization", `Bearer ${superAdminToken}`)
      .send({ disableGemini: false, reason: "Drill abort" })
      .expect(200);
    assert.equal(abortRes.body.data.geminiDisabled, false);

    // Turn strict enforcement back off cleanly
    await request(app)
      .patch("/api/v1/admin/ai/quotas-defaults")
      .set("Authorization", `Bearer ${superAdminToken}`)
      .send({ enforceUserQuotas: false, reason: "Test teardown reset" })
      .expect(200);

    const dbAuditCount = await AdminAuditLog.countDocuments({
      action: { $regex: /^ai\./ },
    });
    assert.ok(dbAuditCount >= 5);
    const dbReqCount = await AIRequestLog.countDocuments();
    assert.ok(dbReqCount >= 5);
  });

  t.after(async () => {
    await teardownTestEnvironment(env);
  });
});
