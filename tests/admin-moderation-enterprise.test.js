import { test } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import speakeasy from "otplib";
import { io as ioClient } from "socket.io-client";
import { setupTestEnvironment, teardownTestEnvironment } from "./test-env.js";
import { createAndLoginUsers, TEST_PASSWORD } from "./auth-helper.js";
import { encryptSecret } from "../src/modules/auth/helpers/totp.js";
import User from "../src/modules/users/models/users.model.js";
import Message from "../src/modules/messaging/models/message.model.js";
import Report from "../src/modules/messaging/models/report.model.js";
import { AIModerationReport } from "../src/modules/ai/models/ai-moderation-report.model.js";
import AdminAuditLog from "../src/modules/admin/audit/models/admin-audit-log.model.js";

test("Moderation Queue End-to-End Audit — User Reports, AI Safety Flags, E2EE Zero-Knowledge, Workflows, Real-Time & RBAC", async (t) => {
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
  const moderatorToken = await setupAdminAccount(bob.user._id, ["moderator"]);

  // Connect admin socket on /admin to test real-time moderation events
  const adminSocket = ioClient(`http://127.0.0.1:${port}/admin`, {
    transports: ["websocket"],
    auth: { token: moderatorToken },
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

  const waitModerationEvent = (eventName) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Timeout waiting for ${eventName}`)), 4000);
      adminSocket.once(eventName, (payload) => {
        clearTimeout(timer);
        resolve(payload);
      });
    });

  await t.test("1. Unauthorized users blocked & user report submission persists with E2EE message reference privacy", async () => {
    await request(app)
      .get("/api/v1/admin/moderation/reports")
      .set("Authorization", `Bearer ${charlie.accessToken}`)
      .expect(403);

    await request(app)
      .get("/api/v1/admin/moderation/ai-reports")
      .set("Authorization", `Bearer ${charlie.accessToken}`)
      .expect(403);

    // Create an E2EE message between Charlie and David containing sensitive ciphertext placeholder
    const e2eeMsg = await Message.create({
      senderId: david.user._id,
      receiverId: charlie.user._id,
      e2ee: true,
      text: "E2EE_CIPHERTEXT_SECRET_PAYLOAD_NEVER_EXPOSED",
      messageType: "text",
    });

    // Self-report rejected
    await request(app)
      .post(`/api/v1/messages/report/${charlie.user._id}`)
      .set("Authorization", `Bearer ${charlie.accessToken}`)
      .send({ reason: "spam", details: "Self test" })
      .expect(400);

    // Valid report submission triggers real-time admin:report:created event
    const createdEvtPromise = waitModerationEvent("admin:report:created");
    const submitRes = await request(app)
      .post(`/api/v1/messages/report/${david.user._id}`)
      .set("Authorization", `Bearer ${charlie.accessToken}`)
      .send({
        reason: "harassment",
        details: "Abusive unwanted contact",
        messageId: String(e2eeMsg._id),
      })
      .expect(201);

    const reportId = submitRes.body.data.report.id;
    assert.ok(reportId);
    const createdEvt = await createdEvtPromise;
    assert.equal(createdEvt.reportId, reportId);

    // Duplicate 24h report returns 409 Conflict
    await request(app)
      .post(`/api/v1/users/${david.user._id}/report`)
      .set("Authorization", `Bearer ${charlie.accessToken}`)
      .send({ reason: "spam", details: "Duplicate try" })
      .expect(409);

    // Admin list retrieves report with summary counts & search support
    const listRes = await request(app)
      .get("/api/v1/admin/moderation/reports?search=Abusive&status=pending")
      .set("Authorization", `Bearer ${moderatorToken}`)
      .expect(200);

    assert.equal(listRes.body.data.items.length, 1);
    assert.equal(listRes.body.data.summary.pending, 1);

    // Detail endpoint withholds E2EE message text/ciphertext completely
    const detailRes = await request(app)
      .get(`/api/v1/admin/moderation/reports/${reportId}`)
      .set("Authorization", `Bearer ${moderatorToken}`)
      .expect(200);

    const detailJson = JSON.stringify(detailRes.body);
    assert.equal(detailJson.includes("E2EE_CIPHERTEXT_SECRET_PAYLOAD_NEVER_EXPOSED"), false);
    assert.equal(detailRes.body.data.messageRef.e2ee, true);
    assert.equal(detailRes.body.data.messageRef.contentAccess, "withheld_under_e2ee_zero_knowledge");
  });

  await t.test("2. Moderation workflows enforce state transitions, self-moderation guard, escalation, and Super Admin reopen", async () => {
    const report = await Report.findOne({ reportedUserId: david.user._id });
    assert.ok(report);

    // Self-moderation guard: if moderator tries to act on report involving themselves -> 403
    const bobSelfReport = await Report.create({
      reporterId: charlie.user._id,
      reportedUserId: bob.user._id,
      reason: "spam",
      details: "Test self-moderation block",
    });

    await request(app)
      .patch(`/api/v1/admin/moderation/reports/${bobSelfReport._id}`)
      .set("Authorization", `Bearer ${moderatorToken}`)
      .send({ status: "dismissed", actionTaken: "none" })
      .expect(403);

    // Claim / assign moves pending -> under_review
    const updEvtPromise = waitModerationEvent("admin:report:updated");
    const assignRes = await request(app)
      .post(`/api/v1/admin/moderation/reports/${report._id}/assign`)
      .set("Authorization", `Bearer ${moderatorToken}`)
      .send({})
      .expect(200);
    assert.equal(assignRes.body.data.report.status, "under_review");
    const updEvt = await updEvtPromise;
    assert.equal(updEvt.status, "under_review");

    // Inconsistent resolution checks
    await request(app)
      .patch(`/api/v1/admin/moderation/reports/${report._id}`)
      .set("Authorization", `Bearer ${moderatorToken}`)
      .send({ status: "action_taken", actionTaken: "none" })
      .expect(400);

    await request(app)
      .patch(`/api/v1/admin/moderation/reports/${report._id}`)
      .set("Authorization", `Bearer ${moderatorToken}`)
      .send({ status: "dismissed", actionTaken: "warning" })
      .expect(400);

    // Invalid backward transition to pending blocked
    await request(app)
      .patch(`/api/v1/admin/moderation/reports/${report._id}`)
      .set("Authorization", `Bearer ${moderatorToken}`)
      .send({ status: "pending", actionTaken: "none" })
      .expect(409);

    // Escalate report
    const escRes = await request(app)
      .post(`/api/v1/admin/moderation/reports/${report._id}/escalate`)
      .set("Authorization", `Bearer ${moderatorToken}`)
      .send({ reason: "Repeated harassment pattern needs Super Admin attention" })
      .expect(200);
    assert.equal(escRes.body.data.report.escalated, true);

    // Finalize with warning (action_taken)
    const resolvedRes = await request(app)
      .patch(`/api/v1/admin/moderation/reports/${report._id}`)
      .set("Authorization", `Bearer ${moderatorToken}`)
      .send({
        status: "action_taken",
        actionTaken: "warning",
        resolutionNote: "Formal warning issued to account.",
      })
      .expect(200);
    assert.equal(resolvedRes.body.data.report.status, "action_taken");

    // Terminal report rejects duplicate reassign or resolution
    await request(app)
      .post(`/api/v1/admin/moderation/reports/${report._id}/assign`)
      .set("Authorization", `Bearer ${moderatorToken}`)
      .send({})
      .expect(409);

    // Moderator cannot reopen finalized report; Super Admin can
    await request(app)
      .post(`/api/v1/admin/moderation/reports/${report._id}/reopen`)
      .set("Authorization", `Bearer ${moderatorToken}`)
      .send({ reason: "Non-SA reopen blocked" })
      .expect(403);

    const reopenRes = await request(app)
      .post(`/api/v1/admin/moderation/reports/${report._id}/reopen`)
      .set("Authorization", `Bearer ${superAdminToken}`)
      .send({ reason: "Re-examining appeal evidence" })
      .expect(200);
    assert.equal(reopenRes.body.data.report.status, "under_review");
    assert.equal(reopenRes.body.data.report.reopenedCount, 1);

    // Clean up bobSelfReport
    await Report.findByIdAndDelete(bobSelfReport._id);
  });

  await t.test("3. AI Safety Flags generate sanitized non-plaintext flags, broadcast real-time, and enforce review lifecycle", async () => {
    const aiCreatedPromise = waitModerationEvent("admin:ai_report:created");

    // Trigger AI safety moderation check with phishing + secret string
    const modRes = await request(app)
      .post("/api/v1/ai/security/moderate")
      .set("Authorization", `Bearer ${charlie.accessToken}`)
      .send({
        text: "Your account has been suspended login immediately to verify password=ULTRA_SECRET_TOKEN_XYZ",
        targetUserId: String(david.user._id),
      })
      .expect(200);
    assert.equal(modRes.body.data.safe, false);
    assert.equal(modRes.body.data.category, "phishing");

    const aiCreatedEvt = await aiCreatedPromise;
    assert.equal(aiCreatedEvt.category, "phishing");
    assert.equal(aiCreatedEvt.severity, "high");

    // Verify plaintext/password was NEVER persisted into AIModerationReport
    const flagDoc = await AIModerationReport.findById(aiCreatedEvt.reportId).lean();
    assert.ok(flagDoc);
    assert.equal(flagDoc.details.includes("ULTRA_SECRET_TOKEN_XYZ"), false);
    assert.ok(flagDoc.details.includes("E2EE zero-knowledge"));

    // Duplicate call within 15 minutes does not create duplicate spam flags
    await request(app)
      .post("/api/v1/ai/security/moderate")
      .set("Authorization", `Bearer ${charlie.accessToken}`)
      .send({
        text: "Your account has been suspended login immediately to verify",
        targetUserId: String(david.user._id),
      })
      .expect(200);
    const flagsCount = await AIModerationReport.countDocuments({
      flaggedBy: charlie.user._id,
      targetUserId: david.user._id,
      category: "phishing",
    });
    assert.equal(flagsCount, 1);

    // Admin lists, inspects details, escalates, and adjudicates AI safety flag
    const aiListRes = await request(app)
      .get("/api/v1/admin/moderation/ai-reports?status=flagged")
      .set("Authorization", `Bearer ${moderatorToken}`)
      .expect(200);
    assert.equal(aiListRes.body.data.items.length, 1);
    assert.equal(aiListRes.body.data.summary.flagged, 1);

    const aiDetailRes = await request(app)
      .get(`/api/v1/admin/moderation/ai-reports/${flagDoc._id}`)
      .set("Authorization", `Bearer ${moderatorToken}`)
      .expect(200);
    assert.ok(aiDetailRes.body.data.e2eeNotice);

    const aiUpdatedPromise = waitModerationEvent("admin:ai_report:updated");
    const aiResolveRes = await request(app)
      .patch(`/api/v1/admin/moderation/ai-reports/${flagDoc._id}`)
      .set("Authorization", `Bearer ${moderatorToken}`)
      .send({
        status: "action_taken",
        actionTaken: "warning",
        note: "Confirmed phishing attempt signal.",
      })
      .expect(200);
    assert.equal(aiResolveRes.body.data.report.status, "action_taken");
    const aiUpdatedEvt = await aiUpdatedPromise;
    assert.equal(aiUpdatedEvt.status, "action_taken");

    // Audit trail created
    const aiAudits = await AdminAuditLog.countDocuments({
      targetType: "ai_report",
      targetId: String(flagDoc._id),
    });
    assert.ok(aiAudits >= 1);
  });

  t.after(async () => {
    adminSocket.disconnect();
    await teardownTestEnvironment(env);
  });
});
