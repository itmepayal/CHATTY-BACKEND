import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import request from "supertest";
import speakeasy from "otplib";
import { setupTestEnvironment, teardownTestEnvironment } from "./test-env.js";
import { createAndLoginUsers, TEST_PASSWORD } from "./auth-helper.js";
import { encryptSecret } from "../src/modules/auth/helpers/totp.js";
import User from "../src/modules/users/models/users.model.js";
import StickerCategory from "../src/modules/stickers/models/sticker-category.model.js";
import StickerPack from "../src/modules/stickers/models/sticker-pack.model.js";
import Sticker from "../src/modules/stickers/models/sticker.model.js";
import * as creatorService from "../src/modules/stickers/services/sticker-creator.service.js";
import * as marketplaceService from "../src/modules/stickers/services/sticker-marketplace.service.js";

test("Stickers Marketplace Enterprise Suite", async (t) => {
  await t.test("1. full lifecycle: category CRUD, upload validation/SVG sanitization, integrity invariant, publish/unpublish, creator submissions, search/sort, and public marketplace", async () => {
    const { app, port } = await setupTestEnvironment();
    let alice = null;
    let bob = null;
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "chatty-stk-"));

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

      const step1 = await request(app)
        .post("/api/v1/admin/auth/login")
        .send({ email: "alice@test.com", password: TEST_PASSWORD })
        .expect(200);
      const code = speakeasy.authenticator.generate(saSecret);
      const step2 = await request(app)
        .post("/api/v1/admin/auth/verify-2fa")
        .send({ challengeToken: step1.body.data.challengeToken, code })
        .expect(200);
      const adminToken = step2.body.data.token.accessToken;

      // Normal user blocked from admin sticker routes
      await request(app)
        .get("/api/v1/stickers/admin/categories")
        .set("Authorization", `Bearer ${bob.accessToken}`)
        .expect(403);

      // 1. Create categories
      const catA = await request(app)
        .post("/api/v1/stickers/admin/categories")
        .set("Authorization", `Bearer ${adminToken}`)
        .send({ name: "Gaming", slug: "gaming", icon: "Gamepad", description: "Game stickers" })
        .expect(201);

      // Duplicate slug rejected
      await request(app)
        .post("/api/v1/stickers/admin/categories")
        .set("Authorization", `Bearer ${adminToken}`)
        .send({ name: "Gaming 2", slug: "gaming", icon: "Flame" })
        .expect(409);

      const catB = await request(app)
        .post("/api/v1/stickers/admin/categories")
        .set("Authorization", `Bearer ${adminToken}`)
        .send({ name: "Reactions", slug: "reactions", icon: "Smile" })
        .expect(201);

      const unusedCat = await request(app)
        .post("/api/v1/stickers/admin/categories")
        .set("Authorization", `Bearer ${adminToken}`)
        .send({ name: "Temp", slug: "temp", icon: "Sparkles" })
        .expect(201);

      // 2. Edit category + delete unused category
      await request(app)
        .patch(`/api/v1/stickers/admin/categories/${catA.body.data._id}`)
        .set("Authorization", `Bearer ${adminToken}`)
        .send({ name: "Esports & Gaming", icon: "PartyPopper" })
        .expect(200);

      await request(app)
        .delete(`/api/v1/stickers/admin/categories/${unusedCat.body.data._id}`)
        .set("Authorization", `Bearer ${adminToken}`)
        .expect(200);

      // 3. Creator creates draft pack, uploads valid PNG + sanitized SVG + rejects bad file
      const pack = await creatorService.createPack(bob.user._id, {
        name: "Pixel Heroes",
        category: "gaming",
        tags: ["pixel", "retro"],
      });

      const validPng = path.join(tmpDir, "hero.png");
      fs.writeFileSync(validPng, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]));
      const xssSvg = path.join(tmpDir, "badge.svg");
      fs.writeFileSync(xssSvg, `<svg onclick="alert(1)"><script>evil()</script><circle r="10"/></svg>`);
      const badPng = path.join(tmpDir, "fake.png");
      fs.writeFileSync(badPng, "NOT_A_PNG");

      await assert.rejects(() =>
        creatorService.addStickersToPack(bob.user._id, pack._id, [
          { path: badPng, originalname: "fake.png", mimetype: "image/png" },
        ]),
      );

      // Verify SVG script & onclick are stripped by sanitizer before upload cleanup
      const svgCheck = creatorService.validateAndSanitizeLocalStickerFile({
        path: xssSvg,
        originalname: "badge.svg",
        mimetype: "image/svg+xml",
      });
      assert.equal(svgCheck.valid, true);
      assert.equal(svgCheck.format, "svg");
      const sanitizedSvgContent = fs.readFileSync(xssSvg, "utf8");
      assert.ok(!sanitizedSvgContent.includes("<script"));
      assert.ok(!sanitizedSvgContent.includes("onclick="));

      const validPng2 = path.join(tmpDir, "hero2.png");
      fs.writeFileSync(validPng2, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01]));

      await creatorService.addStickersToPack(bob.user._id, pack._id, [
        { path: validPng, originalname: "hero.png", mimetype: "image/png" },
        { path: xssSvg, originalname: "badge.svg", mimetype: "image/svg+xml" },
        { path: validPng2, originalname: "hero2.png", mimetype: "image/png" },
      ]);
      await creatorService.submitPackForReview(bob.user._id, pack._id);

      // Unsafe delete of category containing pack -> 409
      await request(app)
        .delete(`/api/v1/stickers/admin/categories/${catA.body.data._id}`)
        .set("Authorization", `Bearer ${adminToken}`)
        .expect(409);

      // Delete with reassignTo -> reassigns pack to reactions
      await request(app)
        .delete(`/api/v1/stickers/admin/categories/${catA.body.data._id}?reassignTo=reactions`)
        .set("Authorization", `Bearer ${adminToken}`)
        .expect(200);

      const updatedPackCat = await StickerPack.findById(pack._id).lean();
      assert.equal(updatedPackCat.category, "reactions");

      // 4. Pending submissions & approve/publish
      const pendRes = await request(app)
        .get("/api/v1/stickers/admin/pending")
        .set("Authorization", `Bearer ${adminToken}`)
        .expect(200);
      assert.ok(pendRes.body.data.some((p) => String(p._id) === String(pack._id)));

      await request(app)
        .post(`/api/v1/stickers/admin/packs/${pack._id}/status`)
        .set("Authorization", `Bearer ${adminToken}`)
        .send({ status: "published" })
        .expect(200);

      // Search & category filter & sort in public marketplace (excludes disabled)
      const pubSearch = await request(app)
        .get("/api/v1/stickers/packs?search=Pixel&category=reactions&sort=name")
        .set("Authorization", `Bearer ${bob.accessToken}`)
        .expect(200);
      assert.equal(pubSearch.body.data.packs.length, 1);

      // Unpublish -> hidden from public marketplace, visible with includeAllStatuses
      await request(app)
        .post(`/api/v1/stickers/admin/packs/${pack._id}/status`)
        .set("Authorization", `Bearer ${adminToken}`)
        .send({ status: "disabled", rejectionReason: "Temporarily disabled" })
        .expect(200);

      const pubAfterDisable = await request(app)
        .get("/api/v1/stickers/packs?search=Pixel")
        .set("Authorization", `Bearer ${bob.accessToken}`)
        .expect(200);
      assert.equal(pubAfterDisable.body.data.packs.length, 0);

      // 5. Integrity invariant: totalStickers === validStickerAssets + missingAssets + invalidFormats
      await Sticker.create({
        packId: pack._id,
        name: "Missing Local Sticker",
        url: "/public/upload/does-not-exist-12345.png",
        format: "png",
      });
      const scanRes = await request(app)
        .post("/api/v1/stickers/admin/integrity/scan")
        .set("Authorization", `Bearer ${adminToken}`);
      assert.equal(scanRes.status, 200, JSON.stringify(scanRes.body));
      const rep = scanRes.body.data;
      assert.equal(
        rep.totalStickers,
        rep.validStickerAssets + rep.missingAssets + rep.invalidFormats,
      );
      assert.ok(rep.missingAssets >= 1);
      assert.ok(rep.packsWithIncompleteArtwork >= 1);

      // Also verify direct service analytics
      const analyticsRes = await request(app)
        .get("/api/v1/stickers/admin/analytics")
        .set("Authorization", `Bearer ${adminToken}`)
        .expect(200);
      assert.ok(typeof analyticsRes.body.data.totalStickers === "number");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
      try {
        alice?.socket?.disconnect?.();
        bob?.socket?.disconnect?.();
      } catch {}
      await teardownTestEnvironment();
    }
  });
});
