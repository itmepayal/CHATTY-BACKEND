import {
  MAX_NORMAL_FILE_SIZE,
  MAX_MEDIA_FILE_SIZE,
  MAX_VIDEO_SECONDS,
} from "../../messaging/constants/messages.constants.js";

const parsePositiveInt = (raw, fallback) => {
  const num = Number(raw);
  return Number.isFinite(num) && num > 0 ? Math.floor(num) : fallback;
};

export const getStoryMaxImageBytes = () =>
  parsePositiveInt(process.env.STORY_MAX_IMAGE_BYTES, MAX_NORMAL_FILE_SIZE); // default 10MB

export const getStoryMaxVideoBytes = () =>
  parsePositiveInt(process.env.STORY_MAX_VIDEO_BYTES, MAX_MEDIA_FILE_SIZE); // default 50MB

export const getStoryMaxVideoDurationSeconds = () =>
  parsePositiveInt(
    process.env.STORY_MAX_VIDEO_DURATION_SECONDS,
    MAX_VIDEO_SECONDS,
  ); // default 60s

export const getStoryDefaultTtlMs = () =>
  parsePositiveInt(process.env.STORY_TTL_HOURS, 24) * 60 * 60 * 1000;

export const getStoryCleanupIntervalMs = () =>
  parsePositiveInt(process.env.STORY_EXPIRY_CLEANUP_INTERVAL_MS, 5 * 60 * 1000);

export const STORY_MIN_DURATION_SECONDS = 1;
export const STORY_DEFAULT_IMAGE_DURATION_SECONDS = 5;
export const STORY_DEFAULT_VIDEO_DURATION_SECONDS = 15;
export const STORY_MAX_TEXT_LENGTH = 500;
export const STORY_MAX_CAPTION_LENGTH = 300;
export const STORY_ALLOWED_PRIVACY = Object.freeze([
  "everyone",
  "contacts",
  "custom",
  "excluded",
]);

export const STORY_ALLOWED_IMAGE_MIMES = Object.freeze(
  new Set([
    "image/jpeg",
    "image/jpg",
    "image/png",
    "image/webp",
    "image/gif",
  ]),
);

export const STORY_ALLOWED_VIDEO_MIMES = Object.freeze(
  new Set([
    "video/mp4",
    "video/quicktime",
    "video/webm",
    "video/x-m4v",
    "video/m4v",
    "video/x-matroska",
  ]),
);

export const STORY_ALLOWED_IMAGE_EXTS = Object.freeze(
  new Set([".jpg", ".jpeg", ".png", ".webp", ".gif"]),
);

export const STORY_ALLOWED_VIDEO_EXTS = Object.freeze(
  new Set([".mp4", ".mov", ".m4v", ".webm", ".mkv"]),
);
