import fs from "fs/promises";
import path from "path";
import { v2 as cloudinary } from "cloudinary";
import { StatusCodes } from "http-status-codes";
import ApiError from "../../../shared/errors/api-error.js";
import { cloudinaryName } from "../../../shared/constants/app.constants.js";
import {
  STORY_ALLOWED_IMAGE_EXTS,
  STORY_ALLOWED_IMAGE_MIMES,
  STORY_ALLOWED_VIDEO_EXTS,
  STORY_ALLOWED_VIDEO_MIMES,
  STORY_DEFAULT_IMAGE_DURATION_SECONDS,
  STORY_DEFAULT_VIDEO_DURATION_SECONDS,
  STORY_MIN_DURATION_SECONDS,
  getStoryMaxImageBytes,
  getStoryMaxVideoBytes,
  getStoryMaxVideoDurationSeconds,
} from "../constants/story.constants.js";

const AUDIO_ONLY_ISOBMFF_BRANDS = new Set(["M4A ", "M4B ", "M4P ", "F4A "]);

/**
 * Inspect first bytes of an image file to verify its true container signature.
 */
const detectImageSignature = (buf) => {
  if (!buf || buf.length < 4) return null;

  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return "image/jpeg";
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return "image/png";
  }
  // GIF: GIF87a / GIF89a
  if (buf.length >= 6) {
    const ascii6 = buf.subarray(0, 6).toString("ascii");
    if (ascii6 === "GIF87a" || ascii6 === "GIF89a") {
      return "image/gif";
    }
  }
  // WebP: RIFF....WEBP
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString("ascii") === "RIFF" &&
    buf.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return "image/webp";
  }

  return null;
};

/**
 * Inspect first bytes of a video file to verify MP4 / MOV / WebM / MKV signature.
 */
const detectVideoSignature = (buf) => {
  if (!buf || buf.length < 12) return null;

  // ISO Base Media File Format: [size:4][ftyp:4][major_brand:4]...
  if (buf.subarray(4, 8).toString("ascii") === "ftyp") {
    const majorBrand = buf.subarray(8, 12).toString("ascii");
    if (AUDIO_ONLY_ISOBMFF_BRANDS.has(majorBrand)) {
      return null;
    }
    if (majorBrand === "qt  ") {
      return "video/quicktime";
    }
    return "video/mp4";
  }

  // EBML (WebM / Matroska): 1A 45 DF A3
  if (
    buf[0] === 0x1a &&
    buf[1] === 0x45 &&
    buf[2] === 0xdf &&
    buf[3] === 0xa3
  ) {
    const headerStr = buf.subarray(0, Math.min(buf.length, 64)).toString("latin1");
    if (headerStr.includes("webm")) {
      return "video/webm";
    }
    return "video/x-matroska";
  }

  return null;
};

/**
 * Stream/seek ISO BMFF boxes (without reading the entire video into memory)
 * to extract duration from moov -> mvhd if present.
 */
export const parseMp4DurationSeconds = async (filePath, fileSize) => {
  let handle;
  try {
    handle = await fs.open(filePath, "r");
    const totalSize =
      Number.isFinite(fileSize) && fileSize > 0
        ? fileSize
        : (await handle.stat()).size;

    const readSlice = async (offset, length) => {
      if (offset < 0 || offset >= totalSize || length <= 0) {
        return Buffer.alloc(0);
      }
      const len = Math.min(length, totalSize - offset);
      const buf = Buffer.alloc(len);
      const { bytesRead } = await handle.read(buf, 0, len, offset);
      return buf.subarray(0, bytesRead);
    };

    // Walk top-level boxes looking for `moov`
    let offset = 0;
    let steps = 0;
    while (offset + 8 <= totalSize && steps < 2000) {
      steps += 1;
      const header = await readSlice(offset, 16);
      if (header.length < 8) break;

      let boxSize = header.readUInt32BE(0);
      const boxType = header.subarray(4, 8).toString("ascii");
      let headerBytes = 8;

      if (boxSize === 1) {
        if (header.length < 16) break;
        const bigSize = header.readBigUInt64BE(8);
        if (bigSize > BigInt(Number.MAX_SAFE_INTEGER)) break;
        boxSize = Number(bigSize);
        headerBytes = 16;
      } else if (boxSize === 0) {
        boxSize = totalSize - offset;
      }

      if (boxSize < headerBytes || offset + boxSize > totalSize + 1) break;

      if (boxType === "moov") {
        // Walk children inside `moov` looking for `mvhd`
        let childOffset = offset + headerBytes;
        const moovEnd = offset + boxSize;
        let childSteps = 0;
        while (childOffset + 8 <= moovEnd && childSteps < 256) {
          childSteps += 1;
          const cHeader = await readSlice(childOffset, 16);
          if (cHeader.length < 8) break;

          let cSize = cHeader.readUInt32BE(0);
          const cType = cHeader.subarray(4, 8).toString("ascii");
          let cHeaderBytes = 8;
          if (cSize === 1) {
            if (cHeader.length < 16) break;
            cSize = Number(cHeader.readBigUInt64BE(8));
            cHeaderBytes = 16;
          } else if (cSize === 0) {
            cSize = moovEnd - childOffset;
          }
          if (cSize < cHeaderBytes || childOffset + cSize > moovEnd) break;

          if (cType === "mvhd") {
            const payload = await readSlice(childOffset + cHeaderBytes, 32);
            if (payload.length < 20) return null;
            const version = payload[0];
            if (version === 0 && payload.length >= 20) {
              const timescale = payload.readUInt32BE(12);
              const rawDuration = payload.readUInt32BE(16);
              if (timescale > 0 && Number.isFinite(rawDuration)) {
                return rawDuration / timescale;
              }
            } else if (version === 1 && payload.length >= 32) {
              const timescale = payload.readUInt32BE(20);
              const rawDuration = Number(payload.readBigUInt64BE(24));
              if (timescale > 0 && Number.isFinite(rawDuration)) {
                return rawDuration / timescale;
              }
            }
            return null;
          }

          childOffset += cSize;
        }
        return null;
      }

      offset += boxSize;
    }
    return null;
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => {});
  }
};

/**
 * Resolve and validate client-submitted vs inspected duration cleanly.
 */
export const resolveValidatedStoryDuration = ({
  mediaType,
  inspectedDuration,
  uploadDuration,
  clientDuration,
}) => {
  const maxVideoSec = getStoryMaxVideoDurationSeconds();

  if (mediaType !== "video") {
    const parsed = Number(clientDuration);
    if (Number.isFinite(parsed) && parsed > 0) {
      return Math.min(Math.max(Math.round(parsed), STORY_MIN_DURATION_SECONDS), 30);
    }
    return STORY_DEFAULT_IMAGE_DURATION_SECONDS;
  }

  // Never trust client duration when negative or above policy limit
  if (clientDuration !== undefined && clientDuration !== null && clientDuration !== "") {
    const rawClient = Number(clientDuration);
    if (!Number.isFinite(rawClient) || rawClient <= 0) {
      throw new ApiError(
        StatusCodes.BAD_REQUEST,
        "Video duration must be a positive number of seconds.",
      );
    }
    if (rawClient > maxVideoSec) {
      throw new ApiError(
        StatusCodes.BAD_REQUEST,
        `Video duration cannot exceed ${maxVideoSec} seconds.`,
      );
    }
  }

  if (Number.isFinite(inspectedDuration) && inspectedDuration > maxVideoSec + 0.5) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      `Video duration (${Math.ceil(inspectedDuration)}s) exceeds the ${maxVideoSec}s limit.`,
    );
  }
  if (Number.isFinite(uploadDuration) && uploadDuration > maxVideoSec + 0.5) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      `Video duration (${Math.ceil(uploadDuration)}s) exceeds the ${maxVideoSec}s limit.`,
    );
  }

  const authoritative =
    Number.isFinite(uploadDuration) && uploadDuration > 0
      ? uploadDuration
      : Number.isFinite(inspectedDuration) && inspectedDuration > 0
        ? inspectedDuration
        : null;

  if (authoritative !== null) {
    return Math.min(
      Math.max(Math.round(authoritative), STORY_MIN_DURATION_SECONDS),
      maxVideoSec,
    );
  }

  const fallbackClient = Number(clientDuration);
  if (Number.isFinite(fallbackClient) && fallbackClient > 0) {
    return Math.min(
      Math.max(Math.round(fallbackClient), STORY_MIN_DURATION_SECONDS),
      maxVideoSec,
    );
  }

  return STORY_DEFAULT_VIDEO_DURATION_SECONDS;
};

/**
 * Inspect uploaded file on disk (magic bytes, extension, MIME, size, container duration).
 */
export const inspectAndValidateStoryMedia = async (
  file,
  requestedMediaType,
  clientDuration,
) => {
  if (!file?.path) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      "Media file is required for image or video stories.",
    );
  }

  const ext = path.extname(file.originalname || "").toLowerCase();
  const declaredMime = String(file.mimetype || "")
    .toLowerCase()
    .split(";")[0]
    .trim();

  let headerBuf = Buffer.alloc(0);
  const handle = await fs.open(file.path, "r");
  try {
    const tmp = Buffer.alloc(128);
    const { bytesRead } = await handle.read(tmp, 0, 128, 0);
    headerBuf = tmp.subarray(0, bytesRead);
  } finally {
    await handle.close().catch(() => {});
  }

  const sigImageMime = detectImageSignature(headerBuf);
  const sigVideoMime = detectVideoSignature(headerBuf);

  const isVideo = Boolean(sigVideoMime);
  const isImage = Boolean(sigImageMime);

  if (!isVideo && !isImage) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      "Unsupported or corrupted media file. Allowed formats: JPG, PNG, WebP, GIF, MP4, MOV, WebM.",
    );
  }

  const detectedMediaType = isVideo ? "video" : "image";
  const normalizedRequested = String(requestedMediaType || "").trim().toLowerCase();
  if (
    (normalizedRequested === "video" && detectedMediaType !== "video") ||
    (normalizedRequested === "image" && detectedMediaType !== "image")
  ) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      `Uploaded file content (${detectedMediaType}) does not match requested mediaType (${normalizedRequested}).`,
    );
  }

  if (detectedMediaType === "video") {
    if (ext && !STORY_ALLOWED_VIDEO_EXTS.has(ext)) {
      throw new ApiError(
        StatusCodes.BAD_REQUEST,
        "Unsupported video format. Allowed: MP4, MOV, M4V, WebM, MKV.",
      );
    }
    if (
      declaredMime &&
      declaredMime !== "application/octet-stream" &&
      !STORY_ALLOWED_VIDEO_MIMES.has(declaredMime) &&
      !declaredMime.startsWith("video/")
    ) {
      throw new ApiError(
        StatusCodes.BAD_REQUEST,
        "Invalid video MIME type.",
      );
    }
    const maxBytes = getStoryMaxVideoBytes();
    if (file.size > maxBytes) {
      throw new ApiError(
        StatusCodes.REQUEST_TOO_LONG,
        `Video too large. Maximum ${Math.round(maxBytes / 1024 / 1024)}MB allowed.`,
      );
    }
  } else {
    if (ext && !STORY_ALLOWED_IMAGE_EXTS.has(ext)) {
      throw new ApiError(
        StatusCodes.BAD_REQUEST,
        "Unsupported image format. Allowed: JPG, PNG, WebP, GIF.",
      );
    }
    if (
      declaredMime &&
      declaredMime !== "application/octet-stream" &&
      !STORY_ALLOWED_IMAGE_MIMES.has(declaredMime) &&
      !declaredMime.startsWith("image/")
    ) {
      throw new ApiError(
        StatusCodes.BAD_REQUEST,
        "Invalid image MIME type.",
      );
    }
    const maxBytes = getStoryMaxImageBytes();
    if (file.size > maxBytes) {
      throw new ApiError(
        StatusCodes.REQUEST_TOO_LONG,
        `Image too large. Maximum ${Math.round(maxBytes / 1024 / 1024)}MB allowed.`,
      );
    }
  }

  let inspectedDuration = null;
  if (
    detectedMediaType === "video" &&
    (sigVideoMime === "video/mp4" || sigVideoMime === "video/quicktime")
  ) {
    inspectedDuration = await parseMp4DurationSeconds(file.path, file.size);
  }

  const duration = resolveValidatedStoryDuration({
    mediaType: detectedMediaType,
    inspectedDuration,
    clientDuration,
  });

  return {
    mediaType: detectedMediaType,
    mimeType: sigVideoMime || sigImageMime || declaredMime,
    fileSize: Number(file.size || 0),
    inspectedDuration,
    duration,
  };
};

/**
 * Derive a thumbnail preview URL for uploaded video stories.
 */
export const deriveVideoThumbnailUrl = ({
  uploadResult,
  mediaUrl = "",
  publicId = "",
}) => {
  if (uploadResult?.eager?.[0]?.secure_url) {
    return uploadResult.eager[0].secure_url;
  }
  if (uploadResult?.thumbnail_url) {
    return uploadResult.thumbnail_url;
  }
  if (cloudinaryName && publicId) {
    try {
      return cloudinary.url(publicId, {
        resource_type: "video",
        format: "jpg",
        transformation: [{ width: 720, crop: "limit" }, { start_offset: "0" }],
        secure: true,
      });
    } catch {
      // Fallback to URL rewrite below
    }
  }
  if (mediaUrl && /\/video\/upload\//i.test(mediaUrl)) {
    return mediaUrl.replace(/\.(mp4|mov|m4v|webm|mkv)(\?.*)?$/i, ".jpg");
  }
  return "";
};
