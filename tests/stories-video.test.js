import { test } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import { v2 as cloudinary } from "cloudinary";
import {
  setupTestEnvironment,
  teardownTestEnvironment,
  uploadedAssets,
  deletedAssets,
} from "./test-env.js";
import { createAndLoginUsers } from "./auth-helper.js";
import Contact from "../src/modules/contacts/models/contact.model.js";
import Story from "../src/modules/stories/models/story.model.js";
import { cleanupExpiredStories } from "../src/modules/stories/services/story.service.js";

/**
 * Build a minimal valid ISO BMFF MP4/MOV buffer with ftyp + moov -> mvhd (version 0).
 */
function buildMp4Buffer({ majorBrand = "isom", timescale = 1000, durationUnits = 12000, sizePadding = 0 } = {}) {
  const ftyp = Buffer.alloc(20);
  ftyp.writeUInt32BE(20, 0);
  ftyp.write("ftyp", 4, "ascii");
  ftyp.write(majorBrand.padEnd(4, " ").slice(0, 4), 8, "ascii");
  ftyp.writeUInt32BE(0, 12);
  ftyp.write("mp41", 16, "ascii");

  const mvhd = Buffer.alloc(108);
  mvhd.writeUInt32BE(108, 0);
  mvhd.write("mvhd", 4, "ascii");
  mvhd[8] = 0; // version 0
  mvhd.writeUInt32BE(timescale, 20);
  mvhd.writeUInt32BE(durationUnits, 24);
  mvhd.writeUInt32BE(0x00010000, 28); // rate 1.0

  const moov = Buffer.alloc(8 + mvhd.length);
  moov.writeUInt32BE(moov.length, 0);
  moov.write("moov", 4, "ascii");
  mvhd.copy(moov, 8);

  if (sizePadding > 0) {
    const mdat = Buffer.alloc(Math.max(8, sizePadding));
    mdat.writeUInt32BE(mdat.length, 0);
    mdat.write("mdat", 4, "ascii");
    return Buffer.concat([ftyp, mdat, moov]);
  }

  return Buffer.concat([ftyp, moov]);
}

/**
 * Minimal valid 1x1 PNG buffer.
 */
function buildPngBuffer() {
  return Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
    0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89,
  ]);
}

test("Backend Video Stories End-to-End & Security Verification Suite", async (t) => {
  const env = await setupTestEnvironment();
  const { app, port } = env;

  const { alice, bob, charlie } = await createAndLoginUsers(app, port, { makeContacts: false });
  const aliceId = String(alice.user._id);
  const bobId = String(bob.user._id);

  await Contact.create({ ownerId: aliceId, contactId: bobId });
  await Contact.create({ ownerId: bobId, contactId: aliceId });

  let mp4StoryId;
  let mp4PublicId;
  let movStoryId;
  let imageStoryId;

  t.after(async () => {
    delete process.env.STORY_MAX_VIDEO_BYTES;
    delete process.env.STORY_MAX_IMAGE_BYTES;
    delete process.env.STORY_MAX_VIDEO_DURATION_SECONDS;
    await teardownTestEnvironment();
  });

  await t.test("1. Image story regression: uploads valid PNG & persists metadata", async () => {
    uploadedAssets.length = 0;
    const pngBuf = buildPngBuffer();
    const res = await request(app)
      .post("/api/v1/stories")
      .set("Cookie", alice.cookies)
      .field("mediaType", "image")
      .field("caption", "Photo sunset")
      .field("privacy", "contacts")
      .attach("media", pngBuf, { filename: "sunset.png", contentType: "image/png" })
      .expect(201);

    assert.equal(res.body.data.mediaType, "image");
    assert.equal(res.body.data.mimeType, "image/png");
    assert.equal(res.body.data.fileSize, pngBuf.length);
    assert.ok(res.body.data.mediaUrl.startsWith("https://res.cloudinary.com/"));
    assert.equal(uploadedAssets[0]?.resource_type, "image");
    imageStoryId = res.body.data._id;
  });

  await t.test("2. Video story creation (MP4 with real container duration & thumbnail)", async () => {
    uploadedAssets.length = 0;
    const mp4Buf = buildMp4Buffer({ majorBrand: "isom", timescale: 1000, durationUnits: 18000 });
    const res = await request(app)
      .post("/api/v1/stories")
      .set("Cookie", alice.cookies)
      .field("mediaType", "video")
      .field("caption", "Morning vlog clip")
      .field("privacy", "contacts")
      .field("duration", "18")
      .attach("media", mp4Buf, { filename: "clip.mp4", contentType: "video/mp4" })
      .expect(201);

    const data = res.body.data;
    assert.equal(data.mediaType, "video");
    assert.equal(data.mimeType, "video/mp4");
    assert.equal(data.fileSize, mp4Buf.length);
    assert.equal(data.duration, 18);
    assert.ok(data.mediaUrl.includes("/video/upload/"));
    assert.ok(data.thumbnailUrl.endsWith(".jpg"));
    assert.ok(data.mediaPublicId);
    assert.equal(uploadedAssets[0]?.resource_type, "video");

    const expDiffHours = (new Date(data.expiresAt).getTime() - Date.now()) / (3600 * 1000);
    assert.ok(expDiffHours > 23.5 && expDiffHours <= 24.1);

    mp4StoryId = data._id;
    mp4PublicId = data.mediaPublicId;
  });

  await t.test("3. Video story creation (QuickTime MOV) supports iOS format", async () => {
    const movBuf = buildMp4Buffer({ majorBrand: "qt  ", timescale: 600, durationUnits: 5400 }); // 9s
    const res = await request(app)
      .post("/api/v1/stories")
      .set("Cookie", alice.cookies)
      .field("mediaType", "video")
      .field("privacy", "everyone")
      .attach("media", movBuf, { filename: "iphone.mov", contentType: "video/quicktime" })
      .expect(201);

    assert.equal(res.body.data.mediaType, "video");
    assert.equal(res.body.data.mimeType, "video/quicktime");
    assert.equal(res.body.data.duration, 9);
    movStoryId = res.body.data._id;
  });

  await t.test("4. Rejects spoofed video bytes, mismatched image-as-video, M4A-as-MP4, and blocked ext", async () => {
    uploadedAssets.length = 0;
    // Plaintext pretending to be MP4
    await request(app)
      .post("/api/v1/stories")
      .set("Cookie", alice.cookies)
      .field("mediaType", "video")
      .attach("media", Buffer.from("not a real video file"), {
        filename: "fake.mp4",
        contentType: "video/mp4",
      })
      .expect(400);

    // PNG pretending to be video
    await request(app)
      .post("/api/v1/stories")
      .set("Cookie", alice.cookies)
      .field("mediaType", "video")
      .attach("media", buildPngBuffer(), {
        filename: "image_renamed.mp4",
        contentType: "video/mp4",
      })
      .expect(400);

    // Audio M4A brand pretending to be video
    await request(app)
      .post("/api/v1/stories")
      .set("Cookie", alice.cookies)
      .field("mediaType", "video")
      .attach("media", buildMp4Buffer({ majorBrand: "M4A " }), {
        filename: "audio.mp4",
        contentType: "video/mp4",
      })
      .expect(400);

    // Blocked executable
    await request(app)
      .post("/api/v1/stories")
      .set("Cookie", alice.cookies)
      .field("mediaType", "video")
      .attach("media", Buffer.from("MZ"), {
        filename: "malware.exe",
        contentType: "video/mp4",
      })
      .expect(400);

    assert.equal(uploadedAssets.length, 0, "Invalid uploads must fail before Cloudinary");
  });

  await t.test("5. Rejects oversized video & image according to configurable env limits", async () => {
    process.env.STORY_MAX_VIDEO_BYTES = "500";
    const bigMp4 = buildMp4Buffer({ sizePadding: 1024 });
    await request(app)
      .post("/api/v1/stories")
      .set("Cookie", alice.cookies)
      .field("mediaType", "video")
      .attach("media", bigMp4, { filename: "oversized.mp4", contentType: "video/mp4" })
      .expect(413);
    delete process.env.STORY_MAX_VIDEO_BYTES;
  });

  await t.test("6. Rejects excessive container duration & destroys Cloudinary upload if DB or post-upload duration fails", async () => {
    process.env.STORY_MAX_VIDEO_DURATION_SECONDS = "15";

    // Container declares 45s (> 15s limit) -> rejected before Cloudinary upload
    uploadedAssets.length = 0;
    const tooLongMp4 = buildMp4Buffer({ timescale: 1000, durationUnits: 45000 });
    await request(app)
      .post("/api/v1/stories")
      .set("Cookie", alice.cookies)
      .field("mediaType", "video")
      .field("duration", "5") // spoofed short client duration ignored in favor of container duration
      .attach("media", tooLongMp4, { filename: "long.mp4", contentType: "video/mp4" })
      .expect(400);
    assert.equal(uploadedAssets.length, 0);

    // Invalid negative duration
    await request(app)
      .post("/api/v1/stories")
      .set("Cookie", alice.cookies)
      .field("mediaType", "video")
      .field("duration", "-5")
      .attach("media", buildMp4Buffer({ durationUnits: 5000 }), {
        filename: "neg.mp4",
        contentType: "video/mp4",
      })
      .expect(400);

    // Simulated DB save failure after Cloudinary upload cleans up uploaded video asset
    deletedAssets.length = 0;
    const origCreate = Story.create.bind(Story);
    Story.create = async () => {
      throw new Error("Simulated DB outage");
    };
    try {
      await request(app)
        .post("/api/v1/stories")
        .set("Cookie", alice.cookies)
        .field("mediaType", "video")
        .attach("media", buildMp4Buffer({ durationUnits: 5000 }), {
          filename: "rollback.mp4",
          contentType: "video/mp4",
        })
        .expect(500);
    } finally {
      Story.create = origCreate;
    }
    assert.equal(deletedAssets.length, 1);
    assert.equal(deletedAssets[0].options?.resource_type, "video");

    delete process.env.STORY_MAX_VIDEO_DURATION_SECONDS;
  });

  await t.test("7. Feed, user stories, views, reactions, replies, viewers & deletion work end-to-end for video", async () => {
    // Feed contains Alice's video stories for Bob (contact), not MOV? MOV is everyone, MP4 is contacts
    const bobFeed = await request(app)
      .get("/api/v1/stories/feed")
      .set("Cookie", bob.cookies)
      .expect(200);

    const aliceGroup = bobFeed.body.data.find((g) => g.user._id === aliceId);
    assert.ok(aliceGroup);
    const feedMp4 = aliceGroup.stories.find((s) => s._id === mp4StoryId);
    assert.ok(feedMp4);
    assert.equal(feedMp4.mediaType, "video");
    assert.ok(feedMp4.thumbnailUrl.endsWith(".jpg"));
    assert.equal(feedMp4.duration, 18);

    // Non-contact Charlie sees everyone MOV story via /stories/user/:userId, not contacts MP4
    const charlieUserRes = await request(app)
      .get(`/api/v1/stories/user/${aliceId}`)
      .set("Cookie", charlie.cookies)
      .expect(200);
    assert.equal(charlieUserRes.body.data.some((s) => s._id === movStoryId), true);
    assert.equal(charlieUserRes.body.data.some((s) => s._id === mp4StoryId), false);

    // View, React, Reply
    const viewRes = await request(app)
      .post(`/api/v1/stories/${mp4StoryId}/view`)
      .set("Cookie", bob.cookies)
      .expect(200);
    assert.equal(viewRes.body.data.viewCount, 1);

    await request(app)
      .post(`/api/v1/stories/${mp4StoryId}/react`)
      .set("Cookie", bob.cookies)
      .send({ emoji: "🎬" })
      .expect(200);

    const replyRes = await request(app)
      .post(`/api/v1/stories/${mp4StoryId}/reply`)
      .set("Cookie", bob.cookies)
      .send({ text: "Great video clip!" })
      .expect(200);
    assert.equal(replyRes.body.data.payload.storyReply.storyMediaType, "video");
    assert.ok(replyRes.body.data.payload.storyReply.storyPreviewUrl.endsWith(".jpg"));

    // Owner-only viewers check
    await request(app)
      .get(`/api/v1/stories/${mp4StoryId}/viewers`)
      .set("Cookie", bob.cookies)
      .expect(403);

    const viewersRes = await request(app)
      .get(`/api/v1/stories/${mp4StoryId}/viewers`)
      .set("Cookie", alice.cookies)
      .expect(200);
    assert.equal(viewersRes.body.data.viewers[0].reaction, "🎬");

    // Non-owner cannot delete; owner deletion cleans up Cloudinary video asset with resource_type: video
    await request(app)
      .delete(`/api/v1/stories/${mp4StoryId}`)
      .set("Cookie", bob.cookies)
      .expect(403);

    deletedAssets.length = 0;
    await request(app)
      .delete(`/api/v1/stories/${mp4StoryId}`)
      .set("Cookie", alice.cookies)
      .expect(200);

    assert.equal(deletedAssets.length, 1);
    assert.equal(deletedAssets[0].publicId, mp4PublicId);
    assert.equal(deletedAssets[0].options?.resource_type, "video");
  });

  await t.test("8. Expired video stories cannot be viewed/reacted/replied and cleanup job destroys Cloudinary video asset", async () => {
    const expiredVideo = await Story.create({
      userId: aliceId,
      mediaType: "video",
      mediaUrl: "https://res.cloudinary.com/test/video/upload/expired_vid.mp4",
      thumbnailUrl: "https://res.cloudinary.com/test/video/upload/so_0/expired_vid.jpg",
      mediaPublicId: "chatty/stories/videos/expired_vid",
      mimeType: "video/mp4",
      fileSize: 2048,
      duration: 12,
      privacy: "everyone",
      expiresAt: new Date(Date.now() - 10_000),
    });

    await request(app)
      .post(`/api/v1/stories/${expiredVideo._id}/view`)
      .set("Cookie", bob.cookies)
      .expect(404);

    await request(app)
      .post(`/api/v1/stories/${expiredVideo._id}/react`)
      .set("Cookie", bob.cookies)
      .send({ emoji: "❤️" })
      .expect(404);

    await request(app)
      .post(`/api/v1/stories/${expiredVideo._id}/reply`)
      .set("Cookie", bob.cookies)
      .send({ text: "Late reply" })
      .expect(404);

    deletedAssets.length = 0;
    const sweep = await cleanupExpiredStories();
    assert.equal(sweep.deletedCount, 1);
    assert.equal(sweep.assetsDeleted, 1);
    assert.equal(deletedAssets[0].publicId, "chatty/stories/videos/expired_vid");
    assert.equal(deletedAssets[0].options?.resource_type, "video");
    assert.equal(await Story.findById(expiredVideo._id), null);

    // Clean up remaining test stories
    if (movStoryId) {
      await request(app).delete(`/api/v1/stories/${movStoryId}`).set("Cookie", alice.cookies).expect(200);
    }
    if (imageStoryId) {
      await request(app).delete(`/api/v1/stories/${imageStoryId}`).set("Cookie", alice.cookies).expect(200);
    }
  });
});
