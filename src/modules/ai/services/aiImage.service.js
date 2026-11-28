import {
  generateAiImage,
  generateAiAvatar,
  generateAiSticker,
  removeImageBackground,
} from "../providers/image.provider.js";
import { AIMedia } from "../models/ai-media.model.js";

export const generateImage = async ({
  prompt,
  style = "digital_art",
  aspectRatio = "1:1",
  userId,
}) => {
  const result = await generateAiImage({ prompt, style, aspectRatio, userId });

  if (userId) {
    try {
      await AIMedia.create({
        userId,
        type: "image",
        prompt: result.prompt,
        url: result.url,
        publicId: result.publicId,
        format: "png",
      });
    } catch (_e) {}
  }

  return result;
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

export const removeBackground = async ({ imageUrl, userId }) => {
  return removeImageBackground({ imageUrl });
};

export const getUserGeneratedMedia = async (userId, type) => {
  const query = { userId };
  if (type) query.type = type;
  return AIMedia.find(query).sort({ createdAt: -1 }).limit(30);
};
