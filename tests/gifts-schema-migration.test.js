import { test } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { setupTestEnvironment, teardownTestEnvironment } from "./test-env.js";

test("Gift Schema Reserved `isNew` Removal, Persistence & Idempotent Migration Suite", async (t) => {
  const capturedWarnings = [];
  const onWarning = (warning) => {
    capturedWarnings.push(`${warning.name}: ${warning.message}`);
  };
  process.on("warning", onWarning);

  const env = await setupTestEnvironment();
  const { default: Gift } = await import("../src/modules/gifts/models/gift.model.js");
  const giftCatalogService = await import(
    "../src/modules/gifts/services/gift-catalog.service.js"
  );
  const { migrateGiftIsNewField, verifyGiftIsNewMigration } = await import(
    "../scripts/migrate-gift-is-new.js"
  );

  // Give event loop a tick so any queued process warnings are delivered
  await new Promise((r) => setTimeout(r, 50));
  process.off("warning", onWarning);

  await t.test("Zero Mongoose reserved `isNew` schema warnings emitted", () => {
    const reservedWarnings = capturedWarnings.filter(
      (msg) => /isNew/i.test(msg) && /reserved/i.test(msg),
    );
    assert.deepEqual(reservedWarnings, []);
    assert.equal(Gift.schema.path("isNew"), undefined);
    assert.ok(Gift.schema.path("isNewArrival"));
  });

  await t.test(
    "Preserves Mongoose built-in document.isNew lifecycle while persisting isNewArrival",
    async () => {
      await Gift.deleteMany({});

      const unsavedGift = new Gift({
        name: "Sparkling Star",
        slug: "sparkling-star",
        category: "Love",
        coinPrice: 25,
        image: "/gifts/star.svg",
        isNewArrival: false,
      });

      // Built-in Mongoose Document#isNew must be true before first save
      assert.equal(unsavedGift.isNew, true);
      assert.equal(unsavedGift.isNewArrival, false);

      await unsavedGift.save();

      // Built-in Mongoose Document#isNew transitions to false after insert
      assert.equal(unsavedGift.isNew, false);
      assert.equal(unsavedGift.isNewArrival, false);

      const rawInDb = await Gift.collection.findOne({ _id: unsavedGift._id });
      assert.equal(rawInDb.isNewArrival, false);
      assert.equal("isNew" in rawInDb, false);
    },
  );

  await t.test(
    "createGift, updateGift, getGiftCatalog & getFeaturedGifts support isNewArrival and legacy aliases safely",
    async () => {
      const created = await giftCatalogService.createGift({
        name: "Aurora Blossom",
        category: "Romance",
        coinPrice: 75,
        image: "/gifts/aurora.svg",
        isNew: true,
      });

      assert.equal(created.isNewArrival, true);
      assert.equal(created.isNew, true);

      const createdRaw = await Gift.collection.findOne({
        _id: new mongoose.Types.ObjectId(created.id),
      });
      assert.equal(createdRaw.isNewArrival, true);
      assert.equal("isNew" in createdRaw, false);

      const updated = await giftCatalogService.updateGift(created.id, {
        isNew: false,
        description: "Updated safely",
      });
      assert.equal(updated.isNewArrival, false);
      assert.equal(updated.isNew, false);

      const reEnabled = await giftCatalogService.updateGift(created.id, {
        isNewArrival: true,
      });
      assert.equal(reEnabled.isNewArrival, true);

      const catalogNewArrival = await giftCatalogService.getGiftCatalog({
        isNewArrival: "true",
      });
      assert.equal(catalogNewArrival.items.some((g) => g.id === created.id), true);

      const catalogLegacyAlias = await giftCatalogService.getGiftCatalog({
        isNew: "true",
      });
      assert.equal(catalogLegacyAlias.items.some((g) => g.id === created.id), true);

      const featured = await giftCatalogService.getFeaturedGifts();
      assert.equal(featured.newArrivals.some((g) => g.id === created.id), true);
    },
  );

  await t.test(
    "Idempotent migration safely migrates legacy documents, resolves dual-field docs, and preserves existing values",
    async () => {
      await Gift.collection.deleteMany({});

      // Insert raw documents simulating all production states
      const legacyTrueRes = await Gift.collection.insertOne({
        name: "Legacy New True",
        slug: "legacy-new-true",
        category: "Classic",
        coinPrice: 10,
        image: "/gifts/legacy1.svg",
        isNew: true,
        isActive: true,
      });

      const legacyFalseRes = await Gift.collection.insertOne({
        name: "Legacy New False",
        slug: "legacy-new-false",
        category: "Classic",
        coinPrice: 20,
        image: "/gifts/legacy2.svg",
        isNew: false,
        isActive: true,
      });

      // Simulate doc having BOTH old and new keys (must keep isNewArrival=false)
      const dualRes = await Gift.collection.insertOne({
        name: "Dual Field Gift",
        slug: "dual-field-gift",
        category: "Classic",
        coinPrice: 30,
        image: "/gifts/dual.svg",
        isNew: true,
        isNewArrival: false,
        isActive: true,
      });

      // Legacy queries must still surface legacyTrueRes before migration runs
      const preMigFeatured = await giftCatalogService.getFeaturedGifts();
      assert.equal(
        preMigFeatured.newArrivals.some(
          (g) => g.id === String(legacyTrueRes.insertedId),
        ),
        true,
      );

      // Dry-run mutates zero records
      const dryRunResult = await migrateGiftIsNewField({ dryRun: true });
      assert.equal(dryRunResult.mode, "dry-run");
      assert.equal(dryRunResult.scanned, 3);
      assert.equal(dryRunResult.modified, 0);

      const preVerify = await verifyGiftIsNewMigration();
      assert.equal(preVerify.passed, false);
      assert.equal(preVerify.legacyIsNewRemaining, 3);

      // Execute migration
      const execResult = await migrateGiftIsNewField({ dryRun: false });
      assert.equal(execResult.mode, "execute");
      assert.equal(execResult.migratedFromLegacy, 2);
      assert.equal(execResult.cleanedConflict, 1);

      const postVerify = await verifyGiftIsNewMigration();
      assert.equal(postVerify.passed, true);
      assert.equal(postVerify.legacyIsNewRemaining, 0);
      assert.equal(postVerify.missingNewArrival, 0);

      // Verify exact preserved values
      const [doc1, doc2, doc3] = await Promise.all([
        Gift.collection.findOne({ _id: legacyTrueRes.insertedId }),
        Gift.collection.findOne({ _id: legacyFalseRes.insertedId }),
        Gift.collection.findOne({ _id: dualRes.insertedId }),
      ]);
      assert.equal(doc1.isNewArrival, true);
      assert.equal("isNew" in doc1, false);
      assert.equal(doc2.isNewArrival, false);
      assert.equal("isNew" in doc2, false);
      assert.equal(doc3.isNewArrival, false);
      assert.equal("isNew" in doc3, false);

      // Second run is a clean idempotent no-op
      const secondRun = await migrateGiftIsNewField({ dryRun: false });
      assert.equal(secondRun.scanned, 0);
      assert.equal(secondRun.modified, 0);
    },
  );

  await teardownTestEnvironment(env);
});
