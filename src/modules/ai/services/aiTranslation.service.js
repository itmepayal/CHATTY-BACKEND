import { generateGeminiContent } from "../providers/gemini.provider.js";
import { runLocalHinglish } from "../providers/local-linguistic.provider.js";
import { geminiApiKey } from "../../../shared/constants/app.constants.js";
import { SYSTEM_PROMPTS } from "../constants/ai-prompts.constants.js";

const LANGUAGE_NAMES = {
  es: "Spanish",
  fr: "French",
  de: "German",
  hi: "Hindi",
  it: "Italian",
  pt: "Portuguese",
  ru: "Russian",
  zh: "Chinese",
  ja: "Japanese",
  ar: "Arabic",
  en: "English",
};

export const translateMessage = async ({ text, targetLanguage = "en" }) => {
  const clean = (text || "").trim();
  if (!clean) return { original: "", translated: "", targetLanguage };

  const targetLangName = LANGUAGE_NAMES[targetLanguage] || targetLanguage;

  if (geminiApiKey) {
    try {
      const output = await generateGeminiContent({
        systemPrompt: `You are an expert translator. Translate the text into ${targetLangName}. Preserve emojis, usernames, and tone. Output strictly the translated text.`,
        input: clean,
      });
      return { original: clean, translated: output.trim(), targetLanguage };
    } catch (error) { throw error; }
  }

  // Fast Hinglish translation if target is English
  if (targetLanguage === "en") {
    const translated = runLocalHinglish(clean);
    return { original: clean, translated, targetLanguage, mode: "local" };
  }

  throw Object.assign(new Error("Translation is unavailable until a Gemini provider is configured."), { statusCode: 503, code: "PROVIDER_UNCONFIGURED" });
};

export const detectLanguage = async (text) => {
  const clean = (text || "").trim();
  if (!clean) return { language: "en", confidence: 1.0 };

  const isHindi = /[\u0900-\u097F]/.test(clean);
  if (isHindi) return { language: "hi", name: "Hindi", confidence: 0.99 };

  const isArabic = /[\u0600-\u06FF]/.test(clean);
  if (isArabic) return { language: "ar", name: "Arabic", confidence: 0.99 };

  const isChinese = /[\u4E00-\u9FFF]/.test(clean);
  if (isChinese) return { language: "zh", name: "Chinese", confidence: 0.99 };

  return { language: "en", name: "English", confidence: 0.95 };
};

export const hinglishToEnglish = async (rawText) => {
  const text = (rawText || "").trim();
  if (!text) return { original: "", translated: "" };

  if (geminiApiKey) {
    try {
      const output = await generateGeminiContent({
        systemPrompt: SYSTEM_PROMPTS.hinglish,
        input: text,
      });
      return { original: text, translated: output.trim() };
    } catch (error) { throw error; }
  }

  const translated = runLocalHinglish(text);
  return { original: text, translated, mode: "local" };
};
