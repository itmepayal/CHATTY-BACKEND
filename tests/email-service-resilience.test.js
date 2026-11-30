import { test } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import speakeasy from "otplib";
import { setupTestEnvironment, teardownTestEnvironment } from "./test-env.js";
import { createAndLoginUsers, TEST_PASSWORD } from "./auth-helper.js";
import { encryptSecret } from "../src/modules/auth/helpers/totp.js";
import User from "../src/modules/users/models/users.model.js";
import AdminAuditLog from "../src/modules/admin/audit/models/admin-audit-log.model.js";
import * as govService from "../src/modules/admin/admins/admin-governance.service.js";
import {
  EMAIL_ERROR_CODES,
  EmailServiceError,
  escapeHtml,
  getEmailHealth,
  getResend,
  mapResendError,
  openAppPageHtml,
  sendAdminInvitationEmail,
  sendPasswordResetEmail,
  validateDeepLink,
  validateFromAddress,
} from "../src/infrastructure/email/email-service.js";

test("Email Service & Admin Invitation Resilience Suite", async (t) => {
  await t.test("1. unit: missing RESEND_API_KEY fails with EMAIL_NOT_CONFIGURED", () => {
    const prev = process.env.RESEND_API_KEY;
    delete process.env.RESEND_API_KEY;
    try {
      assert.throws(
        () => getResend(),
        (err) => err instanceof EmailServiceError && err.code === EMAIL_ERROR_CODES.NOT_CONFIGURED,
      );
    } finally {
      if (prev !== undefined) process.env.RESEND_API_KEY = prev;
    }
  });

  await t.test("2. unit: validates EMAIL_FROM format and verified domain", () => {
    assert.equal(validateFromAddress("Chatty <noreply@send.itspayal.in>").valid, true);
    assert.equal(validateFromAddress("noreply@send.itspayal.in").valid, false);
    assert.equal(validateFromAddress("Chatty <admin@gmail.com>").valid, false);
    assert.equal(validateFromAddress("Chatty <noreply@other.com>").valid, false);
  });

  await t.test("3. unit: maps Resend errors accurately and retries transient 429/5xx", async () => {
    assert.equal(mapResendError({ statusCode: 401, message: "Invalid key" }).code, EMAIL_ERROR_CODES.KEY_REJECTED);
    assert.equal(
      mapResendError({ statusCode: 403, message: "You can only send testing emails to your own email" }).code,
      EMAIL_ERROR_CODES.DOMAIN_NOT_VERIFIED_FOR_KEY,
    );
    assert.equal(mapResendError({ statusCode: 422, message: "Invalid from" }).code, EMAIL_ERROR_CODES.FROM_INVALID);
    assert.equal(mapResendError({ statusCode: 429, message: "Rate limit" }).code, EMAIL_ERROR_CODES.RATE_LIMITED);
    assert.equal(mapResendError({ statusCode: 503, message: "Service down" }).code, EMAIL_ERROR_CODES.PROVIDER_UNAVAILABLE);

    // Retry succeeds after 2 transient 503 failures
    const prevKey = process.env.RESEND_API_KEY;
    const prevFrom = process.env.EMAIL_FROM;
    process.env.RESEND_API_KEY = "re_test_1234567890";
    process.env.EMAIL_FROM = "Chatty <noreply@send.itspayal.in>";
    let calls = 0;
    try {
      await sendPasswordResetEmail("user@example.com", "https://chatty.test/reset?t=1", {
        baseDelayMs: 0,
        maxRetries: 3,
        resendClient: {
          emails: {
            send: async () => {
              calls += 1;
              if (calls < 3) return { error: { statusCode: 503, message: "Upstream 503" } };
              return { data: { id: "msg_1" }, error: null };
            },
          },
        },
      });
      assert.equal(calls, 3);
    } finally {
      if (prevKey === undefined) delete process.env.RESEND_API_KEY;
      else process.env.RESEND_API_KEY = prevKey;
      if (prevFrom === undefined) delete process.env.EMAIL_FROM;
      else process.env.EMAIL_FROM = prevFrom;
    }
  });

  await t.test("4. unit: escapes dynamic HTML and validates deepLink schemes", () => {
    assert.equal(escapeHtml(`<script>alert("x")</script>`), "&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;");
    assert.equal(validateDeepLink("https://chatty.app/open?x=1"), "https://chatty.app/open?x=1");
    assert.equal(validateDeepLink("chatty://chat/123"), "chatty://chat/123");
    assert.throws(() => validateDeepLink("javascript:alert(1)"));
    assert.throws(() => validateDeepLink("data:text/html,<script>alert(1)</script>"));
    const html = openAppPageHtml("https://chatty.app/open?a=1&b=2");
    assert.ok(html.includes("https://chatty.app/open?a=1&amp;b=2"));
  });

  await t.test("5. unit: getEmailHealth checks domain verification on Resend account", async () => {
    const prevKey = process.env.RESEND_API_KEY;
    const prevFrom = process.env.EMAIL_FROM;
    process.env.RESEND_API_KEY = "re_test_1234567890";
    process.env.EMAIL_FROM = "Chatty <noreply@send.itspayal.in>";
    try {
      const healthy = await getEmailHealth({
        live: true,
        resendClientOverride: {
          domains: {
            list: async () => ({
              data: { data: [{ name: "send.itspayal.in", status: "verified" }] },
              error: null,
            }),
          },
        },
      });
      assert.equal(healthy.status, "healthy");
      assert.equal(healthy.domainVerified, true);

      const unverified = await getEmailHealth({
        live: true,
        resendClientOverride: {
          domains: {
            list: async () => ({
              data: { data: [{ name: "other.com", status: "verified" }] },
              error: null,
            }),
          },
        },
      });
      assert.equal(unverified.status, "misconfigured");
      assert.equal(unverified.errorCode, EMAIL_ERROR_CODES.DOMAIN_NOT_VERIFIED_FOR_KEY);
    } finally {
      if (prevKey === undefined) delete process.env.RESEND_API_KEY;
      else process.env.RESEND_API_KEY = prevKey;
      if (prevFrom === undefined) delete process.env.EMAIL_FROM;
      else process.env.EMAIL_FROM = prevFrom;
    }
  });

  const env = await setupTestEnvironment();
  const { app, port } = env;
  const { alice, bob } = await createAndLoginUsers(app, port);

  t.after(async () => {
    alice.socket?.disconnect();
    bob.socket?.disconnect();
    await teardownTestEnvironment(env);
  });

  await t.test("6. integration: invitation failure -> pending_delivery, resend succeeds, copy-link & health permission checks", async () => {
    const saSecret = speakeasy.authenticator.generateSecret();
    await User.findByIdAndUpdate(alice.user._id, {
      $set: {
        role: "admin",
        adminRoles: ["super_admin"],
        adminRole: "super_admin",
        status: "active",
        twoFactorEnabled: true,
        twoFactorSecret: encryptSecret(saSecret),
        twoFactorEnrolledAt: new Date(),
      },
    });

    const step1 = await request(app)
      .post("/api/v1/admin/auth/login")
      .send({ email: "alice@test.com", password: TEST_PASSWORD })
      .expect(200);
    const code = speakeasy.authenticator.generate(saSecret);
    const step2 = await request(app)
      .post("/api/v1/admin/auth/verify-2fa")
      .send({ challengeToken: step1.body.data.challengeToken, code })
      .expect(200);
    const superAdminToken = step2.body.data.token.accessToken;

    // Normal user cannot access /admin/email/health
    await request(app)
      .get("/api/v1/admin/email/health")
      .set("Authorization", `Bearer ${bob.accessToken}`)
      .expect(403);

    // Super Admin can access /admin/email/health
    const healthRes = await request(app)
      .get("/api/v1/admin/email/health")
      .set("Authorization", `Bearer ${superAdminToken}`)
      .expect(200);
    assert.ok(["healthy", "misconfigured", "provider_down"].includes(healthRes.body.data.status));

    // Create invitation with failing email transport -> pending_delivery
    const actor = await User.findById(alice.user._id).lean();
    const created = await govService.createInvitation({
      actor,
      email: "newadmin@example.com",
      roles: ["moderator"],
      sendEmailFn: async () => {
        throw new EmailServiceError(EMAIL_ERROR_CODES.KEY_REJECTED, "Rejected");
      },
    });
    assert.equal(created.emailSent, false);
    assert.equal(created.invitation.deliveryStatus, "pending_delivery");
    assert.equal(created.invitation.deliveryErrorCode, EMAIL_ERROR_CODES.KEY_REJECTED);
    assert.equal(created.invitation.deliveryAttempts, 1);

    // Resend succeeds -> deliveryStatus: "sent", deliveryAttempts: 2
    const resent = await govService.resendInvitation({
      actor,
      invitationId: created.invitation.id,
      sendEmailFn: async () => ({ data: { id: "ok" }, error: null }),
    });
    assert.equal(resent.emailSent, true);
    assert.equal(resent.deliveryStatus, "sent");
    assert.equal(resent.deliveryAttempts, 2);

    // Copy invite link (Super Admin only, audit logged)
    await request(app)
      .post(`/api/v1/admin/admin-invitations/${created.invitation.id}/copy-link`)
      .set("Authorization", `Bearer ${bob.accessToken}`)
      .expect(403);

    const copyRes = await request(app)
      .post(`/api/v1/admin/admin-invitations/${created.invitation.id}/copy-link`)
      .set("Authorization", `Bearer ${superAdminToken}`)
      .expect(200);
    assert.ok(copyRes.body.data.inviteUrl.includes("/admin/accept-invite?token="));

    const auditEntry = await AdminAuditLog.findOne({
      action: "invitation.fallback_link_copied",
      targetId: created.invitation.id,
    }).lean();
    assert.ok(auditEntry);
  });
});
