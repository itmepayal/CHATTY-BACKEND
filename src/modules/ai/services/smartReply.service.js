import { generateGeminiContent } from "../providers/gemini.provider.js";
import { geminiApiKey } from "../../../shared/constants/app.constants.js";

export const generateSmartReplies = async ({ messages = [], lastMessage = "" }) => {
  const context = (
    messages.length > 0
      ? messages.slice(-5).map((m) => `${m.sender || "Them"}: ${m.text}`).join("\n")
      : lastMessage
  ).trim();

  if (!context) {
    throw Object.assign(new Error("A recent message is required to generate smart replies."), { statusCode: 400 });
  }

  if (geminiApiKey) {
    try {
      const output = await generateGeminiContent({
        systemPrompt: "You are a contextual reply generator for a messaging application. Output strictly a JSON array of 3 short, natural, courteous 1-line replies.",
        input: context,
        jsonMode: true,
      });
      const parsed = JSON.parse(output);
      if (Array.isArray(parsed) && parsed.length > 0 && parsed.every((reply) => typeof reply === "string")) {
        return { suggestions: parsed.slice(0, 3) };
      }
      throw new Error("AI provider returned invalid smart replies.");
    } catch (error) { throw error; }
  }

  // Explicit local templates are available only when Gemini is not configured.
  const lower = context.toLowerCase();
  if (lower.includes("?")) {
    return { suggestions: ["Yes, absolutely!", "Let me check and get back to you.", "No problem at all."], mode: "local" };
  }
  if (lower.includes("thank")) {
    return { suggestions: ["You're welcome!", "Anytime! 😊", "Glad I could help!"], mode: "local" };
  }
  if (lower.includes("meet") || lower.includes("time") || lower.includes("call")) {
    return { suggestions: ["Works for me!", "Can we do 15 mins later?", "Confirmed, see you then."], mode: "local" };
  }
  return { suggestions: ["Got it, thanks!", "Sounds great!", "Will look into this right away."], mode: "local" };
};
