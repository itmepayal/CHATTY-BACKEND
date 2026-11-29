import { test } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import speakeasy from "otplib";
import { io as ioClient } from "socket.io-client";
import { setupTestEnvironment, teardownTestEnvironment } from "./test-env.js";
import { createAndLoginUsers, TEST_PASSWORD } from "./auth-helper.js";
import { encryptSecret } from "../src/modules/auth/helpers/totp.js";
import User from "../src/modules/users/models/users.model.js";
import { ADMIN_ROLES } from "../src/modules/admin/rbac/roles.registry.js";
import { ALL_REGISTERED_PERMISSIONS } from "../src/modules/admin/rbac/permissions.registry.js";
import {
  authorizePermission,
  resolveEffectivePermissionsWithDetails,
  simulateRbacPolicy,
} from "../src/modules/admin/rbac/permission.service.js";
import jwt from "jsonwebtoken";
import { accessToken as accessTokenSecret } from "../src/modules/auth/constants/auth.constants.js";

test("RBAC Zero-Trust Engine, Zero-Count Fix, Simulator & Socket Enforcement", async (t) => {
  const env = await setupTestEnvironment();
  const { app, port } = env;
  const { alice, bob } = await createAndLoginUsers(app, port);

  t.after(async () => {
    alice.socket?.disconnect();
    bob.socket?.disconnect();
    await teardownTestEnvironment(env);
  });

  await t.test("1. authoritative engine enforces all 8 roles, 44 perms, zero-perm admin, explicit DENY, and Super Admin exclusivity", async () => {
    assert.equal(ADMIN_ROLES.length, 8);
    assert.equal(ALL_REGISTERED_PERMISSIONS.length, 44);

    // Base admin has 0 permissions
    const baseAdminAuth = await authorizePermission(
      { _id: alice.user._id, role: "admin", adminRoles: ["admin"], status: "active" },
      "users.read",
    );
    assert.equal(baseAdminAuth.allowed, false);

    // Multi-role union + missing grant + explicit DENY
    const modUserAdmin = {
      _id: alice.user._id,
      role: "admin",
      adminRoles: ["user_admin", "moderator"],
      adminPermissionDenials: ["users.read"],
      status: "active",
    };
    const deniedByOverride = await authorizePermission(modUserAdmin, "users.read");
    assert.equal(deniedByOverride.allowed, false);
    assert.equal(deniedByOverride.sourceType, "explicit_deny");

    const allowedByUserAdmin = await authorizePermission(modUserAdmin, "users.suspend");
    assert.equal(allowedByUserAdmin.allowed, true);
    assert.equal(allowedByUserAdmin.sourceType, "role_grant");

    const missingGrant = await authorizePermission(modUserAdmin, "users.delete");
    assert.equal(missingGrant.allowed, false);
    assert.equal(missingGrant.sourceType, "no_grant");

    // Super Admin cannot be stripped by adminPermissionDenials
    const superAdminResolved = await resolveEffectivePermissionsWithDetails({
      _id: alice.user._id,
      role: "admin",
      adminRoles: ["super_admin"],
      adminPermissionDenials: ["users.delete"],
      status: "active",
    });
    assert.equal(superAdminResolved.effectivePermissions.length, 44);

    // Simulator matches engine and flags Super Admin exclusivity
    const simInvalid = simulateRbacPolicy({
      roles: ["super_admin", "moderator"],
      permission: "users.read",
    });
    assert.equal(simInvalid.valid, false);
    assert.equal(simInvalid.status, "INVALID");

    const simDeny = simulateRbacPolicy({
      roles: ["user_admin", "moderator"],
      permission: "users.read",
      explicitDenies: ["users.read"],
    });
    assert.equal(simDeny.status, "DENIED");
    assert.equal(simDeny.selectedPermissionResult.deniedByOverride, true);

    const simAllow = simulateRbacPolicy({
      roles: ["user_admin", "moderator"],
      permission: "users.read",
    });
    assert.equal(simAllow.status, "ALLOWED");
    assert.deepEqual(simAllow.selectedPermissionResult.grantingRoles, ["user_admin"]);
  });

  await t.test("2. fixes zero-count statistics even for legacy role='super_admin' and gates /rbac/simulate + /admin socket", async () => {
    const saSecret = speakeasy.authenticator.generateSecret();
    await User.findByIdAndUpdate(alice.user._id, {
      $set: {
        role: "super_admin",
        adminRoles: [],
        adminRole: null,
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

    const matrixRes = await request(app)
      .get("/api/v1/admin/rbac/matrix")
      .set("Authorization", `Bearer ${superAdminToken}`)
      .expect(200);

    const { statistics, staff } = matrixRes.body.data;
    assert.equal(statistics.registeredRoles, 8);
    assert.equal(statistics.registeredPermissions, 44);
    assert.ok(statistics.activeAdministrators >= 1);
    assert.equal(statistics.superAdminCount, 1);
    assert.ok(statistics.privilegedStaff >= 1);
    assert.ok(staff.some((m) => String(m.id) === String(alice.user._id)));

    const simRes = await request(app)
      .post("/api/v1/admin/rbac/simulate")
      .set("Authorization", `Bearer ${superAdminToken}`)
      .send({ roles: ["user_admin", "moderator"], permission: "users.delete" })
      .expect(200);
    assert.equal(simRes.body.data.simulationOnly, true);
    assert.equal(simRes.body.data.status, "DENIED");

    // Socket.IO /admin rejects token missing sessionId when MFA is mandatory
    const noSessionToken = jwt.sign(
      { id: String(alice.user._id), tokenVersion: alice.user.tokenVersion || 0 },
      accessTokenSecret,
      { expiresIn: "5m" },
    );
    await assert.rejects(
      () =>
        new Promise((resolve, reject) => {
          const s = ioClient(`http://127.0.0.1:${port}/admin`, {
            auth: { token: noSessionToken },
            transports: ["websocket"],
          });
          s.on("connect", () => {
            s.disconnect();
            resolve("connected");
          });
          s.on("connect_error", (err) => {
            s.disconnect();
            reject(err);
          });
        }),
    );
  });
});
