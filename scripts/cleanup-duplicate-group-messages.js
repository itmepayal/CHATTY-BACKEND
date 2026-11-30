/**
 * Preview duplicate group messages, retaining the earliest document in each
 * cluster with the same sender/text within two seconds.
 *
 * Run a read-only preview with: node scripts/cleanup-duplicate-group-messages.js
 * Deletion is deliberately opt-in: add --delete only after reviewing preview.
 */
import mongoose from "mongoose";
import "../src/config/env.config.js";
import { mongoUri, mongoDbName } from "../src/shared/constants/app.constants.js";

const WINDOW_MS = 2_000;
const DELETE = process.argv.includes("--delete");

const run = async () => {
  await mongoose.connect(mongoUri, { dbName: mongoDbName });
  const collection = mongoose.connection.collection("groupmessages");
  const messages = await collection
    .find(
      { senderId: { $exists: true }, text: { $type: "string", $ne: "" } },
      { projection: { _id: 1, groupId: 1, senderId: 1, text: 1, createdAt: 1 } },
    )
    .sort({ groupId: 1, senderId: 1, createdAt: 1, _id: 1 })
    .toArray();

  const buckets = new Map();
  for (const message of messages) {
    const key = `${message.groupId}:${message.senderId}:${message.text}`;
    const bucket = buckets.get(key) || [];
    bucket.push(message);
    buckets.set(key, bucket);
  }

  const duplicateIds = [];
  const clusters = [];
  for (const sameContent of buckets.values()) {
    let cluster = [];
    let clusterStart = null;
    for (const message of sameContent) {
      const at = new Date(message.createdAt).getTime();
      if (cluster.length && at - clusterStart > WINDOW_MS) {
        if (cluster.length > 1) clusters.push(cluster);
        cluster = [];
      }
      if (!cluster.length) clusterStart = at;
      cluster.push(message);
    }
    if (cluster.length > 1) clusters.push(cluster);
  }

  for (const cluster of clusters) {
    const [keep, ...extras] = cluster;
    duplicateIds.push(...extras.map((message) => message._id));
    console.log("Duplicate cluster:", {
      groupId: String(keep.groupId),
      senderId: String(keep.senderId),
      text: keep.text,
      createdAt: cluster.map((message) => message.createdAt),
      keepId: String(keep._id),
      wouldDeleteIds: extras.map((message) => String(message._id)),
    });
  }

  console.log(
    `[${DELETE ? "DELETE MODE" : "DRY RUN"}] ${clusters.length} duplicate cluster(s); ${duplicateIds.length} extra document(s).`,
  );
  if (DELETE && duplicateIds.length) {
    const result = await collection.deleteMany({ _id: { $in: duplicateIds } });
    console.log(`Deleted ${result.deletedCount} extra group message(s).`);
  }
};

run()
  .catch((error) => {
    console.error("Duplicate group message scan failed:", error?.message || error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await mongoose.disconnect();
  });
