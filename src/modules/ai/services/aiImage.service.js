import crypto from "crypto";
import mongoose from "mongoose";
import { StatusCodes } from "http-status-codes";
import ApiError from "../../../shared/errors/api-error.js";
import {
  uploadBufferToCloudinary,
  deleteFileToCloudinary,
} from "../../../infrastructure/cloudinary/cloudinary.config.js";
import {
  generateAiImage,
  generateAiAvatar,
  generateAiSticker,
  removeImageBackground,
} from "../providers/image.provider.js";
import { AIMedia } from "../models/ai-media.model.js";
import { AIImageJob } from "../models/ai-image-job.model.js";

const MAX_CONCURRENT_JOBS_PER_USER = 2;
const DEDUP_WINDOW_MS = 10 * 60 * 1000; // 10 minutes safe fingerprint reuse
const activeJobControllers = new Map();

let testUploaderOverride = null;
let testDeleterOverride = null;

export const __test__ = {
  setCloudinaryMocks({ uploader, deleter } = {}) {
    testUploaderOverride = uploader || null;
    testDeleterOverride = deleter || null;
  },
  resetCloudinaryMocks() {
    testUploaderOverride = null;
    testDeleterOverride = null;
  },
};

const isGenuineHttpsUrl = (val) =>
  typeof val === "string" && /^https:\/\/[^\s]+/i.test(val.trim());

export const buildImageFingerprint = ({
  userId,
  prompt,
  style,
  aspectRatio,
  quality = "balanced",
}) =>
  crypto
    .createHash("sha256")
    .update(
      `${String(userId || "anon")}:${String(prompt || "").trim().toLowerCase()}:${style}:${aspectRatio}:${quality}`,
    )
    .digest("hex");

const toImageDto = (doc, fallback = {}) => ({
  id: doc?._id ? String(doc._id) : fallback.id || String(Date.now()),
  imageUrl: doc?.url || fallback.imageUrl,
  url: doc?.url || fallback.imageUrl,
  publicId: doc?.publicId || fallback.publicId || "",
  prompt: doc?.prompt ?? fallback.prompt ?? "",
  style: doc?.style || fallback.style || "digital-art",
  aspectRatio: doc?.aspectRatio || fallback.aspectRatio || "1:1",
  quality: doc?.quality || fallback.quality || "balanced",
  width: doc?.dimensions?.width || fallback.width || 512,
  height: doc?.dimensions?.height || fallback.height || 512,
  mimeType: doc?.mimeType || fallback.mimeType || "image/webp",
  model: doc?.model || fallback.model || null,
  provider: doc?.provider || fallback.provider || "aihorde",
  queuePosition: fallback.queuePosition ?? null,
  waitTime: fallback.waitTime ?? null,
  metrics: doc?.metrics || fallback.metrics || null,
  deduplicated: Boolean(fallback.deduplicated),
  createdAt: doc?.createdAt
    ? new Date(doc.createdAt).toISOString()
    : new Date().toISOString(),
});

export const generateImage = async ({
  prompt,
  style = "digital-art",
  aspectRatio = "1:1",
  quality = "balanced",
  forceRegenerate = false,
  userId,
  onProgress = null,
  signal = null,
}) => {
  const tTotalStart = Date.now();
  const fingerprint = buildImageFingerprint({
    userId,
    prompt,
    style,
    aspectRatio,
    quality,
  });

  // Safe per-user deduplication unless explicit fresh regeneration is requested
  if (userId && !forceRegenerate && typeof AIMedia.findOne === "function") {
    try {
      const existing = await AIMedia.findOne({
        userId,
        type: "image",
        fingerprint,
        url: { $regex: "^https://", $options: "i" },
        createdAt: { $gte: new Date(Date.now() - DEDUP_WINDOW_MS) },
      })
        .sort({ createdAt: -1 })
        .lean();
      if (existing && isGenuineHttpsUrl(existing.url)) {
        return toImageDto(existing, { deduplicated: true });
      }
    } catch {
      // Proceed to fresh generation if cache lookup fails
    }
  }

  const providerResult = await generateAiImage({
    prompt,
    style,
    aspectRatio,
    quality,
    onProgress,
    signal,
  });

  if (typeof onProgress === "function") {
    onProgress({ status: "UPLOADING", queuePosition: 0, waitTimeSec: 0 });
  }

  const uniqueSuffix = crypto.randomBytes(6).toString("hex");
  const publicIdHint = `ai_img_${Date.now()}_${uniqueSuffix}`;
  const uploader = testUploaderOverride || uploadBufferToCloudinary;
  const deleter = testDeleterOverride || deleteFileToCloudinary;

  const tUploadStart = Date.now();
  let uploaded;
  try {
    uploaded = await uploader(providerResult.buffer, {
      folder: "chatty/ai-generated",
      public_id: publicIdHint,
      format: providerResult.format,
    });
  } catch {
    throw new ApiError(
      StatusCodes.BAD_GATEWAY,
      "Failed to store generated image in Cloudinary.",
    );
  }
  const cloudinaryUploadTimeMs = Date.now() - tUploadStart;

  if (!isGenuineHttpsUrl(uploaded?.secure_url)) {
    throw new ApiError(
      StatusCodes.BAD_GATEWAY,
      "Cloudinary storage did not return a valid HTTPS URL.",
    );
  }

  const tDbStart = Date.now();
  const metrics = {
    totalGenerationTimeMs: Date.now() - tTotalStart,
    modelLookupTimeMs: providerResult.metrics?.modelLookupTimeMs ?? null,
    queueWaitTimeMs: providerResult.metrics?.queueWaitTimeMs ?? null,
    inferenceTimeMs: providerResult.metrics?.inferenceTimeMs ?? null,
    downloadTimeMs: providerResult.metrics?.downloadTimeMs ?? null,
    cloudinaryUploadTimeMs,
    databaseSaveTimeMs: null,
  };

  let savedDoc;
  try {
    savedDoc = await AIMedia.create({
      userId,
      type: "image",
      prompt: providerResult.prompt,
      style: providerResult.style,
      aspectRatio: providerResult.aspectRatio,
      quality,
      fingerprint,
      provider: providerResult.provider || "aihorde",
      model: providerResult.model || null,
      url: uploaded.secure_url,
      publicId: uploaded.public_id || publicIdHint,
      dimensions: {
        width: uploaded.width || providerResult.width,
        height: uploaded.height || providerResult.height,
      },
      format: uploaded.format || providerResult.format,
      mimeType: providerResult.mimeType,
      metrics,
    });
  } catch {
    if (uploaded?.public_id) {
      await deleter(uploaded.public_id, "image").catch(() => {});
    }
    throw new ApiError(
      StatusCodes.INTERNAL_SERVER_ERROR,
      "Failed to save generated image metadata.",
    );
  }
  metrics.databaseSaveTimeMs = Date.now() - tDbStart;
  metrics.totalGenerationTimeMs = Date.now() - tTotalStart;

  return toImageDto(savedDoc, {
    imageUrl: uploaded.secure_url,
    publicId: uploaded.public_id,
    prompt: providerResult.prompt,
    style: providerResult.style,
    aspectRatio: providerResult.aspectRatio,
    quality,
    width: providerResult.width,
    height: providerResult.height,
    mimeType: providerResult.mimeType,
    model: providerResult.model,
    provider: providerResult.provider,
    queuePosition: providerResult.queuePosition,
    waitTime: providerResult.waitTime,
    metrics,
  });
};

/**
 * Starts a non-blocking MongoDB-persisted async image generation job with
 * per-user concurrency limits and duplicate-request deduplication.
 */
export const startImageGenerationJob = async ({
  userId,
  prompt,
  style = "digital-art",
  aspectRatio = "1:1",
  quality = "balanced",
  forceRegenerate = false,
}) => {
  const fingerprint = buildImageFingerprint({
    userId,
    prompt,
    style,
    aspectRatio,
    quality,
  });

  // 1. Reuse in-flight identical job for this user if not forceRegenerate
  if (!forceRegenerate) {
    const inFlight = await AIImageJob.findOne({
      userId,
      fingerprint,
      status: { $in: ["PENDING", "QUEUED", "PROCESSING", "UPLOADING"] },
    })
      .sort({ createdAt: -1 })
      .lean();
    if (inFlight) {
      return {
        jobId: inFlight.jobId,
        status: inFlight.status,
        queuePosition: inFlight.queuePosition,
        waitTimeSec: inFlight.waitTimeSec,
        deduplicated: true,
      };
    }
  }

  // 2. Enforce per-user concurrent generation limit
  const activeCount = await AIImageJob.countDocuments({
    userId,
    status: { $in: ["PENDING", "QUEUED", "PROCESSING", "UPLOADING"] },
  });
  if (activeCount >= MAX_CONCURRENT_JOBS_PER_USER) {
    throw new ApiError(
      StatusCodes.TOO_MANY_REQUESTS,
      `Maximum ${MAX_CONCURRENT_JOBS_PER_USER} concurrent image generations allowed per user.`,
    );
  }

  const jobId = `imgjob_${crypto.randomBytes(8).toString("hex")}`;
  await AIImageJob.create({
    jobId,
    userId,
    fingerprint,
    prompt,
    style,
    aspectRatio,
    quality,
    status: "PENDING",
    providerName: "aihorde",
  });

  const controller = new AbortController();
  activeJobControllers.set(jobId, controller);

  // Run generation asynchronously without blocking HTTP response
  setImmediate(async () => {
    try {
      const result = await generateImage({
        prompt,
        style,
        aspectRatio,
        quality,
        forceRegenerate,
        userId,
        signal: controller.signal,
        onProgress: ({ status, queuePosition, waitTimeSec }) => {
          AIImageJob.updateOne(
            { jobId, status: { $nin: ["CANCELLED", "COMPLETED", "FAILED"] } },
            { $set: { status, queuePosition, waitTimeSec } },
          ).catch(() => {});
        },
      });

      await AIImageJob.updateOne(
        { jobId },
        {
          $set: {
            status: "COMPLETED",
            mediaId: mongoose.isValidObjectId(result.id) ? result.id : null,
            imageUrl: result.imageUrl,
            modelName: result.model || null,
            queuePosition: 0,
            waitTimeSec: 0,
            metrics: result.metrics || {},
          },
        },
      );
    } catch (err) {
      const isCancelled = err?.statusCode === 499 || controller.signal.aborted;
      await AIImageJob.updateOne(
        { jobId },
        {
          $set: {
            status: isCancelled ? "CANCELLED" : "FAILED",
            failureReason: err?.message || "Image generation failed.",
          },
        },
      ).catch(() => {});
    } finally {
      activeJobControllers.delete(jobId);
    }
  });

  return {
    jobId,
    status: "PENDING",
    queuePosition: null,
    waitTimeSec: null,
    deduplicated: false,
  };
};

export const getImageGenerationJobStatus = async (userId, jobId) => {
  const job = await AIImageJob.findOne({ jobId, userId }).lean();
  if (!job) {
    throw new ApiError(StatusCodes.NOT_FOUND, "Image generation job not found.");
  }

  let result = null;
  if (job.status === "COMPLETED" && job.mediaId) {
    const media = await AIMedia.findOne({ _id: job.mediaId, userId }).lean();
    if (media && isGenuineHttpsUrl(media.url)) {
      result = toImageDto(media, { metrics: job.metrics });
    }
  } else if (job.status === "COMPLETED" && isGenuineHttpsUrl(job.imageUrl)) {
    result = toImageDto(null, {
      id: job.mediaId ? String(job.mediaId) : job.jobId,
      imageUrl: job.imageUrl,
      prompt: job.prompt,
      style: job.style,
      aspectRatio: job.aspectRatio,
      quality: job.quality,
      model: job.modelName,
      metrics: job.metrics,
    });
  }

  return {
    jobId: job.jobId,
    status: job.status,
    queuePosition: job.queuePosition,
    waitTimeSec: job.waitTimeSec,
    model: job.modelName,
    failureReason: job.failureReason,
    metrics: job.metrics,
    result,
  };
};

export const cancelImageGenerationJob = async (userId, jobId) => {
  const job = await AIImageJob.findOne({ jobId, userId }).lean();
  if (!job) {
    throw new ApiError(StatusCodes.NOT_FOUND, "Image generation job not found.");
  }
  const controller = activeJobControllers.get(jobId);
  if (controller) {
    controller.abort();
  }
  if (!["COMPLETED", "FAILED", "CANCELLED"].includes(job.status)) {
    await AIImageJob.updateOne(
      { jobId, userId },
      { $set: { status: "CANCELLED", failureReason: "Cancelled by user." } },
    );
  }
  return { jobId, status: "CANCELLED" };
};

export const getRecentGeneratedImages = async (userId, limit = 12) => {
  const safeLimit = Math.min(30, Math.max(1, Number(limit) || 12));
  const docs = await AIMedia.find({
    userId,
    type: "image",
    url: { $regex: "^https://", $options: "i" },
  })
    .sort({ createdAt: -1 })
    .limit(safeLimit)
    .lean();

  return docs
    .filter((doc) => isGenuineHttpsUrl(doc.url))
    .map((doc) => toImageDto(doc));
};

export const deleteGeneratedImage = async (userId, id) => {
  if (!mongoose.isValidObjectId(id)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid image ID.");
  }
  const deleted = await AIMedia.findOneAndDelete({
    _id: id,
    userId,
    type: "image",
  }).lean();
  if (!deleted) {
    throw new ApiError(StatusCodes.NOT_FOUND, "Generated image not found.");
  }
  if (deleted.publicId) {
    const deleter = testDeleterOverride || deleteFileToCloudinary;
    await deleter(deleted.publicId, "image").catch(() => {});
  }
  return { id: String(deleted._id), deleted: true };
};

export const downloadGeneratedImage = async (userId, id) => {
  if (!mongoose.isValidObjectId(id)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid image ID.");
  }
  const doc = await AIMedia.findOne({
    _id: id,
    userId,
    type: "image",
  }).lean();

  if (!doc || !isGenuineHttpsUrl(doc.url)) {
    throw new ApiError(StatusCodes.NOT_FOUND, "Generated image not found.");
  }

  let parsed;
  try {
    parsed = new URL(doc.url);
  } catch {
    throw new ApiError(StatusCodes.BAD_GATEWAY, "Stored image URL is invalid.");
  }
  if (parsed.protocol !== "https:" || !parsed.hostname.endsWith("cloudinary.com")) {
    throw new ApiError(StatusCodes.BAD_GATEWAY, "Untrusted image storage origin.");
  }

  const resp = await fetch(doc.url);
  if (!resp.ok) {
    throw new ApiError(StatusCodes.BAD_GATEWAY, "Failed to download image from storage.");
  }
  const buffer = Buffer.from(await resp.arrayBuffer());
  const contentType = doc.mimeType || resp.headers.get("content-type") || "image/png";
  const ext = doc.format || "png";
  return {
    buffer,
    contentType,
    filename: `chatty-ai-${id}.${ext}`,
  };
};

export const generateAvatar = async ({ name = "User", style = "modern", userId }) => {
  const result = await generateAiAvatar({ name, style, userId });

  if (userId) {
    try {
      await AIMedia.create({
        userId,
        type: "avatar",
        prompt: `Avatar for ${name}`,
        url: result.url,
        format: "svg",
      });
    } catch (_e) {}
  }

  return result;
};

export const generateSticker = async ({ prompt, emotion = "happy", userId }) => {
  const result = await generateAiSticker({ prompt, emotion, userId });

  if (userId) {
    try {
      await AIMedia.create({
        userId,
        type: "sticker",
        prompt: result.prompt,
        url: result.url,
        format: "svg",
      });
    } catch (_e) {}
  }

  return result;
};

export const removeBackground = async ({ imageUrl }) => {
  return removeImageBackground({ imageUrl });
};

export const getUserGeneratedMedia = async (userId, type) => {
  const query = { userId };
  if (type) query.type = type;
  return AIMedia.find(query).sort({ createdAt: -1 }).limit(30);
};
