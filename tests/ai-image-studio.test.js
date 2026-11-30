import test from "node:test";
import assert from "node:assert/strict";
import {
  generateAiImage,
  __test__ as providerTest,
} from "../src/modules/ai/providers/image.provider.js";
import { validateGenerateImageBody } from "../src/modules/ai/validations/ai.validation.js";
import {
  generateImage,
  getRecentGeneratedImages,
  deleteGeneratedImage,
  downloadGeneratedImage,
  __test__ as serviceTest,
} from "../src/modules/ai/services/aiImage.service.js";
import { AIMedia } from "../src/modules/ai/models/ai-media.model.js";

const makeValidWebpBuffer = (size = 14 * 1024) => {
  const buf = Buffer.alloc(size, 0xaa);
  buf.write("RIFF", 0, "ascii");
  buf.write("WEBP", 8, "ascii");
  return buf;
};

const jsonResp = (data, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: new Map([["content-type", "application/json"]]),
  json: async () => data,
  text: async () => JSON.stringify(data),
});

test("AI Horde: successful generation with model discovery, multi-step queue polling, and R2 binary download", async (t) => {
  const prevPoll = process.env.AI_HORDE_POLL_INTERVAL_MS;
  process.env.AI_HORDE_POLL_INTERVAL_MS = "10";
  t.after(() => {
    providerTest.resetFetch();
    if (prevPoll === undefined) delete process.env.AI_HORDE_POLL_INTERVAL_MS;
    else process.env.AI_HORDE_POLL_INTERVAL_MS = prevPoll;
  });

  let checkCalls = 0;
  const webpBuf = makeValidWebpBuffer(16 * 1024);

  providerTest.setFetch(async (url, init) => {
    if (url.includes("/status/models")) {
      return jsonResp([
        { name: "stable_diffusion", count: 3 },
        { name: "AlbedoBase XL (SDXL)", count: 12 },
      ]);
    }
    if (url.includes("/generate/async")) {
      const body = JSON.parse(init.body);
      assert.equal(body.models[0], "AlbedoBase XL (SDXL)");
      assert.equal(body.params.width, 768);
      assert.equal(body.params.height, 448);
      assert.equal(init.headers.apikey, "0000000000");
      return jsonResp({ id: "horde-job-1", kudos: 10 }, 202);
    }
    if (url.includes("/generate/check/horde-job-1")) {
      checkCalls += 1;
      if (checkCalls < 2) {
        return jsonResp({ done: false, queue_position: 3, wait_time: 12, is_possible: true });
      }
      return jsonResp({ done: true, queue_position: 0, wait_time: 0, is_possible: true });
    }
    if (url.includes("/generate/status/horde-job-1")) {
      return jsonResp({
        done: true,
        generations: [
          {
            img: "https://aihorde-r2.example.com/gen-1.webp",
            model: "AlbedoBase XL (SDXL)",
            censored: false,
          },
        ],
      });
    }
    if (url === "https://aihorde-r2.example.com/gen-1.webp") {
      return {
        ok: true,
        status: 200,
        headers: new Map([["content-type", "image/webp"]]),
        arrayBuffer: async () => webpBuf,
      };
    }
    throw new Error(`Unexpected URL: ${url}`);
  });

  const res = await generateAiImage({
    prompt: "a red fox in a snowy forest",
    style: "digital-art",
    aspectRatio: "16:9",
  });

  assert.equal(checkCalls, 2);
  assert.equal(res.provider, "aihorde");
  assert.equal(res.model, "AlbedoBase XL (SDXL)");
  assert.equal(res.mimeType, "image/webp");
  assert.equal(res.format, "webp");
  assert.equal(res.width, 768);
  assert.equal(res.height, 448);
  assert.equal(res.buffer.length, 16 * 1024);
});

test("AI Horde: handles no available workers, is_possible=false, and invalid/undersized payloads", async (t) => {
  const prevPoll = process.env.AI_HORDE_POLL_INTERVAL_MS;
  process.env.AI_HORDE_POLL_INTERVAL_MS = "10";
  t.after(() => {
    providerTest.resetFetch();
    if (prevPoll === undefined) delete process.env.AI_HORDE_POLL_INTERVAL_MS;
    else process.env.AI_HORDE_POLL_INTERVAL_MS = prevPoll;
  });

  // 1. Zero active workers
  providerTest.setFetch(async (url) => {
    if (url.includes("/status/models")) return jsonResp([{ name: "SDXL 1.0", count: 0 }]);
    throw new Error(`Unexpected URL: ${url}`);
  });
  await assert.rejects(
    () => generateAiImage({ prompt: "fox", style: "digital-art", aspectRatio: "1:1" }),
    (err) => err.statusCode === 503 && /volunteer workers/i.test(err.message),
  );

  // 2. is_possible=false during polling
  providerTest.setFetch(async (url) => {
    if (url.includes("/status/models")) return jsonResp([{ name: "SDXL 1.0", count: 2 }]);
    if (url.includes("/generate/async")) return jsonResp({ id: "job-impossible" }, 202);
    if (url.includes("/generate/check/")) return jsonResp({ done: false, is_possible: false });
    throw new Error(`Unexpected URL: ${url}`);
  });
  await assert.rejects(
    () => generateAiImage({ prompt: "fox", style: "cyberpunk", aspectRatio: "1:1" }),
    (err) => err.statusCode === 503 && /fulfill/.test(err.message),
  );

  // 3. Undersized / invalid payload
  providerTest.setFetch(async (url) => {
    if (url.includes("/status/models")) return jsonResp([{ name: "SDXL 1.0", count: 2 }]);
    if (url.includes("/generate/async")) return jsonResp({ id: "job-small" }, 202);
    if (url.includes("/generate/check/")) return jsonResp({ done: true, is_possible: true });
    if (url.includes("/generate/status/")) {
      return jsonResp({
        generations: [{ img: Buffer.from("tiny").toString("base64"), censored: false }],
      });
    }
    throw new Error(`Unexpected URL: ${url}`);
  });
  await assert.rejects(
    () => generateAiImage({ prompt: "fox", style: "fantasy", aspectRatio: "1:1" }),
    (err) => err.statusCode === 502 && /undersized/i.test(err.message),
  );
});

test("AI Horde: handles cancellation via AbortController", async (t) => {
  t.after(() => providerTest.resetFetch());
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(
    () =>
      generateAiImage({
        prompt: "fox",
        style: "digital-art",
        aspectRatio: "1:1",
        signal: ac.signal,
      }),
    (err) => err.statusCode === 499 && /cancelled/.test(err.message),
  );
});

test("validateGenerateImageBody supports all 10 styles and 6 aspect ratios", () => {
  for (const style of [
    "digital-art",
    "minimalist-vector",
    "3d-render",
    "anime-manga",
    "photorealistic",
    "cinematic",
    "fantasy",
    "cyberpunk",
    "watercolor",
    "pixel-art",
  ]) {
    const req = { body: { prompt: "Test prompt", style, aspectRatio: "21:9" } };
    validateGenerateImageBody(req, {}, () => {});
    assert.equal(req.body.style, style);
    assert.equal(req.body.aspectRatio, "21:9");
  }
});

test("aiImage.service uploads to Cloudinary, handles Cloudinary/DB failures, and enforces ownership/SSRF", async (t) => {
  const prevPoll = process.env.AI_HORDE_POLL_INTERVAL_MS;
  process.env.AI_HORDE_POLL_INTERVAL_MS = "10";
  const origCreate = AIMedia.create;
  const origFind = AIMedia.find;
  const origFindOne = AIMedia.findOne;
  const origDelete = AIMedia.findOneAndDelete;

  t.after(() => {
    providerTest.resetFetch();
    serviceTest.resetCloudinaryMocks();
    AIMedia.create = origCreate;
    AIMedia.find = origFind;
    AIMedia.findOne = origFindOne;
    AIMedia.findOneAndDelete = origDelete;
    if (prevPoll === undefined) delete process.env.AI_HORDE_POLL_INTERVAL_MS;
    else process.env.AI_HORDE_POLL_INTERVAL_MS = prevPoll;
  });

  const webpBuf = makeValidWebpBuffer(15 * 1024);
  providerTest.setFetch(async (url) => {
    if (url.includes("/status/models")) return jsonResp([{ name: "SDXL 1.0", count: 5 }]);
    if (url.includes("/generate/async")) return jsonResp({ id: "job-svc" }, 202);
    if (url.includes("/generate/check/")) return jsonResp({ done: true, is_possible: true });
    if (url.includes("/generate/status/")) {
      return jsonResp({
        generations: [{ img: webpBuf.toString("base64"), model: "SDXL 1.0", censored: false }],
      });
    }
    throw new Error(`Unexpected URL: ${url}`);
  });

  // 1. Cloudinary upload failure
  serviceTest.setCloudinaryMocks({
    uploader: async () => {
      throw new Error("Cloudinary unreachable");
    },
  });
  await assert.rejects(
    () =>
      generateImage({
        prompt: "fox",
        style: "digital-art",
        aspectRatio: "1:1",
        userId: "665f1c2e9b1e8a0012a4b999",
      }),
    (err) => err.statusCode === 502 && /Cloudinary/.test(err.message),
  );

  // 2. DB failure triggers orphan Cloudinary cleanup
  let deletedOrphanId = null;
  serviceTest.setCloudinaryMocks({
    uploader: async () => ({
      secure_url: "https://res.cloudinary.com/demo/image/upload/v1/chatty/ai-generated/orphan.webp",
      public_id: "chatty/ai-generated/orphan",
    }),
    deleter: async (pid) => {
      deletedOrphanId = pid;
    },
  });
  AIMedia.create = async () => {
    throw new Error("Mongo write error");
  };
  await assert.rejects(
    () =>
      generateImage({
        prompt: "fox",
        style: "fantasy",
        aspectRatio: "4:3",
        userId: "665f1c2e9b1e8a0012a4b999",
      }),
    (err) => err.statusCode === 500,
  );
  assert.equal(deletedOrphanId, "chatty/ai-generated/orphan");

  // 3. Success + recent filtering + ownership + SSRF check
  const fakeId = "665f1c2e9b1e8a0012a4b123";
  serviceTest.setCloudinaryMocks({
    uploader: async () => ({
      secure_url: "https://res.cloudinary.com/demo/image/upload/v1/chatty/ai-generated/real.webp",
      public_id: "chatty/ai-generated/real",
      width: 512,
      height: 512,
      format: "webp",
    }),
  });
  AIMedia.create = async (payload) => ({
    _id: fakeId,
    ...payload,
    createdAt: new Date("2026-11-30T10:00:00.000Z"),
  });

  const ok = await generateImage({
    prompt: "a red fox in a snowy forest",
    style: "digital-art",
    aspectRatio: "1:1",
    userId: "665f1c2e9b1e8a0012a4b999",
  });
  assert.equal(ok.id, fakeId);
  assert.equal(ok.provider, "aihorde");
  assert.equal(
    ok.imageUrl,
    "https://res.cloudinary.com/demo/image/upload/v1/chatty/ai-generated/real.webp",
  );

  AIMedia.find = () => ({
    sort: () => ({
      limit: () => ({
        lean: async () => [
          { _id: "1", url: "data:image/svg+xml;base64,abc", prompt: "fake" },
          {
            _id: fakeId,
            url: "https://res.cloudinary.com/demo/image/upload/v1/chatty/ai-generated/real.webp",
            prompt: "real",
          },
        ],
      }),
    }),
  });
  const recent = await getRecentGeneratedImages("665f1c2e9b1e8a0012a4b999", 12);
  assert.equal(recent.length, 1);
  assert.equal(recent[0].id, fakeId);

  AIMedia.findOne = () => ({
    lean: async () => ({ _id: fakeId, url: "https://evil.example.com/x.png" }),
  });
  await assert.rejects(
    () => downloadGeneratedImage("665f1c2e9b1e8a0012a4b999", fakeId),
    (err) => err.statusCode === 502 && /Untrusted/.test(err.message),
  );

  AIMedia.findOneAndDelete = () => ({ lean: async () => null });
  await assert.rejects(
    () => deleteGeneratedImage("665f1c2e9b1e8a0012a4b000", fakeId),
    (err) => err.statusCode === 404,
  );
});
