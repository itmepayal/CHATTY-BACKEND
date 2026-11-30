import { StatusCodes } from "http-status-codes";
import ApiError from "../../../shared/errors/api-error.js";

const DEFAULT_AI_HORDE_URL = "https://aihorde.net/api/v2";
const ANON_API_KEY = "0000000000";
const CLIENT_AGENT = "ChattyAIStudio:1.0:chatty-app";
const MIN_IMAGE_BYTES = 10 * 1024; // 10 KB minimum genuine image
const MAX_PROVIDER_PROMPT_CHARS = 450;
const MODEL_CACHE_TTL_MS = 60_000;

export const QUALITY_PRESETS = {
  fast: {
    steps: 10,
    dimensions: {
      "1:1": { width: 512, height: 512 },
      "16:9": { width: 640, height: 384 },
      "4:3": { width: 576, height: 448 },
      "3:4": { width: 448, height: 576 },
      "9:16": { width: 384, height: 640 },
      "21:9": { width: 768, height: 320 },
    },
    preferredModels: ["Deliberate", "DreamShaper", "stable_diffusion", "AlbedoBase XL (SDXL)"],
  },
  balanced: {
    steps: 18,
    dimensions: {
      "1:1": { width: 512, height: 512 },
      "16:9": { width: 768, height: 448 },
      "4:3": { width: 768, height: 576 },
      "3:4": { width: 576, height: 768 },
      "9:16": { width: 448, height: 768 },
      "21:9": { width: 896, height: 384 },
    },
    preferredModels: ["AlbedoBase XL (SDXL)", "Juggernaut XL", "SDXL 1.0", "DreamShaper", "Deliberate"],
  },
  high: {
    steps: 28,
    dimensions: {
      "1:1": { width: 768, height: 768 },
      "16:9": { width: 896, height: 512 },
      "4:3": { width: 896, height: 640 },
      "3:4": { width: 640, height: 896 },
      "9:16": { width: 512, height: 896 },
      "21:9": { width: 1024, height: 448 },
    },
    preferredModels: ["AlbedoBase XL (SDXL)", "Juggernaut XL", "SDXL 1.0"],
  },
};

export const ASPECT_DIMENSIONS = QUALITY_PRESETS.balanced.dimensions;

export const STYLE_MODIFIERS = {
  "digital-art": "digital art illustration, vibrant lighting, crisp detail",
  "minimalist-vector": "minimalist flat vector graphic, bold geometric shapes",
  "3d-render": "3D octane render, volumetric studio lighting",
  "anime-manga": "anime cel-shaded illustration, expressive linework",
  photorealistic: "photorealistic 85mm photography, natural depth of field",
  cinematic: "cinematic film still, moody color grading, dramatic lighting",
  fantasy: "high-fantasy concept art, atmospheric painterly detail",
  cyberpunk: "cyberpunk neon aesthetic, rain-slicked reflections",
  watercolor: "watercolor painting on textured paper, soft pigment",
  "pixel-art": "crisp retro pixel art, harmonious palette",
};

let cachedModels = null;
let cachedModelsAt = 0;
let testFetchOverride = null;

export const __test__ = {
  setFetch(fn) {
    testFetchOverride = fn;
    cachedModels = null;
    cachedModelsAt = 0;
  },
  resetFetch() {
    testFetchOverride = null;
    cachedModels = null;
    cachedModelsAt = 0;
  },
};

const sleep = (ms, signal) =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) {
      return reject(Object.assign(new Error("Aborted"), { name: "AbortError" }));
    }
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(Object.assign(new Error("Aborted"), { name: "AbortError" }));
    };
    if (signal) signal.addEventListener("abort", onAbort, { once: true });
  });

const isValidBinaryImageMagic = (buf) => {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return false;
  const isPng =
    buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  const isJpeg = buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  const isWebp =
    buf.toString("ascii", 0, 4) === "RIFF" &&
    buf.toString("ascii", 8, 12) === "WEBP";
  return isPng || isJpeg || isWebp;
};

const detectMimeFromMagic = (buf) => {
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return { mimeType: "image/png", format: "png" };
  }
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { mimeType: "image/jpeg", format: "jpg" };
  }
  if (buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") {
    return { mimeType: "image/webp", format: "webp" };
  }
  return null;
};

const getHordeHeaders = () => ({
  apikey: process.env.AI_HORDE_API_KEY?.trim() || ANON_API_KEY,
  "Client-Agent": CLIENT_AGENT,
  "Content-Type": "application/json",
});

/**
 * Fetches active AI Horde image models with a 60s in-memory cache and returns
 * up to 3 compatible models ordered by preset preference + worker count.
 */
export const selectAvailableHordeModels = async ({
  baseUrl,
  headers,
  fetchImpl,
  quality = "balanced",
  signal,
}) => {
  const now = Date.now();
  let models = cachedModels;
  if (!models || now - cachedModelsAt > MODEL_CACHE_TTL_MS) {
    const resp = await fetchImpl(`${baseUrl}/status/models?type=image`, {
      method: "GET",
      headers,
      signal,
    });

    if (!resp.ok) {
      throw new ApiError(
        StatusCodes.BAD_GATEWAY,
        `AI Horde model lookup failed (HTTP ${resp.status}).`,
      );
    }

    const parsed = await resp.json();
    if (!Array.isArray(parsed)) {
      throw new ApiError(
        StatusCodes.BAD_GATEWAY,
        "AI Horde returned an invalid models list.",
      );
    }
    models = parsed;
    cachedModels = parsed;
    cachedModelsAt = now;
  }

  const active = models.filter((m) => Number(m?.count || 0) > 0 && m?.name);
  if (active.length === 0) {
    throw new ApiError(
      StatusCodes.SERVICE_UNAVAILABLE,
      "No free AI Horde volunteer workers are currently available. Please try again shortly.",
    );
  }

  const preset = QUALITY_PRESETS[quality] || QUALITY_PRESETS.balanced;
  const picked = [];
  for (const preferred of preset.preferredModels) {
    const match = active.find(
      (m) => m.name.toLowerCase() === preferred.toLowerCase(),
    );
    if (match && !picked.includes(match.name)) {
      picked.push(match.name);
    }
  }

  if (picked.length === 0) {
    const sorted = [...active].sort((a, b) => (b.count || 0) - (a.count || 0));
    return sorted.slice(0, 3).map((m) => m.name);
  }

  return picked.slice(0, 3);
};

/**
 * Generates a real AI image using AI Horde v2 with quality presets, cached model lookup,
 * adaptive polling, stage-by-stage timing metrics, and binary image validation.
 */
export const generateAiHordeImage = async ({
  prompt,
  style = "digital-art",
  aspectRatio = "1:1",
  quality = "balanced",
  onProgress = null,
  signal: externalSignal = null,
}) => {
  const cleanPrompt = String(prompt || "").trim();
  if (!cleanPrompt) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Prompt is required.");
  }

  const preset = QUALITY_PRESETS[quality] || QUALITY_PRESETS.balanced;
  const modifier = STYLE_MODIFIERS[style] || STYLE_MODIFIERS["digital-art"];
  const dims = preset.dimensions[aspectRatio] || preset.dimensions["1:1"];
  const trimmedForProvider = cleanPrompt.slice(0, MAX_PROVIDER_PROMPT_CHARS).trim();
  const providerPrompt = `${trimmedForProvider}, ${modifier}`;

  const baseUrl = (process.env.AI_HORDE_API_URL || DEFAULT_AI_HORDE_URL)
    .trim()
    .replace(/\/+$/, "");
  const timeoutMs = Math.max(
    5000,
    Number(process.env.AI_HORDE_TIMEOUT_MS) || 120000,
  );
  const minPollMs = Math.max(
    10,
    Number(process.env.AI_HORDE_POLL_INTERVAL_MS) || 1200,
  );

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      clearTimeout(timer);
      throw new ApiError(499, "Image generation request was cancelled.");
    }
    externalSignal.addEventListener("abort", onExternalAbort, { once: true });
  }

  const fetchImpl = testFetchOverride || globalThis.fetch;
  const headers = getHordeHeaders();
  let jobId = null;

  const tStart = Date.now();
  let modelLookupTimeMs = 0;
  let queueWaitTimeMs = 0;
  let inferenceTimeMs = 0;
  let downloadTimeMs = 0;

  try {
    // 1. Model lookup (cached 60s)
    const tLookupStart = Date.now();
    const selectedModels = await selectAvailableHordeModels({
      baseUrl,
      headers,
      fetchImpl,
      quality,
      signal: controller.signal,
    });
    modelLookupTimeMs = Date.now() - tLookupStart;

    // 2. Submit async generation job
    const submitResp = await fetchImpl(`${baseUrl}/generate/async`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        prompt: providerPrompt,
        params: {
          width: dims.width,
          height: dims.height,
          steps: preset.steps,
          n: 1,
          sampler_name: "k_euler_a",
        },
        nsfw: false,
        censor_nsfw: true,
        r2: true,
        models: selectedModels,
      }),
      signal: controller.signal,
    });

    if (!submitResp.ok) {
      const errText = await submitResp.text().catch(() => "");
      console.error("[AI Horde Submit Error]", {
        status: submitResp.status,
        body: errText.slice(0, 300),
      });
      if (submitResp.status === 429) {
        throw new ApiError(
          StatusCodes.TOO_MANY_REQUESTS,
          "AI Horde rate limit reached. Please wait a moment and try again.",
        );
      }
      if (submitResp.status === 401 || submitResp.status === 403) {
        throw new ApiError(
          StatusCodes.UNAUTHORIZED,
          "AI Horde API key is invalid or unauthorized.",
        );
      }
      throw new ApiError(
        StatusCodes.BAD_GATEWAY,
        `AI Horde rejected image job (HTTP ${submitResp.status}).`,
      );
    }

    const submitData = await submitResp.json();
    jobId = submitData?.id;
    if (!jobId) {
      throw new ApiError(
        StatusCodes.BAD_GATEWAY,
        "AI Horde did not return a generation job ID.",
      );
    }

    // 3. Adaptive status polling
    const tPollStart = Date.now();
    let processingStartedAt = null;
    let lastQueuePosition = null;
    let lastWaitTime = null;

    while (true) {
      const checkResp = await fetchImpl(`${baseUrl}/generate/check/${jobId}`, {
        method: "GET",
        headers,
        signal: controller.signal,
      });

      if (!checkResp.ok) {
        throw new ApiError(
          StatusCodes.BAD_GATEWAY,
          `AI Horde status check failed (HTTP ${checkResp.status}).`,
        );
      }

      const checkData = await checkResp.json();
      lastQueuePosition = checkData?.queue_position ?? lastQueuePosition;
      lastWaitTime = checkData?.wait_time ?? lastWaitTime;

      if (checkData?.processing > 0 && !processingStartedAt) {
        processingStartedAt = Date.now();
        queueWaitTimeMs = processingStartedAt - tPollStart;
      }

      if (typeof onProgress === "function") {
        onProgress({
          status: checkData?.processing > 0 ? "PROCESSING" : "QUEUED",
          queuePosition: lastQueuePosition,
          waitTimeSec: lastWaitTime,
        });
      }

      if (checkData?.faulted) {
        throw new ApiError(
          StatusCodes.BAD_GATEWAY,
          "AI Horde worker encountered an error processing this image.",
        );
      }
      if (checkData?.is_possible === false) {
        throw new ApiError(
          StatusCodes.SERVICE_UNAVAILABLE,
          "No AI Horde workers can currently fulfill these image parameters.",
        );
      }
      if (checkData?.done) {
        if (!processingStartedAt) {
          queueWaitTimeMs = Date.now() - tPollStart;
          inferenceTimeMs = 0;
        } else {
          inferenceTimeMs = Date.now() - processingStartedAt;
        }
        break;
      }

      const adaptiveMs = Math.min(
        4500,
        Math.max(minPollMs, Math.round((Number(lastWaitTime) || 3) * 350)),
      );
      await sleep(adaptiveMs, controller.signal);
    }

    // 4. Fetch final generation payload
    const tDownloadStart = Date.now();
    const statusResp = await fetchImpl(`${baseUrl}/generate/status/${jobId}`, {
      method: "GET",
      headers,
      signal: controller.signal,
    });
    if (!statusResp.ok) {
      throw new ApiError(
        StatusCodes.BAD_GATEWAY,
        `AI Horde result fetch failed (HTTP ${statusResp.status}).`,
      );
    }

    const statusData = await statusResp.json();
    const gen = Array.isArray(statusData?.generations)
      ? statusData.generations[0]
      : null;

    if (!gen?.img || gen?.censored) {
      throw new ApiError(
        StatusCodes.BAD_GATEWAY,
        gen?.censored
          ? "Generated image was filtered by AI Horde safety checks."
          : "AI Horde did not return an image result.",
      );
    }

    // 5. Retrieve binary buffer
    let buffer;
    let headerMime = "";
    if (/^https:\/\//i.test(gen.img)) {
      const imgResp = await fetchImpl(gen.img, {
        method: "GET",
        signal: controller.signal,
      });
      if (!imgResp.ok) {
        throw new ApiError(
          StatusCodes.BAD_GATEWAY,
          `Failed to download generated image from AI Horde storage (HTTP ${imgResp.status}).`,
        );
      }
      headerMime = String(imgResp.headers?.get?.("content-type") || "")
        .split(";")[0]
        .trim()
        .toLowerCase();
      if (headerMime && (!headerMime.startsWith("image/") || headerMime === "image/svg+xml")) {
        throw new ApiError(
          StatusCodes.BAD_GATEWAY,
          "AI Horde returned an invalid non-raster content type.",
        );
      }
      buffer = Buffer.from(await imgResp.arrayBuffer());
    } else if (/^data:image\/svg/i.test(gen.img)) {
      throw new ApiError(
        StatusCodes.BAD_GATEWAY,
        "Rejected SVG payload from image provider.",
      );
    } else {
      const base64Clean = gen.img.replace(/^data:image\/[a-z0-9+]+;base64,/i, "");
      buffer = Buffer.from(base64Clean, "base64");
    }
    downloadTimeMs = Date.now() - tDownloadStart;

    if (!buffer || buffer.length < MIN_IMAGE_BYTES) {
      throw new ApiError(
        StatusCodes.BAD_GATEWAY,
        "AI Horde returned an empty or undersized image payload.",
      );
    }

    if (!isValidBinaryImageMagic(buffer)) {
      throw new ApiError(
        StatusCodes.BAD_GATEWAY,
        "AI Horde response failed binary image header verification.",
      );
    }

    const detected = detectMimeFromMagic(buffer);
    return {
      buffer,
      mimeType: detected?.mimeType || headerMime || "image/webp",
      format: detected?.format || "webp",
      model: gen.model || selectedModels[0],
      provider: "aihorde",
      quality,
      queuePosition: lastQueuePosition,
      waitTime: lastWaitTime,
      prompt: cleanPrompt,
      providerPrompt,
      style,
      aspectRatio,
      width: dims.width,
      height: dims.height,
      metrics: {
        modelLookupTimeMs,
        queueWaitTimeMs,
        inferenceTimeMs,
        downloadTimeMs,
        providerTotalMs: Date.now() - tStart,
      },
    };
  } catch (err) {
    if (err instanceof ApiError) {
      throw err;
    }
    if (timedOut) {
      if (jobId) {
        fetchImpl(`${baseUrl}/generate/status/${jobId}`, {
          method: "DELETE",
          headers,
        }).catch(() => {});
      }
      throw new ApiError(
        StatusCodes.GATEWAY_TIMEOUT,
        "AI Horde generation timed out in queue. Please try again.",
      );
    }
    if (err?.name === "AbortError" || externalSignal?.aborted) {
      if (jobId) {
        fetchImpl(`${baseUrl}/generate/status/${jobId}`, {
          method: "DELETE",
          headers,
        }).catch(() => {});
      }
      throw new ApiError(499, "Image generation request was cancelled.");
    }
    throw new ApiError(
      StatusCodes.BAD_GATEWAY,
      "Unable to reach AI Horde image generation service.",
    );
  } finally {
    clearTimeout(timer);
    if (externalSignal) externalSignal.removeEventListener("abort", onExternalAbort);
  }
};
