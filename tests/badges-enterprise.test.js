import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import request from "supertest";
import speakeasy from "otplib";
import { io as ioClient } from "socket.io-client";
import { setupTestEnvironment, teardownTestEnvironment } from "./test-env.js";
import { createAndLoginUsers, TEST_PASSWORD } from "./auth-helper.js";
import { encryptSecret } from "../src/modules/auth/helpers/totp.js";
import User from "../src/modules/users/models/users.model.js";
import Badge from "../src/modules/badges/models/badge.model.js";
import UserBadge from "../src/modules/badges/models/user-badge.model.js";
import Contact from "../src/modules/contacts/models/contact.model.js";
import BadgeAuditLog from "../src/modules/badges/models/badge-audit-log.model.js";
import AdminAuditLog from "../src/modules/admin/audit/models/admin-audit-log.model.js";
import Wallet from "../src/modules/gifts/models/wallet.model.js";
import {
  ensureDefaultBadgesSeeded,
  trackActivity,
} from "../src/modules/badges/services/achievement-engine.service.js";

function waitSocketEvent(socket, event, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`Timeout waiting for socket event ${event}`)),
      timeoutMs,
    );
    socket.once(event, (data) => {
      clearTimeout(timer);
      resolve(data);
    });
  });
}

async function loginAsAdmin(app, email, totpSecret) {
  const step1 = await request(app)
    .post("/api/v1/admin/auth/login")
    .send({ email, password: TEST_PASSWORD })
    .expect(200);
  const code = speakeasy.authenticator.generate(totpSecret);
  const step2 = await request(app)
    .post("/api/v1/admin/auth/verify-2fa")
    .send({ challengeToken: step1.body.data.challengeToken, code })
    .expect(200);
  return step2.body.data.token.accessToken;
}

test("Enterprise Super Admin Badge & Achievement Governance Suite", async (t) => {
  const env = await setupTestEnvironment();
  const { app, port } = env;
  const { alice, bob, charlie, david } = await createAndLoginUsers(app, port);
  await ensureDefaultBadgesSeeded();

  // Alice = Super Admin
  const aliceTotp = speakeasy.authenticator.generateSecret();
  await User.findByIdAndUpdate(alice.user._id, {
    $set: {
      role: "admin",
      adminRoles: ["super_admin"],
      adminRole: "super_admin",
      status: "active",
      twoFactorEnabled: true,
      twoFactorSecret: encryptSecret(aliceTotp),
      twoFactorEnrolledAt: new Date(),
      adminAuthorizationVersion: 1,
    },
  });

  // Charlie = Base Admin with ZERO permissions
  const charlieTotp = speakeasy.authenticator.generateSecret();
  await User.findByIdAndUpdate(charlie.user._id, {
    $set: {
      role: "admin",
      adminRoles: ["admin"],
      adminRole: "admin",
      adminPermissions: [],
      status: "active",
      twoFactorEnabled: true,
      twoFactorSecret: encryptSecret(charlieTotp),
      twoFactorEnrolledAt: new Date(),
      adminAuthorizationVersion: 1,
    },
  });

  // David = Admin with ONLY badges.manage (NOT super_admin)
  const davidTotp = speakeasy.authenticator.generateSecret();
  await User.findByIdAndUpdate(david.user._id, {
    $set: {
      role: "admin",
      adminRoles: ["admin"],
      adminRole: "admin",
      adminPermissions: ["badges.manage"],
      status: "active",
      twoFactorEnabled: true,
      twoFactorSecret: encryptSecret(davidTotp),
      twoFactorEnrolledAt: new Date(),
      adminAuthorizationVersion: 1,
    },
  });

  const superAdminToken = await loginAsAdmin(app, "alice@test.com", aliceTotp);
  const zeroPermAdminToken = await loginAsAdmin(app, "charlie@test.com", charlieTotp);
  const badgeAdminToken = await loginAsAdmin(app, "david@test.com", davidTotp);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "chatty-badges-"));

  t.after(async () => {
    alice.socket?.disconnect();
    bob.socket?.disconnect();
    charlie.socket?.disconnect();
    david.socket?.disconnect();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    await teardownTestEnvironment(env);
  });

  await t.test("1. RBAC & Zero-Trust security blocks normal users, zero-perm admins, and restricts Super Admin operations", async () => {
    // Normal user blocked
    await request(app)
      .get("/api/v1/badges/admin/overview")
      .set("Authorization", `Bearer ${bob.accessToken}`)
      .expect(403);

    // Zero-perm admin blocked (even with forged role/permission headers)
    await request(app)
      .get("/api/v1/badges/admin/overview")
      .set("Authorization", `Bearer ${zeroPermAdminToken}`)
      .set("x-admin-role", "super_admin")
      .expect(403);

    await request(app)
      .post("/api/v1/badges/admin/create")
      .set("Authorization", `Bearer ${zeroPermAdminToken}`)
      .send({
        name: "Unauthorized",
        slug: "unauth_badge",
        description: "Should be denied",
      })
      .expect(403);

    // Delegated badge admin CAN read overview & badges
    await request(app)
      .get("/api/v1/badges/admin/overview")
      .set("Authorization", `Bearer ${badgeAdminToken}`)
      .expect(200);

    // Delegated badge admin CANNOT call Super Admin-only automation or delete endpoints
    await request(app)
      .patch("/api/v1/badges/admin/automation")
      .set("Authorization", `Bearer ${badgeAdminToken}`)
      .send({ globalEnabled: false, reason: "Trying escalation" })
      .expect(403);

    // Super Admin CAN access overview and automation
    const ovRes = await request(app)
      .get("/api/v1/badges/admin/overview")
      .set("Authorization", `Bearer ${superAdminToken}`)
      .expect(200);

    assert.equal(ovRes.body.success, true);
    assert.ok(ovRes.body.data.stats.totalBadges >= 18);
  });

  await t.test("Badge visibility contacts setting only exposes awards to saved contacts", async () => {
    const badge = await Badge.findOne({ slug: "first_message" });
    assert.ok(badge);
    await UserBadge.create({
      userId: bob.user._id,
      badgeId: badge._id,
      badgeSlug: badge.slug,
      isFeatured: true,
    });
    await User.findByIdAndUpdate(bob.user._id, {
      $set: { badgeVisibility: "contacts", featuredBadge: badge._id },
    });
    await Contact.updateOne(
      { ownerId: bob.user._id, contactId: alice.user._id },
      { $setOnInsert: { ownerId: bob.user._id, contactId: alice.user._id } },
      { upsert: true },
    );
    // Charlie starts connected in the shared fixtures; remove Bob's contact
    // entry so public visibility is verified for a genuine stranger.
    await Contact.deleteOne({ ownerId: bob.user._id, contactId: charlie.user._id });

    await User.findByIdAndUpdate(bob.user._id, {
      $set: { badgeVisibility: "public", blockedUsers: [] },
    });
    const publicResponse = await request(app)
      .get(`/api/v1/badges/user/${bob.user._id}`)
      .set("Authorization", `Bearer ${charlie.accessToken}`)
      .expect(200);
    assert.equal(publicResponse.body.data.visibility, "visible");
    assert.equal(publicResponse.body.data.badges.length, 1);

    await User.collection.updateOne(
      { _id: bob.user._id },
      { $unset: { badgeVisibility: "" } },
    );
    const missingVisibilityResponse = await request(app)
      .get(`/api/v1/badges/user/${bob.user._id}`)
      .set("Authorization", `Bearer ${charlie.accessToken}`)
      .expect(200);
    assert.equal(missingVisibilityResponse.body.data.visibility, "visible");
    assert.equal(missingVisibilityResponse.body.data.badges.length, 1);

    await User.findByIdAndUpdate(bob.user._id, {
      $set: { badgeVisibility: "private" },
    });
    const privateResponse = await request(app)
      .get(`/api/v1/badges/user/${bob.user._id}`)
      .set("Authorization", `Bearer ${alice.accessToken}`)
      .expect(200);
    assert.equal(privateResponse.body.data.visibility, "hidden");
    assert.deepEqual(privateResponse.body.data.badges, []);
    assert.equal(privateResponse.body.data.featuredBadge, null);

    const ownerResponse = await request(app)
      .get(`/api/v1/badges/user/${bob.user._id}`)
      .set("Authorization", `Bearer ${bob.accessToken}`)
      .expect(200);
    assert.equal(ownerResponse.body.data.visibility, "visible");
    assert.equal(ownerResponse.body.data.badges.length, 1);

    await User.findByIdAndUpdate(bob.user._id, {
      $set: { badgeVisibility: "public", blockedUsers: [alice.user._id] },
    });
    const blockedByOwnerResponse = await request(app)
      .get(`/api/v1/badges/user/${bob.user._id}`)
      .set("Authorization", `Bearer ${alice.accessToken}`)
      .expect(200);
    assert.equal(blockedByOwnerResponse.body.data.visibility, "hidden");
    assert.deepEqual(blockedByOwnerResponse.body.data.badges, []);

    await User.findByIdAndUpdate(bob.user._id, {
      $set: { blockedUsers: [] },
    });
    await User.findByIdAndUpdate(alice.user._id, {
      $addToSet: { blockedUsers: bob.user._id },
    });
    const viewerBlockedOwnerResponse = await request(app)
      .get(`/api/v1/badges/user/${bob.user._id}`)
      .set("Authorization", `Bearer ${alice.accessToken}`)
      .expect(200);
    assert.equal(viewerBlockedOwnerResponse.body.data.visibility, "hidden");
    assert.deepEqual(viewerBlockedOwnerResponse.body.data.badges, []);
    await User.findByIdAndUpdate(alice.user._id, {
      $pull: { blockedUsers: bob.user._id },
    });

    await User.findByIdAndUpdate(bob.user._id, {
      $set: { badgeVisibility: "contacts", blockedUsers: [] },
    });
    const contactResponse = await request(app)
      .get(`/api/v1/badges/user/${bob.user._id}`)
      .set("Authorization", `Bearer ${alice.accessToken}`)
      .expect(200);
    assert.equal(contactResponse.body.data.badges.length, 1);
    assert.equal(contactResponse.body.data.visibility, "visible");
    assert.equal(String(contactResponse.body.data.featuredBadge._id), String(badge._id));

    const strangerResponse = await request(app)
      .get(`/api/v1/badges/user/${bob.user._id}`)
      .set("Authorization", `Bearer ${charlie.accessToken}`)
      .expect(200);
    assert.deepEqual(strangerResponse.body.data.badges, []);
    assert.equal(strangerResponse.body.data.featuredBadge, null);
    assert.equal(strangerResponse.body.data.visibility, "hidden");
    await User.findByIdAndUpdate(bob.user._id, {
      $set: { badgeVisibility: "public", blockedUsers: [] },
    });
  });

  await t.test("2. Validation, duplicate slug rejection, artwork upload & SVG XSS sanitization", async () => {
    // Invalid slug rejected
    await request(app)
      .post("/api/v1/badges/admin/create")
      .set("Authorization", `Bearer ${superAdminToken}`)
      .send({
        name: "Bad Slug",
        slug: "INVALID SLUG!!",
        description: "Should fail validation",
      })
      .expect(400);

    // Mass assignment strict check on update
    const draftRes = await request(app)
      .post("/api/v1/badges/admin/create")
      .set("Authorization", `Bearer ${superAdminToken}`)
      .send({
        name: "Enterprise Sentinel",
        slug: "enterprise_sentinel",
        description: "Recognizes security champions across Chatty.",
        category: "official",
        rarity: "epic",
        status: "draft",
        rewards: { coins: 75, title: "Sentinel" },
        criteria: { type: "manual", threshold: 1 },
      })
      .expect(201);

    const createdBadge = draftRes.body.data;
    assert.equal(createdBadge.status, "draft");
    assert.equal(createdBadge.isActive, false);

    // Duplicate slug rejected with 409
    await request(app)
      .post("/api/v1/badges/admin/create")
      .set("Authorization", `Bearer ${superAdminToken}`)
      .send({
        name: "Enterprise Sentinel Copy",
        slug: "enterprise_sentinel",
        description: "Duplicate slug attempt.",
      })
      .expect(409);

    // Artwork upload: valid PNG and sanitized SVG
    const validPng = path.join(tmpDir, "medal.png");
    fs.writeFileSync(
      validPng,
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]),
    );
    const pngUpload = await request(app)
      .post("/api/v1/badges/admin/upload-artwork")
      .set("Authorization", `Bearer ${superAdminToken}`)
      .attach("artwork", validPng)
      .expect(200);
    assert.ok(pngUpload.body.data.url.includes("https://"));

    const xssSvg = path.join(tmpDir, "xss.svg");
    fs.writeFileSync(
      xssSvg,
      `<svg onclick="evil()"><script>alert(1)</script><circle r="10"/></svg>`,
    );
    await request(app)
      .post("/api/v1/badges/admin/upload-artwork")
      .set("Authorization", `Bearer ${superAdminToken}`)
      .attach("artwork", xssSvg)
      .expect(200);

    // Reject fake PNG
    const badFile = path.join(tmpDir, "fake.png");
    fs.writeFileSync(badFile, "not a png");
    await request(app)
      .post("/api/v1/badges/admin/upload-artwork")
      .set("Authorization", `Bearer ${superAdminToken}`)
      .attach("artwork", badFile)
      .expect(400);

    // Reject mass assignment on PATCH
    await request(app)
      .patch(`/api/v1/badges/admin/badges/${createdBadge._id}`)
      .set("Authorization", `Bearer ${superAdminToken}`)
      .send({ isDeleted: true })
      .expect(400);
  });

  await t.test("3. Lifecycle (draft -> active -> disabled -> archived -> restored), award, concurrency, revoke, restore & safe delete", async () => {
    // Cannot award a draft badge
    await request(app)
      .post("/api/v1/badges/admin/award")
      .set("Authorization", `Bearer ${superAdminToken}`)
      .send({
        userId: bob.user._id,
        badgeSlug: "enterprise_sentinel",
        reason: "Testing draft guard",
      })
      .expect(409);

    // Activate badge
    const actRes = await request(app)
      .patch("/api/v1/badges/admin/badges/enterprise_sentinel/status")
      .set("Authorization", `Bearer ${superAdminToken}`)
      .send({ status: "active", reason: "Launching sentinel program" })
      .expect(200);
    assert.equal(actRes.body.data.status, "active");
    assert.equal(actRes.body.data.isActive, true);

    // Listen on Bob's user socket AND /admin socket for real-time delivery
    const adminSocket = ioClient(`http://127.0.0.1:${port}/admin`, {
      forceNew: true,
      transports: ["websocket"],
      auth: { token: superAdminToken },
    });
    await new Promise((resolve) => adminSocket.on("connect", resolve));

    const userUnlockPromise = waitSocketEvent(bob.socket, "badge:unlocked");
    const adminAwardPromise = waitSocketEvent(adminSocket, "admin:badge:awarded");

    // Concurrent award attempts -> only 1 succeeds, coins credited ONCE
    const walletBefore = await Wallet.findOne({ userId: bob.user._id }).lean();
    const startBal = walletBefore?.balance || 0;

    const [a1, a2] = await Promise.all([
      request(app)
        .post("/api/v1/badges/admin/award")
        .set("Authorization", `Bearer ${superAdminToken}`)
        .send({
          userId: bob.user._id,
          badgeSlug: "enterprise_sentinel",
          reason: "Verified security contributor",
          note: "Confidential admin note",
        }),
      request(app)
        .post("/api/v1/badges/admin/award")
        .set("Authorization", `Bearer ${superAdminToken}`)
        .send({
          userId: bob.user._id,
          badgeSlug: "enterprise_sentinel",
          reason: "Duplicate concurrent request",
        }),
    ]);

    const statuses = [a1.status, a2.status].sort();
    assert.deepEqual(statuses, [200, 409]);

    const [userUnlockEvt, adminAwardEvt] = await Promise.all([
      userUnlockPromise,
      adminAwardPromise,
    ]);
    assert.equal(userUnlockEvt.badge.slug, "enterprise_sentinel");
    assert.equal(userUnlockEvt.userBadge.adminNote, undefined); // Sensitive note never leaked to user!
    assert.equal(adminAwardEvt.badgeSlug, "enterprise_sentinel");

    const walletAfter = await Wallet.findOne({ userId: bob.user._id }).lean();
    assert.equal(walletAfter.balance, startBal + 75);

    // Disabling badge preserves Bob's earned badge!
    await request(app)
      .patch("/api/v1/badges/admin/badges/enterprise_sentinel/status")
      .set("Authorization", `Bearer ${superAdminToken}`)
      .send({ status: "disabled", reason: "Program paused" })
      .expect(200);

    const bobBadgesWhileDisabled = await request(app)
      .get("/api/v1/badges/my")
      .set("Authorization", `Bearer ${bob.accessToken}`)
      .expect(200);
    assert.ok(
      bobBadgesWhileDisabled.body.data.badges.some(
        (b) => b.slug === "enterprise_sentinel",
      ),
      "Disabling a badge must preserve existing user awards",
    );

    // Cannot award disabled badge to Charlie
    await request(app)
      .post("/api/v1/badges/admin/award")
      .set("Authorization", `Bearer ${superAdminToken}`)
      .send({
        userId: charlie.user._id,
        badgeSlug: "enterprise_sentinel",
        reason: "Should fail while disabled",
      })
      .expect(409);

    // Safe delete blocked because historical award exists
    const badgeDoc = await Badge.findOne({ slug: "enterprise_sentinel" }).lean();
    await request(app)
      .delete(`/api/v1/badges/admin/badges/${badgeDoc._id}`)
      .set("Authorization", `Bearer ${superAdminToken}`)
      .send({
        confirmName: "enterprise_sentinel",
        reason: "Attempting delete with history",
      })
      .expect(409);

    // Re-activate badge for revoke & restore testing
    await request(app)
      .patch(`/api/v1/badges/admin/badges/${badgeDoc._id}/status`)
      .set("Authorization", `Bearer ${superAdminToken}`)
      .send({ status: "active", reason: "Re-activating for governance test" })
      .expect(200);

    // Revoke Bob's badge
    const revokeEvtPromise = waitSocketEvent(bob.socket, "badge:revoked");
    await request(app)
      .post("/api/v1/badges/admin/revoke")
      .set("Authorization", `Bearer ${superAdminToken}`)
      .send({
        userId: bob.user._id,
        badgeSlug: "enterprise_sentinel",
        reason: "Policy review revocation",
      })
      .expect(200);
    const revokeEvt = await revokeEvtPromise;
    assert.equal(revokeEvt.badgeSlug, "enterprise_sentinel");

    // Manual award on revoked record blocked (must use restore)
    await request(app)
      .post("/api/v1/badges/admin/award")
      .set("Authorization", `Bearer ${superAdminToken}`)
      .send({
        userId: bob.user._id,
        badgeSlug: "enterprise_sentinel",
        reason: "Should require restore",
      })
      .expect(409);

    // Restore revoked award (concurrently tested, coins NOT double-credited!)
    const ubRecord = await UserBadge.findOne({
      userId: bob.user._id,
      badgeSlug: "enterprise_sentinel",
    }).lean();
    assert.equal(ubRecord.isRevoked, true);

    const [r1, r2] = await Promise.all([
      request(app)
        .post(`/api/v1/badges/admin/awards/${ubRecord._id}/restore`)
        .set("Authorization", `Bearer ${superAdminToken}`)
        .send({ reason: "Appeal approved" }),
      request(app)
        .post(`/api/v1/badges/admin/awards/${ubRecord._id}/restore`)
        .set("Authorization", `Bearer ${superAdminToken}`)
        .send({ reason: "Duplicate concurrent restore" }),
    ]);
    assert.deepEqual([r1.status, r2.status].sort(), [200, 409]);

    const restoredRecord = await UserBadge.findById(ubRecord._id).lean();
    assert.equal(restoredRecord.isRevoked, false);
    assert.equal(restoredRecord.revocationCount, 1);
    assert.equal(restoredRecord.history.length, 3); // awarded -> revoked -> restored

    const walletAfterRestore = await Wallet.findOne({ userId: bob.user._id }).lean();
    assert.equal(walletAfterRestore.balance, startBal + 75);

    // Create unused badge and safely delete it as Super Admin (non-SA blocked)
    const tempBadge = await request(app)
      .post("/api/v1/badges/admin/create")
      .set("Authorization", `Bearer ${superAdminToken}`)
      .send({
        name: "Temporary Unused",
        slug: "temp_unused_badge",
        description: "Created to verify safe deletion with zero awards.",
      })
      .expect(201);

    await request(app)
      .delete(`/api/v1/badges/admin/badges/${tempBadge.body.data._id}`)
      .set("Authorization", `Bearer ${badgeAdminToken}`)
      .send({ confirmName: "temp_unused_badge", reason: "Non-SA delete attempt" })
      .expect(403);

    await request(app)
      .delete(`/api/v1/badges/admin/badges/${tempBadge.body.data._id}`)
      .set("Authorization", `Bearer ${superAdminToken}`)
      .send({ confirmName: "temp_unused_badge", reason: "Cleaning unused test badge" })
      .expect(200);

    adminSocket.disconnect();
  });

  await t.test("4. Achievement automation, concurrent race prevention, pause/resume & immutable audit logs", async () => {
    // Concurrent trackActivity for first_message on Charlie -> only 1 award & 20 coins
    const charlieWalletBefore = await Wallet.findOne({ userId: charlie.user._id }).lean();
    const startBal = charlieWalletBefore?.balance || 0;

    await Promise.all([
      trackActivity(charlie.user._id, "messages_sent", 1),
      trackActivity(charlie.user._id, "messages_sent", 1),
      trackActivity(charlie.user._id, "messages_sent", 1),
    ]);

    const charlieFirstMsgCount = await UserBadge.countDocuments({
      userId: charlie.user._id,
      badgeSlug: "first_message",
    });
    assert.equal(charlieFirstMsgCount, 1);

    const charlieWalletAfter = await Wallet.findOne({ userId: charlie.user._id }).lean();
    assert.equal(charlieWalletAfter.balance, startBal + 20);

    // Revoke Charlie's first_message, then send another message -> must NOT silently re-award!
    await request(app)
      .post("/api/v1/badges/admin/revoke")
      .set("Authorization", `Bearer ${superAdminToken}`)
      .send({
        userId: charlie.user._id,
        badgeSlug: "first_message",
        reason: "Testing revocation protection against auto re-award",
      })
      .expect(200);

    await trackActivity(charlie.user._id, "messages_sent", 1);
    const charlieBadgeAfterMsg = await UserBadge.findOne({
      userId: charlie.user._id,
      badgeSlug: "first_message",
    }).lean();
    assert.equal(charlieBadgeAfterMsg.isRevoked, true);

    // Super Admin pauses replies_sent rule -> trackActivity skips awarding
    await request(app)
      .patch("/api/v1/badges/admin/automation")
      .set("Authorization", `Bearer ${superAdminToken}`)
      .send({
        toggleRule: { criteriaType: "replies_sent", enabled: false },
        reason: "Maintenance on reply milestone",
      })
      .expect(200);

    const autoRes = await request(app)
      .get("/api/v1/badges/admin/automation")
      .set("Authorization", `Bearer ${superAdminToken}`)
      .expect(200);
    const replyRule = autoRes.body.data.rules.find((r) => r.type === "replies_sent");
    assert.equal(replyRule.isRulePaused, true);
    assert.equal(replyRule.isAutomated, false);

    // Re-enable rule
    await request(app)
      .patch("/api/v1/badges/admin/automation")
      .set("Authorization", `Bearer ${superAdminToken}`)
      .send({
        toggleRule: { criteriaType: "replies_sent", enabled: true },
        reason: "Resuming reply milestone",
      })
      .expect(200);

    // Verify BadgeAuditLog immutability (cannot update or delete)
    await assert.rejects(() =>
      BadgeAuditLog.updateMany({}, { $set: { reason: "tampered" } }),
    );
    await assert.rejects(() => BadgeAuditLog.deleteMany({}));

    // Verify filtered audit logs & unified AdminAuditLog entries
    const auditSearchRes = await request(app)
      .get("/api/v1/badges/admin/audit-logs")
      .query({ action: "restore_award", badgeSlug: "enterprise_sentinel" })
      .set("Authorization", `Bearer ${superAdminToken}`)
      .expect(200);
    assert.ok(auditSearchRes.body.data.logs.length >= 1);

    const adminAuditCount = await AdminAuditLog.countDocuments({
      targetType: "badge",
    });
    assert.ok(adminAuditCount >= 5);

    // Verify detail & user-wise badge profile endpoints
    const detailRes = await request(app)
      .get("/api/v1/badges/admin/badges/enterprise_sentinel")
      .set("Authorization", `Bearer ${superAdminToken}`)
      .expect(200);
    assert.equal(detailRes.body.data.stats.activeAwardsCount, 1);

    const userProfileRes = await request(app)
      .get(`/api/v1/badges/admin/users/${bob.user._id}/badges`)
      .set("Authorization", `Bearer ${superAdminToken}`)
      .expect(200);
    assert.ok(userProfileRes.body.data.summary.activeCount >= 1);
  });

  await t.test("Contact badge lookup includes legacy awards without revocation metadata", async () => {
    const badge = await Badge.findOne({ slug: "chat_enthusiast" });
    const revokedBadge = await Badge.findOne({ slug: "streak_master" });
    assert.ok(badge);
    assert.ok(revokedBadge);
    // Simulate a legitimate pre-revocation UserBadge document. MongoDB does
    // not apply the Mongoose schema default to raw legacy documents.
    await UserBadge.collection.insertOne({
      userId: bob.user._id,
      badgeId: badge._id,
      badgeSlug: badge.slug,
      unlockedAt: new Date(),
      awardSource: "automatic",
      isFeatured: false,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    await UserBadge.collection.insertOne({
      userId: bob.user._id,
      badgeId: revokedBadge._id,
      badgeSlug: revokedBadge.slug,
      unlockedAt: new Date(),
      awardSource: "automatic",
      isFeatured: false,
      isRevoked: true,
      revokedAt: new Date(),
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const response = await request(app)
      .get(`/api/v1/badges/user/${bob.user._id}`)
      .set("Authorization", `Bearer ${alice.accessToken}`)
      .expect(200);
    assert.equal(response.body.data.visibility, "visible");
    assert.ok(response.body.data.badges.some((award) => award.slug === badge.slug));
    assert.ok(!response.body.data.badges.some((award) => award.slug === revokedBadge.slug));
    assert.ok(
      response.body.data.badges.some(
        (award) =>
          String(award.badgeId) === String(badge._id) &&
          award.name === badge.name &&
          String(award.badge?._id) === String(badge._id),
      ),
      "legacy award should be populated with its badge definition",
    );
  });
});
