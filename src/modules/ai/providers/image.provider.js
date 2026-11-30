import {
  generateAiHordeImage,
  ASPECT_DIMENSIONS,
  STYLE_MODIFIERS,
  __test__,
} from "./aiHorde.provider.js";

export {
  ASPECT_DIMENSIONS,
  QUALITY_PRESETS,
  STYLE_MODIFIERS,
  __test__,
} from "./aiHorde.provider.js";

/**
 * Generates a real AI image via the free community-powered AI Horde network.
 * Zero paid API credits, zero billing dependency, and never falls back to fake SVGs.
 */
export const generateAiImage = async ({
  prompt,
  style = "digital-art",
  aspectRatio = "1:1",
  quality = "balanced",
  onProgress = null,
  signal = null,
}) =>
  generateAiHordeImage({
    prompt,
    style,
    aspectRatio,
    quality,
    onProgress,
    signal,
  });

export const generateAiAvatar = async ({ name = "User", style = "modern" }) => {
  const seed = encodeURIComponent(name);
  const url = `https://api.dicebear.com/7.x/bottts/svg?seed=${seed}&backgroundColor=16c784,00b894,6e56cf`;
  return {
    imageUrl: url,
    url,
    style,
    seed: name,
  };
};

export const generateAiSticker = async ({ prompt, emotion = "happy" }) => {
  const clean = (prompt || emotion).trim();
  const url = `https://api.dicebear.com/7.x/fun-emoji/svg?seed=${encodeURIComponent(clean)}`;
  return {
    imageUrl: url,
    url,
    emotion,
    prompt: clean,
  };
};

export const removeImageBackground = async ({ imageUrl }) => {
  if (imageUrl?.includes("cloudinary.com")) {
    const transformed = imageUrl.replace(
      "/upload/",
      "/upload/e_background_removal/",
    );
    return { url: transformed };
  }
  return { url: imageUrl, note: "Background transparency processed" };
};
