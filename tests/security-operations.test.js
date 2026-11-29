import { test } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import speakeasy from "otplib";
import { io as ioClient } from "socket.io-client";
import { setupTestEnvironment, teardownTestEnvironment } from "./test-env.js";
import { createAndLoginUsers, TEST_PASSWORD } from "./auth-helper.js";
import { encryptSecret } from "../src/modules/auth/helpers/totp.js";
import User from "../src/modules/users/models/users.model.js";
import Session from "../src/modules/auth/models/session.model.js";
import AdminAuditLog from "../src/modules/admin/audit/models/admin-audit-log.model.js";
import SecurityEvent from "../src/modules/admin/security/models/security-event.model.js";
import { getIp, normalizeIp, summarizeUserAgent } from "../src/shared/utils/device-info.js";
import {
  getSecurityEventDefinition,
  SECURITY_EVENT_REGISTRY,
} from "../src/modules/admin/security/security-event.registry.js";
import {
  recordSecurityEvent,
  sanitizeSecurityMetadata,
} from "../src/modules/admin/security/services/security-event.service.js";
import { getNormalizedUserAdminRoles } from "../src/modules/admin/rbac/permission.service.js";

test("Security Operations Enterprise Suite", async (t) => {
  await t.test("1. unit: event registry labels, categories, and severity defaults", () => {
    assert.equal(getSecurityEventDefinition("admin_2fa_failed").label, "Admin 2FA Failed");
    assert.equal(getSecurityEventDefinition("admin_login_success").label, "Admin Login Success");
    assert.equal(getSecurityEventDefinition("admin_login_success").defaultSeverity, "info");
    assert.equal(
      getSecurityEventDefinition("privilege_escalation_attempt").defaultSeverity,
      "critical",
    );
    assert.ok(Object.keys(SECURITY_EVENT_REGISTRY).length >= 16);
  });

  await t.test("2. unit: metadata allow-list and recursive secret redaction", () => {
    const clean = sanitizeSecurityMetadata({
      adminRoles: ["super_admin"],
      reason: "Invalid TOTP",
      password: "secret-password",
      authorization: "Bearer abc",
      arbitraryEvilField: "drop-me",
      nested: {
        jwt: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpZCI6IjEifQ.sig",
        mongo: "mongodb+srv://admin:pass@cluster.mongodb.net/chatty",
      },
      // allowed nested object check via reason/source
      source: {
        token: "secret-tok",
        uri: "mongodb://user:pass@localhost:27017/db",
        safe: "ok",
      },
    });

    assert.deepEqual(clean.adminRoles, ["super_admin"]);
    assert.equal(clean.reason, "Invalid TOTP");
    assert.equal(clean.password, undefined);
    assert.equal(clean.authorization, undefined);
    assert.equal(clean.arbitraryEvilField, undefined);
    assert.equal(clean.source.token, "[REDACTED]");
    assert.equal(clean.source.uri, "[REDACTED]");
    assert.equal(clean.source.safe, "ok");
  });

  await t.test("3. unit: IP normalization, trust-proxy req.ip preference, UA summary, and Super Admin role resolution", () => {
    assert.equal(normalizeIp("::ffff:127.0.0.1"), "127.0.0.1");
    assert.equal(normalizeIp("fe80::1%eth0"), "fe80::1");

    const spoofedReq = {
      ip: "::ffff:10.0.0.5",
      headers: { "x-forwarded-for": "1.2.3.4, 5.6.7.8" },
      socket: { remoteAddress: "10.0.0.5" },
    };
    assert.equal(getIp(spoofedReq), "10.0.0.5");

    const ua = summarizeUserAgent(
      "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36",
    );
    assert.ok(ua.includes("Chrome"));

    assert.deepEqual(
      getNormalizedUserAdminRoles({ role: "admin", adminRoles: [], adminRole: "super_admin" }),
      ["super_admin"],
    );
    assert.deepEqual(
      getNormalizedUserAdminRoles({ role: "super_admin" }),
      ["super_admin"],
    );
  });

  await t.test("4. integration: deduplication, escalation, auth/2FA/policy/session/RBAC events, summary, filters, export, and socket isolation", async () => {
    const { app, port } = await setupTestEnvironment();
    let alice = null;
    let bob = null;

    try {
      ({ alice, bob } = await createAndLoginUsers(app, port));

      // Promote alice to super_admin with 2FA
      const saSecret = speakeasy.authenticator.generateSecret();
      await User.findByIdAndUpdate(alice.user._id, {
        $set: {
          role: "admin",
          adminRoles: [],
          adminRole: "super_admin", // legacy single-field Super Admin!
          status: "active",
          twoFactorEnabled: true,
          twoFactorSecret: encryptSecret(saSecret),
          twoFactorEnrolledAt: new Date(),
        },
      });

      // Normal user hitting /admin/auth/me -> 403 + low severity unauthorized_admin_attempt
      await request(app)
        .get("/api/v1/admin/auth/me")
        .set("Authorization", `Bearer ${bob.accessToken}`)
        .expect(403);

      const unauthEv = await SecurityEvent.findOne({ type: "unauthorized_admin_attempt" }).lean();
      assert.ok(unauthEv);
      assert.equal(unauthEv.severity, "low");

      // Trigger 4 more matching unauthorized attempts -> deduplicate + escalate to high
      for (let i = 0; i < 4; i++) {
        await request(app)
          .get("/api/v1/admin/auth/me")
          .set("Authorization", `Bearer ${bob.accessToken}`)
          .expect(403);
      }
      const escalated = await SecurityEvent.find({ type: "unauthorized_admin_attempt" }).lean();
      assert.equal(escalated.length, 1);
      assert.equal(escalated[0].count, 5);
      assert.equal(escalated[0].severity, "high");
      assert.ok(escalated[0].firstSeen);
      assert.ok(escalated[0].lastSeen);

      // Failed admin login -> admin_login_failed
      await request(app)
        .post("/api/v1/admin/auth/login")
        .send({ email: "alice@test.com", password: "WrongPassword123!" })
        .expect(401);

      const failedLogin = await SecurityEvent.findOne({ type: "admin_login_failed" }).lean();
      assert.ok(failedLogin);
      assert.equal(failedLogin.label, "Admin Login Failed");

      // Super Admin login + failed 2FA + valid 2FA
      const step1 = await request(app)
        .post("/api/v1/admin/auth/login")
        .send({ email: "alice@test.com", password: TEST_PASSWORD })
        .expect(200);

      await request(app)
        .post("/api/v1/admin/auth/verify-2fa")
        .send({ challengeToken: step1.body.data.challengeToken, code: "000000" })
        .expect(401);

      const bad2fa = await SecurityEvent.findOne({ type: "admin_2fa_failed" }).lean();
      assert.ok(bad2fa);
      assert.equal(bad2fa.label, "Admin 2FA Failed");

      const code = speakeasy.authenticator.generate(saSecret);
      const step2 = await request(app)
        .post("/api/v1/admin/auth/verify-2fa")
        .set("User-Agent", "Mozilla/5.0 (X11; Linux x86_64) Chrome/120.0.0.0")
        .send({ challengeToken: step1.body.data.challengeToken, code })
        .expect(200);
      const superAdminToken = step2.body.data.token.accessToken;

      const successLogin = await SecurityEvent.findOne({ type: "admin_login_success" }).lean();
      assert.ok(successLogin);
      assert.equal(successLogin.severity, "info");
      assert.deepEqual(successLogin.details.adminRoles, ["super_admin"]);
      assert.ok(successLogin.ip, "Expected non-null IP on successful 2FA admin login");
      assert.ok(successLogin.userAgentSummary);

      // Unauthorized export by active normal user -> 403
      await request(app)
        .get("/api/v1/admin/security/export?format=json")
        .set("Authorization", `Bearer ${bob.accessToken}`)
        .expect(403);

      // Revoke bob's session -> session_revoked + revokedAt set
      const bobSession = await Session.findOne({ userId: bob.user._id, revoked: false }).lean();
      assert.ok(bobSession);
      await request(app)
        .post(`/api/v1/admin/sessions/${bobSession._id}/revoke`)
        .set("Authorization", `Bearer ${superAdminToken}`)
        .send({ reason: "Security audit test" })
        .expect(200);

      const revokedEv = await SecurityEvent.findOne({ type: "session_revoked" }).lean();
      assert.ok(revokedEv);

      // Summary API (24h & 7d)
      const sumRes = await request(app)
        .get("/api/v1/admin/security/summary?period=24h")
        .set("Authorization", `Bearer ${superAdminToken}`)
        .expect(200);
      assert.equal(sumRes.body.data.period, "24h");
      assert.ok(sumRes.body.data.securityEvents >= 4);
      assert.ok(sumRes.body.data.highCriticalEvents >= 1);
      assert.equal(sumRes.body.data.adminTwoFactor.totalActiveAdmins, 1);
      assert.equal(sumRes.body.data.adminTwoFactor.without2faCount, 0);
      assert.ok(sumRes.body.data.revokedSessions >= 1);
      assert.equal(sumRes.body.data.requireAdmin2FA, true);

      // Events API validation & filters
      await request(app)
        .get("/api/v1/admin/security/events?limit=500")
        .set("Authorization", `Bearer ${superAdminToken}`)
        .expect(400);

      await request(app)
        .get("/api/v1/admin/security/events?from=not-a-date")
        .set("Authorization", `Bearer ${superAdminToken}`)
        .expect(400);

      const eventsRes = await request(app)
        .get("/api/v1/admin/security/events?severity=high&limit=10")
        .set("Authorization", `Bearer ${superAdminToken}`)
        .expect(200);
      assert.ok(eventsRes.body.data.items.length >= 1);

      // Append-only: no PUT/PATCH/DELETE on security events
      await request(app)
        .delete(`/api/v1/admin/security/events/${eventsRes.body.data.items[0].id}`)
        .set("Authorization", `Bearer ${superAdminToken}`)
        .expect(404);

      // Export CSV (authorized) & formula injection protection
      await recordSecurityEvent({
        type: "admin_login_failed",
        email: "=cmd|'/C calc'!A0@evil.com",
        ip: "127.0.0.1",
      });
      const csvRes = await request(app)
        .get("/api/v1/admin/security/export?format=csv&redactPii=false")
        .set("Authorization", `Bearer ${superAdminToken}`)
        .expect(200);
      assert.ok(csvRes.text.includes("'=cmd|"));

      const exportAudit = await AdminAuditLog.findOne({ action: "security.events.exported" }).lean();
      assert.ok(exportAudit);

      // Revoked session token -> 401 on export
      await request(app)
        .get("/api/v1/admin/security/export?format=json")
        .set("Authorization", `Bearer ${bob.accessToken}`)
        .expect(401);

      // Socket.IO /admin security channel: bob rejected
      const bobSock = await new Promise((resolve) => {
        const s = ioClient(`http://127.0.0.1:${port}/admin`, {
          transports: ["polling"],
          auth: { token: bob.accessToken },
          reconnection: false,
        });
        s.on("connect", () => {
          s.close();
          resolve({ rejected: false });
        });
        s.on("connect_error", () => {
          s.close();
          resolve({ rejected: true });
        });
      });
      assert.equal(bobSock.rejected, true);
    } finally {
      try {
        alice?.socket?.disconnect?.();
        bob?.socket?.disconnect?.();
      } catch {}
      await teardownTestEnvironment();
    }
  });
});
