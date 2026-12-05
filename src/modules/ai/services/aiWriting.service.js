import { generateGeminiContent } from "../providers/gemini.provider.js";
import { runLocalCorrection, runLocalRewrite } from "../providers/local-linguistic.provider.js";
import { geminiApiKey } from "../../../shared/constants/app.constants.js";
import { parseStructuredGrammar } from "../utils/ai-parsers.js";
import { SYSTEM_PROMPTS } from "../constants/ai-prompts.constants.js";

export const correctEnglish = async (rawText) => {
  const text = (rawText || "").trim();
  if (!text) return { original: "", corrected: "", changes: [] };

  if (geminiApiKey) {
    try {
      const output = await generateGeminiContent({
        systemPrompt: SYSTEM_PROMPTS.correct,
        input: text,
        jsonMode: true,
      });
      const result = parseStructuredGrammar(output);
      return {
        original: text,
        corrected: result.corrected,
        changes: result.changes,
      };
    } catch (error) { throw error; }
  }

  const localRes = runLocalCorrection(text);
  return {
    original: text,
    corrected: localRes.corrected,
    changes: localRes.changes,
    mode: "local",
  };
};

export const rewriteText = async (rawText, rawTone = "professional") => {
  const text = (rawText || "").trim();
  const tone = (rawTone || "professional").toLowerCase();
  if (!text) return { original: "", tone, rewritten: "" };

  if (geminiApiKey) {
    try {
      const output = await generateGeminiContent({
        systemPrompt: SYSTEM_PROMPTS.rewrite(tone),
        input: text,
        jsonMode: false,
      });
      return { original: text, tone, rewritten: output.trim() };
    } catch (error) { throw error; }
  }

  const rewritten = runLocalRewrite(text, tone);
  return { original: text, tone, rewritten, mode: "local" };
};

export const composeMessage = async ({
  intent,
  tone = "professional",
  length = "medium",
  format = "chat",
}) => {
  const cleanIntent = (intent || "").trim();
  if (!cleanIntent) throw new Error("Intent cannot be empty.");

  if (geminiApiKey) {
    try {
      const prompt = `Compose a ${tone} ${format} message based on this intent: "${cleanIntent}". Length: ${length}. Do not add placeholders.`;
      const output = await generateGeminiContent({
        systemPrompt: "You are an expert messaging composer.",
        input: prompt,
      });
      return { composed: output.trim(), tone, length };
    } catch (error) { throw error; }
  }

  let composed = `Hi there,\n\nI wanted to follow up regarding: ${cleanIntent}.\nPlease let me know when you have a moment.\n\nBest regards.`;
  if (tone === "friendly") {
    composed = `Hey! Hope you're doing great. Quick note about: ${cleanIntent}! Talk soon 😊`;
  }
  return { composed, tone, length, mode: "local" };
};

export const generateEmail = async ({
  recipient = "Team",
  subject = "Update",
  points = [],
  tone = "formal",
}) => {
  const bulletPoints = Array.isArray(points) ? points.join("\n- ") : String(points);
  const prompt = `Recipient: ${recipient}\nSubject: ${subject}\nKey Points:\n- ${bulletPoints}`;

  if (geminiApiKey) {
    try {
      const output = await generateGeminiContent({
        systemPrompt: "You are an executive email copywriter. Write a clean, well-formatted email with subject, greeting, body, and sign-off.",
        input: prompt,
      });
      return { email: output.trim(), subject };
    } catch (error) { throw error; }
  }

  const email = `Subject: ${subject}\n\nDear ${recipient},\n\nI hope this email finds you well.\n\nRegarding the matter:\n- ${bulletPoints}\n\nPlease let me know if you have any questions.\n\nSincerely,\nChatty Messenger User`;
  return { email, subject, mode: "local" };
};
