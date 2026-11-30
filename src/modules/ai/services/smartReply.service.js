import { generateGeminiContent } from "../providers/gemini.provider.js";
import { geminiApiKey } from "../../../shared/constants/app.constants.js";

export const generateSmartReplies = async ({ messages = [], lastMessage = "" }) => {
  const context = (
    messages.length > 0
      ? messages.slice(-5).map((m) => `${m.sender || "Them"}: ${m.text}`).join("\n")
      : lastMessage
  ).trim();

  if (!context) {
    return { suggestions: ["Sounds good!", "I'll check this now.", "Thanks for the update!"] };
  }

  if (geminiApiKey) {
    try {
      const output = await generateGeminiContent({
        systemPrompt: "You are a contextual reply generator for a messaging application. Output strictly a JSON array of 3 short, natural, courteous 1-line replies.",
        input: context,
        jsonMode: true,
      });
      const parsed = JSON.parse(output);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return { suggestions: parsed.slice(0, 3) };
      }
    } catch (_e) {}
  }

  // Fast heuristic replies based on sentiment & questions
  const lower = context.toLowerCase();
  if (lower.includes("?")) {
    return { suggestions: ["Yes, absolutely!", "Let me check and get back to you.", "No problem at all."] };
  }
  if (lower.includes("thank")) {
    return { suggestions: ["You're welcome!", "Anytime! 😊", "Glad I could help!"] };
  }
  if (lower.includes("meet") || lower.includes("time") || lower.includes("call")) {
    return { suggestions: ["Works for me!", "Can we do 15 mins later?", "Confirmed, see you then."] };
  }
  return { suggestions: ["Got it, thanks!", "Sounds great!", "Will look into this right away."] };
};
