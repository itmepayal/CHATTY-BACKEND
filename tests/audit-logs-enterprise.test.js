import { test } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import speakeasy from "otplib";
import { io as ioClient } from "socket.io-client";
import { setupTestEnvironment, teardownTestEnvironment } from "./test-env.js";
import { createAndLoginUsers, TEST_PASSWORD } from "./auth-helper.js";
import { encryptSecret } from "../src/modules/auth/helpers/totp.js";
import User from "../src/modules/users/models/users.model.js";
import AdminAuditLog from "../src/modules/admin/audit/models/admin-audit-log.model.js";
import {
  recordAuditLog,
  sanitizeAuditMetadata,
} from "../src/modules/admin/audit/services/admin-audit.service.js";

test("Audit Logs Enterprise Suite", async (t) => {
  await t.test("1. unit: sanitizeAuditMetadata redacts secrets, JWTs, and MongoDB URIs", () => {
    const clean = sanitizeAuditMetadata({
      password: "p1",
      authorization: "Bearer xyz",
      nested: {
        jwt: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpZCI6IjEifQ.sig",
        uri: "mongodb+srv://admin:pass@cluster.mongodb.net/chatty",
        safeField: "ok",
      },
    });
    assert.equal(clean.password, "[REDACTED]");
    assert.equal(clean.authorization, "[REDACTED]");
    assert.equal(clean.nested.jwt, "[REDACTED]");
    assert.equal(clean.nested.uri, "[REDACTED]");
    assert.equal(clean.nested.safeField, "ok");
  });

  await t.test("2. integration: audit recording, idempotency, append-only, search, dynamic filters, 65-row pagination, export, and socket isolation", async () => {
    const { app, port } = await setupTestEnvironment();
    let alice = null;
    let bob = null;

    try {
      ({ alice, bob } = await createAndLoginUsers(app, port));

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

      // Failed login -> admin.login_failed with status=failure
      await request(app)
        .post("/api/v1/admin/auth/login")
        .send({ email: "alice@test.com", password: "WrongPassword123!" })
        .expect(401);

      const failedRow = await AdminAuditLog.findOne({ action: "admin.login_failed" }).lean();
      assert.ok(failedRow);
      assert.equal(failedRow.status, "failure");

      // Successful 2FA login -> admin.login_2fa recorded EXACTLY ONCE (no duplicate!)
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

      const login2faRows = await AdminAuditLog.find({ action: "admin.login_2fa" }).lean();
      assert.equal(login2faRows.length, 1);
      assert.equal(login2faRows[0].actorRole, "super_admin");
      assert.equal(login2faRows[0].status, "success");

      // System-generated event & idempotency protection
      const sys1 = await recordAuditLog({
        actorLabel: "system",
        action: "settings.scheduled_reopen",
        targetType: "settings",
        targetId: "global",
        idempotencyKey: "idem-key-1",
      });
      const sys2 = await recordAuditLog({
        actorLabel: "system",
        action: "settings.scheduled_reopen",
        targetType: "settings",
        targetId: "global",
        idempotencyKey: "idem-key-1",
      });
      assert.equal(String(sys1._id), String(sys2._id));
      assert.equal(sys1.actorRole, "system");

      // Append-only enforcement at model level
      await assert.rejects(() =>
        AdminAuditLog.updateOne({ _id: sys1._id }, { $set: { action: "tampered" } }),
      );
      await assert.rejects(() => AdminAuditLog.deleteOne({ _id: sys1._id }));

      // Unauthorized access -> 403
      await request(app)
        .get("/api/v1/admin/audit-logs")
        .set("Authorization", `Bearer ${bob.accessToken}`)
        .expect(403);

      // Clear audit logs and insert 65 records with identical timestamp to test stable pagination (25/page)
      const sameTime = new Date("2026-11-29T12:00:00.000Z");
      await AdminAuditLog.collection.deleteMany({});
      const docs = Array.from({ length: 65 }, (_, i) => ({
        actorId: alice.user._id,
        actorEmail: i === 0 ? "special.actor+test@chatty.io" : "alice@test.com",
        actorRole: "super_admin",
        action: i % 2 === 0 ? "user.update" : "group.archive",
        targetType: i % 2 === 0 ? "user" : "group",
        targetId: `target-${String(i + 1).padStart(3, "0")}`,
        reason: `Reason ${i + 1}`,
        metadata: {},
        ip: "127.0.0.1",
        status: i === 64 ? "denied" : "success",
        createdAt: sameTime,
      }));
      await AdminAuditLog.collection.insertMany(docs);

      const p1 = await request(app)
        .get("/api/v1/admin/audit-logs?page=1&limit=25")
        .set("Authorization", `Bearer ${superAdminToken}`)
        .expect(200);
      const p2 = await request(app)
        .get("/api/v1/admin/audit-logs?page=2&limit=25")
        .set("Authorization", `Bearer ${superAdminToken}`)
        .expect(200);
      const p3 = await request(app)
        .get("/api/v1/admin/audit-logs?page=3&limit=25")
        .set("Authorization", `Bearer ${superAdminToken}`)
        .expect(200);

      assert.equal(p1.body.data.pagination.total, 65);
      assert.equal(p1.body.data.pagination.totalPages, 3);
      assert.equal(p1.body.data.items.length, 25);
      assert.equal(p2.body.data.items.length, 25);
      assert.equal(p3.body.data.items.length, 15);

      const allIds = new Set([
        ...p1.body.data.items.map((x) => x.id),
        ...p2.body.data.items.map((x) => x.id),
        ...p3.body.data.items.map((x) => x.id),
      ]);
      assert.equal(allIds.size, 65, "Expected zero duplicate or missing records across pages");
      assert.ok(p1.body.data.availableTargetTypes.includes("group"));
      assert.ok(p1.body.data.availableActions.includes("group.archive"));

      // Search with special regex characters & combined filters
      const searchRes = await request(app)
        .get("/api/v1/admin/audit-logs?search=special.actor%2Btest&action=user.update&targetType=user")
        .set("Authorization", `Bearer ${superAdminToken}`)
        .expect(200);
      assert.equal(searchRes.body.data.items.length, 1);

      // Status=denied filter
      const deniedRes = await request(app)
        .get("/api/v1/admin/audit-logs?status=denied")
        .set("Authorization", `Bearer ${superAdminToken}`)
        .expect(200);
      assert.equal(deniedRes.body.data.items.length, 1);

      // Validation rejects limit > 100 and invalid dates
      await request(app)
        .get("/api/v1/admin/audit-logs?limit=500")
        .set("Authorization", `Bearer ${superAdminToken}`)
        .expect(400);

      // Export CSV
      const exportRes = await request(app)
        .get("/api/v1/admin/audit-logs/export?format=csv&redactPii=true")
        .set("Authorization", `Bearer ${superAdminToken}`)
        .expect(200);
      assert.ok(exportRes.text.includes("action,targetType"));

      // Socket.IO /admin rejects unauthorized bob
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
