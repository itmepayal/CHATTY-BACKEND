import { generateGeminiContent } from "../providers/gemini.provider.js";
import { geminiApiKey } from "../../../shared/constants/app.constants.js";

export const naturalLanguageSearch = async ({
  query,
  messages = [],
  userId,
}) => {
  const cleanQ = (query || "").trim();
  if (!cleanQ) return { results: [] };

  if (messages.length === 0) {
    return { results: [], query: cleanQ, count: 0 };
  }

  // Fast semantic keyword & intent scoring
  const keywords = cleanQ.toLowerCase().split(/\s+/).filter(Boolean);
  const scored = messages.map((m) => {
    const text = (m.text || m.content || "").toLowerCase();
    let score = 0;
    keywords.forEach((k) => {
      if (text.includes(k)) score += 1;
    });
    return { ...m, relevanceScore: score };
  });

  const matches = scored
    .filter((m) => m.relevanceScore > 0)
    .sort((a, b) => b.relevanceScore - a.relevanceScore)
    .slice(0, 10);

  return {
    query: cleanQ,
    count: matches.length,
    results: matches,
  };
};
