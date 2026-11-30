import { GoogleGenAI } from "@google/genai";
import { geminiApiKey } from "../../../shared/constants/app.constants.js";
import { assertServiceFeatureEnabled } from "../../../middlewares/feature-flags.middleware.js";
import {
  classifyAiFailure,
  extractUsageMetadataTokens,
  getAiGovernanceConfig,
  recordAiRequestTelemetry,
  resolveEffectiveGeminiConfig,
} from "../../ai/services/aiGovernance.service.js";

const SUPPORTED_LANGUAGES = {
  en: "English",
  hi: "Hindi",
  gu: "Gujarati",
  es: "Spanish",
  fr: "French",
  de: "German",
};

let aiClient = null;
const getAiClient = () => {
  if (!geminiApiKey) return null;
  if (!aiClient) {
    aiClient = new GoogleGenAI({ apiKey: geminiApiKey });
  }
  return aiClient;
};

// Fallback dictionary for common phrases in calling
const FALLBACK_DICTIONARY = {
  "hello": {
    hi: "नमस्ते",
    gu: "નમસ્તે",
    es: "hola",
    fr: "bonjour",
    de: "hallo",
  },
  "hi": {
    hi: "नमस्ते",
    gu: "નમસ્તે",
    es: "hola",
    fr: "salut",
    de: "hallo",
  },
  "how are you": {
    hi: "आप कैसे हैं?",
    gu: "તમે કેમ છો?",
    es: "¿cómo estás?",
    fr: "comment ça va?",
    de: "wie geht es dir?",
  },
  "can you hear me": {
    hi: "क्या आप मुझे सुन सकते हैं?",
    gu: "શું તમે મને સાંભળી શકો છો?",
    es: "¿me escuchas?",
    fr: "m'entendez-vous?",
    de: "kannst du mich hören?",
  },
  "thank you": {
    hi: "धन्यवाद",
    gu: "આભાર",
    es: "gracias",
    fr: "merci",
    de: "danke",
  },
  "yes": {
    hi: "हाँ",
    gu: "હા",
    es: "sí",
    fr: "oui",
    de: "ja",
  },
  "no": {
    hi: "नहीं",
    gu: "ના",
    es: "no",
    fr: "non",
    de: "nein",
  },
  "bye": {
    hi: "अलविदा",
    gu: "આવજો",
    es: "adiós",
    fr: "au revoir",
    de: "tschüss",
  },
};

/**
 * Translates speech caption text to target language.
 *
 * @param {string} text - The input caption text.
 * @param {string} sourceLang - The source language code (e.g. "en", "hi").
 * @param {string} targetLang - The target language code (e.g. "es", "fr", "gu").
 * @returns {Promise<{ translatedText: string, provider: string }>}
 */
export async function translateCaption(text, sourceLang = "en", targetLang = "es") {
  await assertServiceFeatureEnabled("ai");

  if (!text || typeof text !== "string") {
    return { translatedText: "", provider: "noop" };
  }

  const cleanText = text.trim();
  const sLang = (sourceLang || "en").toLowerCase().slice(0, 2);
  const tLang = (targetLang || "es").toLowerCase().slice(0, 2);

  if (sLang === tLang) {
    return { translatedText: cleanText, provider: "identity", sourceLang: sLang, targetLang: tLang };
  }

  const targetLangName = SUPPORTED_LANGUAGES[tLang] || "English";
  const sourceLangName = SUPPORTED_LANGUAGES[sLang] || "Auto";

  const runtimeCfg = await resolveEffectiveGeminiConfig();
  const governanceCfg = await getAiGovernanceConfig();
  const callingRule = governanceCfg?.featureFlags?.calling_ai;
  if (callingRule && callingRule.enabled === false) {
    return {
      translatedText: `[${targetLangName}] ${cleanText}`,
      provider: "disabled",
      sourceLang: sLang,
      targetLang: tLang,
    };
  }

  // Try Gemini API if key is configured and Gemini provider is enabled
  const client = getAiClient();
  const captionModel = runtimeCfg?.primaryModel || process.env.GEMINI_MODEL || "gemini-2.5-flash";
  if (client && runtimeCfg?.geminiEnabled !== false) {
    const startedAt = Date.now();
    try {
      const prompt = `You are a real-time speech caption translator for voice and video calls. Translate the following text directly from ${sourceLangName} to ${targetLangName}. Return ONLY the translated sentence, with no commentary, no markdown, and no quotes.\n\nText: ${cleanText}`;
      
      const response = await client.models.generateContent({
        model: captionModel,
        contents: prompt,
      });

      const translated = response.text ? response.text.trim() : "";
      if (translated) {
        const tokens = extractUsageMetadataTokens(response);
        await recordAiRequestTelemetry({
          feature: "calling.caption_translation",
          category: "calling",
          provider: "gemini",
          model: captionModel,
          status: "success",
          latencyMs: Date.now() - startedAt,
          ...tokens,
          httpStatus: 200,
        });
        return { translatedText: translated, provider: "gemini", sourceLang: sLang, targetLang: tLang };
      }
    } catch (err) {
      await recordAiRequestTelemetry({
        feature: "calling.caption_translation",
        category: "calling",
        provider: "gemini",
        model: captionModel,
        status: "error",
        failureCategory: classifyAiFailure(err, err?.status || 502),
        latencyMs: Date.now() - startedAt,
        httpStatus: err?.status || 502,
        errorMessage: err?.message,
      });
      console.warn("[call:caption] Gemini translation error, using fallback:", err?.message || err);
    }
  }

  // Graceful fallback for offline / demo environments
  const lower = cleanText.toLowerCase().replace(/[.,?!]/g, "").trim();
  if (FALLBACK_DICTIONARY[lower]?.[tLang]) {
    await recordAiRequestTelemetry({
      feature: "calling.caption_translation",
      category: "calling",
      provider: "local",
      model: "dictionary",
      status: "fallback",
      latencyMs: 1,
      httpStatus: 200,
    });
    return {
      translatedText: FALLBACK_DICTIONARY[lower][tLang],
      provider: "dictionary",
      sourceLang: sLang,
      targetLang: tLang,
    };
  }

  await recordAiRequestTelemetry({
    feature: "calling.caption_translation",
    category: "calling",
    provider: "local",
    model: "prefix-fallback",
    status: "fallback",
    latencyMs: 1,
    httpStatus: 200,
  });

  return {
    translatedText: `[${targetLangName}] ${cleanText}`,
    provider: "fallback",
    sourceLang: sLang,
    targetLang: tLang,
  };
}
