import { z } from "zod";
import { StatusCodes } from "http-status-codes";
import ApiError from "../../../shared/errors/api-error.js";
import {
  ALLOWED_TONES,
  AI_LIMITS,
  AI_ERROR_MESSAGES,
} from "../constants/ai.constants.js";

export const correctBodySchema = z.object({
  text: z
    .string({ required_error: AI_ERROR_MESSAGES.TEXT_REQUIRED })
    .trim()
    .min(1, AI_ERROR_MESSAGES.TEXT_REQUIRED)
    .max(AI_LIMITS.MAX_TEXT_LENGTH, AI_ERROR_MESSAGES.TEXT_TOO_LONG),
});

export const rewriteBodySchema = z.object({
  text: z
    .string({ required_error: AI_ERROR_MESSAGES.TEXT_REQUIRED })
    .trim()
    .min(1, AI_ERROR_MESSAGES.TEXT_REQUIRED)
    .max(AI_LIMITS.MAX_TEXT_LENGTH, AI_ERROR_MESSAGES.TEXT_TOO_LONG),
  tone: z
    .string({ required_error: AI_ERROR_MESSAGES.INVALID_TONE })
    .trim()
    .toLowerCase()
    .refine((val) => ALLOWED_TONES.includes(val), {
      message: AI_ERROR_MESSAGES.INVALID_TONE,
    }),
});

export const hinglishBodySchema = z.object({
  text: z
    .string({ required_error: AI_ERROR_MESSAGES.TEXT_REQUIRED })
    .trim()
    .min(1, AI_ERROR_MESSAGES.TEXT_REQUIRED)
    .max(AI_LIMITS.MAX_TEXT_LENGTH, AI_ERROR_MESSAGES.TEXT_TOO_LONG),
});

export const chatbotMessageSchema = z.object({
  role: z.enum(["user", "assistant"], {
    errorMap: () => ({ message: AI_ERROR_MESSAGES.INVALID_ROLE }),
  }),
  content: z
    .string({ required_error: AI_ERROR_MESSAGES.MESSAGE_EMPTY })
    .trim()
    .min(1, AI_ERROR_MESSAGES.MESSAGE_EMPTY)
    .max(AI_LIMITS.MAX_MESSAGE_LENGTH, AI_ERROR_MESSAGES.MESSAGE_TOO_LONG),
});

export const chatbotBodySchema = z
  .object({
    messages: z
      .array(chatbotMessageSchema, {
        required_error: AI_ERROR_MESSAGES.MESSAGES_REQUIRED,
      })
      .min(1, AI_ERROR_MESSAGES.MESSAGES_REQUIRED)
      .max(
        AI_LIMITS.MAX_CHAT_MESSAGES,
        AI_ERROR_MESSAGES.MAX_MESSAGES_EXCEEDED,
      ),
  })
  .refine(
    (data) => {
      const lastMsg = data.messages[data.messages.length - 1];
      return lastMsg && lastMsg.role === "user";
    },
    {
      message: AI_ERROR_MESSAGES.LAST_MESSAGE_USER,
      path: ["messages"],
    },
  );

export const validateCorrectBody = (req, _res, next) => {
  const text = req.body?.text;
  if (typeof text !== "string" || !text.trim()) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      AI_ERROR_MESSAGES.TEXT_REQUIRED,
    );
  }
  if (text.trim().length > AI_LIMITS.MAX_TEXT_LENGTH) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      AI_ERROR_MESSAGES.TEXT_TOO_LONG,
    );
  }
  req.body.text = text.trim();
  next();
};

export const validateRewriteBody = (req, _res, next) => {
  const text = req.body?.text;
  if (typeof text !== "string" || !text.trim()) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      AI_ERROR_MESSAGES.TEXT_REQUIRED,
    );
  }
  if (text.trim().length > AI_LIMITS.MAX_TEXT_LENGTH) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      AI_ERROR_MESSAGES.TEXT_TOO_LONG,
    );
  }

  const rawTone = req.body?.tone;
  if (typeof rawTone !== "string") {
    throw new ApiError(StatusCodes.BAD_REQUEST, AI_ERROR_MESSAGES.INVALID_TONE);
  }
  const cleanTone = rawTone.trim().toLowerCase();
  if (!ALLOWED_TONES.includes(cleanTone)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, AI_ERROR_MESSAGES.INVALID_TONE);
  }

  req.body.text = text.trim();
  req.body.tone = cleanTone;
  next();
};

export const validateHinglishBody = (req, _res, next) => {
  const text = req.body?.text;
  if (typeof text !== "string" || !text.trim()) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      AI_ERROR_MESSAGES.TEXT_REQUIRED,
    );
  }
  if (text.trim().length > AI_LIMITS.MAX_TEXT_LENGTH) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      AI_ERROR_MESSAGES.TEXT_TOO_LONG,
    );
  }
  req.body.text = text.trim();
  next();
};

export const validateChatbotBody = (req, _res, next) => {
  const messages = req.body?.messages;
  if (!Array.isArray(messages) || messages.length === 0) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      AI_ERROR_MESSAGES.MESSAGES_REQUIRED,
    );
  }

  if (messages.length > AI_LIMITS.MAX_CHAT_MESSAGES) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      AI_ERROR_MESSAGES.MAX_MESSAGES_EXCEEDED,
    );
  }

  for (const m of messages) {
    if (!m || typeof m !== "object") {
      throw new ApiError(
        StatusCodes.BAD_REQUEST,
        "Each message must be an object.",
      );
    }
    if (m.role !== "user" && m.role !== "assistant") {
      throw new ApiError(
        StatusCodes.BAD_REQUEST,
        AI_ERROR_MESSAGES.INVALID_ROLE,
      );
    }
    if (typeof m.content !== "string" || !m.content.trim()) {
      throw new ApiError(
        StatusCodes.BAD_REQUEST,
        AI_ERROR_MESSAGES.MESSAGE_EMPTY,
      );
    }
    if (m.content.trim().length > AI_LIMITS.MAX_MESSAGE_LENGTH) {
      throw new ApiError(
        StatusCodes.BAD_REQUEST,
        AI_ERROR_MESSAGES.MESSAGE_TOO_LONG,
      );
    }
  }

  const lastMessage = messages[messages.length - 1];
  if (lastMessage.role !== "user") {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      AI_ERROR_MESSAGES.LAST_MESSAGE_USER,
    );
  }

  next();
};

const STYLE_ALIAS_MAP = {
  "digital-art": "digital-art",
  digital_art: "digital-art",
  "minimalist-vector": "minimalist-vector",
  vector: "minimalist-vector",
  "3d-render": "3d-render",
  "3d": "3d-render",
  "anime-manga": "anime-manga",
  anime: "anime-manga",
  photorealistic: "photorealistic",
  photo: "photorealistic",
  cinematic: "cinematic",
  fantasy: "fantasy",
  cyberpunk: "cyberpunk",
  watercolor: "watercolor",
  "pixel-art": "pixel-art",
  pixel: "pixel-art",
};

const ALLOWED_ASPECT_RATIOS = new Set(["1:1", "16:9", "4:3", "3:4", "9:16", "21:9"]);
const ALLOWED_QUALITIES = new Set(["fast", "balanced", "high"]);

export const validateGenerateImageBody = (req, _res, next) => {
  const rawPrompt = req.body?.prompt;
  if (typeof rawPrompt !== "string" || !rawPrompt.trim()) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      "Prompt is required and cannot be empty.",
    );
  }
  const prompt = rawPrompt.trim();
  if (prompt.length > 2000) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      "Prompt must be 2000 characters or fewer.",
    );
  }

  const rawStyle = String(req.body?.style || "digital-art").trim().toLowerCase();
  const normalizedStyle = STYLE_ALIAS_MAP[rawStyle];
  if (!normalizedStyle) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      "Invalid style. Allowed values: digital-art, minimalist-vector, 3d-render, anime-manga, photorealistic, cinematic, fantasy, cyberpunk, watercolor, pixel-art.",
    );
  }

  const aspectRatio = String(req.body?.aspectRatio || "1:1").trim();
  if (!ALLOWED_ASPECT_RATIOS.has(aspectRatio)) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      "Invalid aspectRatio. Allowed values: 1:1, 16:9, 4:3, 3:4, 9:16, 21:9.",
    );
  }

  const quality = String(req.body?.quality || "balanced").trim().toLowerCase();
  if (!ALLOWED_QUALITIES.has(quality)) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      "Invalid quality preset. Allowed values: fast, balanced, high.",
    );
  }

  req.body.prompt = prompt;
  req.body.style = normalizedStyle;
  req.body.aspectRatio = aspectRatio;
  req.body.quality = quality;
  req.body.forceRegenerate = Boolean(req.body?.forceRegenerate);
  next();
};
