import "dotenv/config";
import mongoose from "mongoose";
import { AIMedia } from "../src/modules/ai/models/ai-media.model.js";

const execute = process.argv.includes("--execute") && process.argv.includes("--confirm");

async function main() {
  const uri = process.env.MONGO_URI || process.env.MONGODB_URI;
  if (!uri) {
    console.error("MONGO_URI / MONGODB_URI is not configured.");
    process.exit(1);
  }

  await mongoose.connect(uri);
  const filter = {
    type: "image",
    url: { $regex: "^data:image/svg", $options: "i" },
  };

  const count = await AIMedia.countDocuments(filter);
  const samples = await AIMedia.find(filter)
    .select("_id userId prompt createdAt")
    .sort({ createdAt: -1 })
    .limit(10)
    .lean();

  console.log(
    JSON.stringify(
      {
        mode: execute ? "EXECUTE" : "DRY_RUN",
        legacySvgCount: count,
        sampleRecords: samples.map((s) => ({
          id: String(s._id),
          userId: String(s.userId),
          prompt: String(s.prompt || "").slice(0, 60),
          createdAt: s.createdAt,
        })),
      },
      null,
      2,
    ),
  );

  if (execute && count > 0) {
    const res = await AIMedia.deleteMany(filter);
    console.log(`Deleted ${res.deletedCount} legacy SVG AIMedia record(s).`);
  } else if (!execute && count > 0) {
    console.log("Dry-run only. Re-run with --execute --confirm to delete legacy SVG records.");
  }

  await mongoose.disconnect();
}

main().catch((err) => {
  console.error("Cleanup failed:", err?.message || err);
  process.exit(1);
});
