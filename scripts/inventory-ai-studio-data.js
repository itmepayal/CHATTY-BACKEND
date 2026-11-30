import "dotenv/config";
import mongoose from "mongoose";

// Read-only inventory for legacy AI Studio data. This script never deletes data.
const LEGACY_COLLECTIONS = ["aimedias", "aiimagejobs"];

const main = async () => {
  const uri = process.env.MONGO_URI || process.env.MONGODB_URI;
  if (!uri) throw new Error("MONGO_URI / MONGODB_URI is not configured.");

  await mongoose.connect(uri);
  const db = mongoose.connection.db;
  const collectionNames = new Set(
    (await db.listCollections({}, { nameOnly: true }).toArray()).map((item) => item.name),
  );
  const collections = {};
  const storedFileReferences = [];

  for (const name of LEGACY_COLLECTIONS) {
    if (!collectionNames.has(name)) {
      collections[name] = { exists: false, count: 0 };
      continue;
    }
    const collection = db.collection(name);
    const count = await collection.countDocuments();
    collections[name] = { exists: true, count };
    if (name === "aimedias" || name === "aiimagejobs") {
      const projection = name === "aimedias"
        ? { _id: 1, type: 1, url: 1, publicId: 1, format: 1, createdAt: 1 }
        : { _id: 1, mediaId: 1, imageUrl: 1, status: 1, createdAt: 1 };
      const cursor = collection.find({}, { projection });
      for await (const doc of cursor) {
        storedFileReferences.push({
          collection: name,
          id: String(doc._id),
          ...(name === "aimedias"
            ? {
                type: doc.type || "unknown",
                publicId: doc.publicId || null,
                url: doc.url || null,
                format: doc.format || null,
              }
            : {
                mediaId: doc.mediaId ? String(doc.mediaId) : null,
                imageUrl: doc.imageUrl || null,
                status: doc.status || null,
              }),
          createdAt: doc.createdAt || null,
        });
      }
    }
  }

  console.log(JSON.stringify({
    mode: "DRY_RUN_READ_ONLY",
    database: db.databaseName,
    collections,
    storedFileReferences,
    localOrS3Storage: "No local or S3 storage implementation was found for AI Studio creations.",
    proposedManualDropCommands: LEGACY_COLLECTIONS
      .filter((name) => collections[name].exists)
      .map((name) => `db.getCollection(${JSON.stringify(name)}).drop()`),
    note: "No collection or file was deleted. Review every storedFileReferences entry before manual cleanup.",
  }, null, 2));

  await mongoose.disconnect();
};

main().catch(async (error) => {
  console.error("AI Studio data inventory failed:", error?.message || error);
  await mongoose.disconnect().catch(() => {});
  process.exitCode = 1;
});
