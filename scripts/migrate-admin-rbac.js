import "dotenv/config";
import mongoose from "mongoose";
import User from "../src/modules/users/models/users.model.js";
import { ADMIN_ROLES } from "../src/modules/admin/rbac/roles.registry.js";

const args = new Set(process.argv.slice(2));
const DRY_RUN = args.has("--dry-run");
const VERIFY_ONLY = args.has("--verify");
const BATCH_SIZE = 200;

const LEGACY_ROLE_SLUGS = ADMIN_ROLES.filter((r) => r !== "admin");

async function verifyMigration() {
  const invalidNonAdmins = await User.countDocuments({
    role: "user",
    $or: [{ "adminRoles.0": { $exists: true } }, { adminRole: { $ne: null } }],
  });
  const legacyRoleStrings = await User.countDocuments({
    role: { $in: LEGACY_ROLE_SLUGS },
  });
  const unmigratedAdmins = await User.countDocuments({
    role: "admin",
    $or: [{ adminRoles: { $exists: false } }, { adminRoles: { $size: 0 } }],
  });
  const unknownRolesCount = await User.countDocuments({
    role: "admin",
    adminRoles: { $nin: ADMIN_ROLES },
  });
  const superAdminsMixed = await User.countDocuments({
    adminRoles: { $all: ["super_admin"] },
    "adminRoles.1": { $exists: true },
  });

  const report = {
    verifiedAt: new Date().toISOString(),
    invalidNonAdmins,
    legacyRoleStrings,
    unmigratedAdmins,
    unknownRolesCount,
    superAdminsMixed,
    passed:
      invalidNonAdmins === 0 &&
      legacyRoleStrings === 0 &&
      unmigratedAdmins === 0 &&
      unknownRolesCount === 0 &&
      superAdminsMixed === 0,
  };

  console.log(JSON.stringify(report, null, 2));
  return report.passed;
}

async function runMigration() {
  let scanned = 0;
  let migratedAdmins = 0;
  let migratedLegacyRoleField = 0;
  let clearedUsers = 0;
  let invalidLegacyDetected = 0;

  const cursor = User.find({
    $or: [
      { role: "admin" },
      { role: { $in: LEGACY_ROLE_SLUGS } },
      { adminRole: { $ne: null } },
      { "adminRoles.0": { $exists: true } },
    ],
  })
    .select("_id email role adminRole adminRoles adminAuthorizationVersion adminActivatedAt status")
    .lean()
    .cursor({ batchSize: BATCH_SIZE });

  for await (const u of cursor) {
    scanned += 1;

    if (u.role === "user") {
      if ((u.adminRoles && u.adminRoles.length > 0) || u.adminRole !== null) {
        clearedUsers += 1;
        if (!DRY_RUN) {
          await User.updateOne(
            { _id: u._id },
            {
              $set: { adminRoles: [], adminRole: null, adminPermissions: [], adminPermissionDenials: [] },
              $inc: { adminAuthorizationVersion: 1 },
            },
          );
        }
      }
      continue;
    }

    // Legacy admin slug stored directly in `role` (e.g., `role: "super_admin"`)
    if (u.role !== "admin" && ADMIN_ROLES.includes(u.role)) {
      const legacySlug = u.role;
      const existingRoles =
        Array.isArray(u.adminRoles) && u.adminRoles.length > 0
          ? u.adminRoles.filter((r) => ADMIN_ROLES.includes(r))
          : [legacySlug];
      const nextPrimary = existingRoles[0] || legacySlug;

      migratedLegacyRoleField += 1;
      migratedAdmins += 1;
      if (!DRY_RUN) {
        await User.updateOne(
          { _id: u._id },
          {
            $set: {
              role: "admin",
              adminRoles: existingRoles,
              adminRole: nextPrimary,
              ...(u.adminActivatedAt ? {} : { adminActivatedAt: new Date() }),
            },
            $inc: { adminAuthorizationVersion: 1 },
          },
        );
      }
      continue;
    }

    // Admin account preservation & migration
    const currentRoles = Array.isArray(u.adminRoles) ? u.adminRoles : [];
    if (currentRoles.length > 0) {
      const validSet = currentRoles.filter((r) => ADMIN_ROLES.includes(r));
      if (validSet.length !== currentRoles.length) {
        invalidLegacyDetected += 1;
      }
      continue;
    }

    let nextRole = u.adminRole && ADMIN_ROLES.includes(u.adminRole) ? u.adminRole : "admin";
    if (u.adminRole && !ADMIN_ROLES.includes(u.adminRole)) {
      invalidLegacyDetected += 1;
      nextRole = "admin";
    }

    migratedAdmins += 1;
    if (!DRY_RUN) {
      await User.updateOne(
        { _id: u._id },
        {
          $set: {
            adminRoles: [nextRole],
            adminRole: nextRole,
            ...(u.adminActivatedAt ? {} : { adminActivatedAt: new Date() }),
          },
          $inc: { adminAuthorizationVersion: 1 },
        },
      );
    }
  }

  console.log(
    JSON.stringify(
      {
        mode: DRY_RUN ? "dry-run" : "execute",
        scanned,
        migratedAdmins,
        migratedLegacyRoleField,
        clearedUsers,
        invalidLegacyDetected,
        note: "Preserves legacy adminRole field for rollback compatibility.",
      },
      null,
      2,
    ),
  );
}

async function main() {
  const uri = process.env.MONGODB_URI || process.env.MONGO_URI;
  const dbName = process.env.MONGO_DB || process.env.DB_NAME;
  if (!uri) {
    console.error("MONGODB_URI or MONGO_URI is required to run migration.");
    process.exit(1);
  }
  await mongoose.connect(uri, dbName ? { dbName } : {});
  try {
    if (VERIFY_ONLY) {
      const ok = await verifyMigration();
      process.exit(ok ? 0 : 1);
    } else {
      await runMigration();
      if (!DRY_RUN) {
        await verifyMigration();
      }
    }
  } finally {
    await mongoose.disconnect();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

export { runMigration, verifyMigration };
