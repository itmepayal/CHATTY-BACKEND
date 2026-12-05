import { generateGeminiContent } from "../providers/gemini.provider.js";
import { geminiApiKey } from "../../../shared/constants/app.constants.js";

export const summarizeThreadDigest = async (rawText, userId) => {
  const text = (rawText || "").trim();
  if (text.length < 20 || text.length > 2000) {
    const error = new Error("Thread text must be between 20 and 2000 characters.");
    error.status = 400;
    throw error;
  }
  const output = await generateGeminiContent({
    feature: "conversation.thread_digest",
    userId,
    systemPrompt: 'Analyze only the supplied thread text. Keep its language. Return strict JSON: {"problem":string,"decisions":string[],"actionItems":{"task":string,"owner":string,"due":string|null}[]}. Do not invent speakers, owners, deadlines, or decisions. Use "Not specified" for an action owner when the text does not identify one.',
    input: text,
    jsonMode: true,
  });
  let result;
  try { result = JSON.parse(output); } catch { throw new Error("AI provider returned invalid JSON for the thread digest."); }
  if (typeof result.problem !== "string" || !Array.isArray(result.decisions) || !result.decisions.every((item) => typeof item === "string") || !Array.isArray(result.actionItems) || !result.actionItems.every((item) => item && typeof item.task === "string" && typeof item.owner === "string" && (item.due == null || typeof item.due === "string"))) {
    throw new Error("AI provider returned an invalid thread digest structure.");
  }
  return result;
};

export const summarizeMessage = async (rawText, userId) => {
  const text = (rawText || "").trim();
  if (!text) return { original: "", summary: "", keyPoints: [] };

  if (geminiApiKey) {
    try {
      const output = await generateGeminiContent({
        feature: "summary.message",
        userId,
        systemPrompt: "Summarize only the supplied text concisely. Output JSON with { summary: string, keyPoints: string[] }.",
        input: text,
        jsonMode: true,
      });
      const parsed = JSON.parse(output);
      return { original: text, summary: parsed.summary, keyPoints: parsed.keyPoints || [] };
    } catch (error) { throw error; }
  }

  // Fast local summarization
  const sentences = text.split(/(?<=[.!?])\s+/);
  const summary = sentences.slice(0, 2).join(" ");
  const keyPoints = sentences.slice(0, 3).map((s) => s.trim()).filter(Boolean);

  return { original: text, summary, keyPoints, mode: "local" };
};

export const summarizeConversation = async ({ messages = [], title = "Conversation", userId }) => {
  if (!messages || messages.length === 0) {
    return { summary: "No messages to summarize.", topics: [], actionItems: [] };
  }

  const transcript = messages
    .slice(-30)
    .map((m) => `${m.sender || "User"}: ${m.text || m.content || ""}`)
    .join("\n");

  const output = await generateGeminiContent({
    feature: "summary.conversation",
    userId,
    systemPrompt: `Summarize only the supplied conversation titled "${title}". Do not infer people, decisions or actions. Output JSON with { summary: string, topics: string[], actionItems: string[], sentiment: "positive"|"neutral"|"negative" }.`,
    input: transcript,
    jsonMode: true,
  });
  let parsed;
  try { parsed = JSON.parse(output); } catch { throw new Error("AI provider returned invalid JSON for the conversation summary."); }
  if (typeof parsed.summary !== "string" || !Array.isArray(parsed.topics) || !parsed.topics.every((x) => typeof x === "string") || !Array.isArray(parsed.actionItems) || !parsed.actionItems.every((x) => typeof x === "string") || !["positive", "neutral", "negative"].includes(parsed.sentiment)) {
    throw new Error("AI provider returned an invalid conversation summary structure.");
  }
  return parsed;
};

export const generateDailyDigest = async ({ userId }) => {
  const { generateDailyBrief } = await import("./dailyBrief.service.js");
  return generateDailyBrief(userId);
};

export const analyzeSentiment = async (text, userId) => {
  const clean = typeof text === "string" ? text.trim() : "";
  if (!clean || clean.length > 4000) throw Object.assign(new Error("Text must contain 1 to 4000 characters."), { statusCode: 400 });
  const output = await generateGeminiContent({
    feature: "translation.sentiment",
    userId,
    jsonMode: true,
    systemPrompt: `Classify the sentiment expressed by the supplied text. Preserve uncertainty and do not infer the author's intent beyond the text. Return JSON only: {"sentiment":"positive"|"neutral"|"negative","score":number} where score is confidence from 0 to 1.`,
    input: clean,
    config: { temperature: 0, maxOutputTokens: 100 },
  });
  let result;
  try { result = JSON.parse(output); } catch { throw new Error("AI provider returned invalid sentiment JSON."); }
  if (!["positive", "neutral", "negative"].includes(result.sentiment) || !Number.isFinite(result.score) || result.score < 0 || result.score > 1) throw new Error("AI provider returned invalid sentiment data.");
  return { text: clean, sentiment: result.sentiment, score: result.score };
};
