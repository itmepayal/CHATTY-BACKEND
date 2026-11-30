import "../src/config/env.config.js";
import mongoose from "mongoose";
import Gift from "../src/modules/gifts/models/gift.model.js";

const BATCH_SIZE = 200;

/**
 * Verifies that all Gift documents use `isNewArrival` cleanly without legacy `isNew`.
 */
export async function verifyGiftIsNewMigration() {
  const collection = Gift.collection;
  const [totalGifts, legacyIsNewRemaining, missingNewArrival] = await Promise.all([
    collection.countDocuments({}),
    collection.countDocuments({ isNew: { $exists: true } }),
    collection.countDocuments({ isNewArrival: { $exists: false } }),
  ]);

  const report = {
    verifiedAt: new Date().toISOString(),
    totalGifts,
    legacyIsNewRemaining,
    missingNewArrival,
    passed: legacyIsNewRemaining === 0 && missingNewArrival === 0,
  };

  return report;
}

/**
 * Idempotently migrates Gift documents from reserved `isNew` to `isNewArrival`.
 * - Legacy only (`isNew` exists, `isNewArrival` missing): copies Boolean(isNew) -> isNewArrival and unsets isNew.
 * - Both exist: preserves existing `isNewArrival` value and unsets legacy `isNew`.
 * - Neither exists: sets `isNewArrival` to schema default (`true`).
 */
export async function migrateGiftIsNewField({ dryRun = true } = {}) {
  const collection = Gift.collection;
  const cursor = collection
    .find(
      {
        $or: [
          { isNew: { $exists: true } },
          { isNewArrival: { $exists: false } },
        ],
      },
      { projection: { _id: 1, isNew: 1, isNewArrival: 1 } },
    )
    .batchSize(BATCH_SIZE);

  let scanned = 0;
  let migratedFromLegacy = 0;
  let cleanedConflict = 0;
  let backfilledDefault = 0;
  const ops = [];

  for await (const doc of cursor) {
    scanned += 1;
    const hasLegacy = Object.prototype.hasOwnProperty.call(doc, "isNew");
    const hasNewArrival = Object.prototype.hasOwnProperty.call(doc, "isNewArrival");

    if (hasLegacy && !hasNewArrival) {
      migratedFromLegacy += 1;
      ops.push({
        updateOne: {
          filter: { _id: doc._id },
          update: {
            $set: { isNewArrival: Boolean(doc.isNew) },
            $unset: { isNew: "" },
          },
        },
      });
    } else if (hasLegacy && hasNewArrival) {
      cleanedConflict += 1;
      ops.push({
        updateOne: {
          filter: { _id: doc._id },
          update: {
            $unset: { isNew: "" },
          },
        },
      });
    } else if (!hasLegacy && !hasNewArrival) {
      backfilledDefault += 1;
      ops.push({
        updateOne: {
          filter: { _id: doc._id },
          update: {
            $set: { isNewArrival: true },
          },
        },
      });
    }

    if (!dryRun && ops.length >= BATCH_SIZE) {
      await collection.bulkWrite(ops.splice(0, ops.length), { ordered: false });
    }
  }

  if (!dryRun && ops.length > 0) {
    await collection.bulkWrite(ops, { ordered: false });
  }

  return {
    mode: dryRun ? "dry-run" : "execute",
    scanned,
    migratedFromLegacy,
    cleanedConflict,
    backfilledDefault,
    modified: dryRun ? 0 : migratedFromLegacy + cleanedConflict + backfilledDefault,
  };
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const execute = args.has("--execute");
  const verifyOnly = args.has("--verify");
  const uri = process.env.MONGO_URI || process.env.MONGODB_URI;
  const dbName = process.env.MONGO_DB;

  if (!uri) {
    throw new Error("MONGO_URI or MONGODB_URI environment variable is required.");
  }

  await mongoose.connect(uri, dbName ? { dbName } : undefined);
  try {
    if (verifyOnly) {
      const report = await verifyGiftIsNewMigration();
      console.log(JSON.stringify(report, null, 2));
      process.exitCode = report.passed ? 0 : 1;
      return;
    }

    const summary = await migrateGiftIsNewField({ dryRun: !execute });
    console.log(JSON.stringify(summary, null, 2));

    if (execute) {
      const verification = await verifyGiftIsNewMigration();
      console.log(JSON.stringify(verification, null, 2));
      process.exitCode = verification.passed ? 0 : 1;
    }
  } finally {
    await mongoose.disconnect();
  }
}

const isCliEntry =
  typeof process !== "undefined" &&
  process.argv[1]?.endsWith("migrate-gift-is-new.js");

if (isCliEntry) {
  main().catch((err) => {
    console.error("[migrate-gift-is-new] Failed:", err?.message || err);
    process.exit(1);
  });
}
