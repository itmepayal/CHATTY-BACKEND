import {
  transcribeAudio as providerTranscribe,
  synthesizeSpeech as providerSpeech,
} from "../providers/voice.provider.js";
import { generateGeminiContent } from "../providers/gemini.provider.js";

export const transcribeAudio = async ({
  audioBuffer,
  mimeType = "audio/webm",
  audioUrl,
  userId,
}) => {
  return providerTranscribe({ audioBuffer, mimeType, audioUrl });
};

export const synthesizeSpeech = async ({
  text,
  voice = "Asteria",
  speed = 1.0,
}) => {
  return providerSpeech({ text, voice, speed });
};

export const summarizeVoiceNote = async ({ transcript, text }) => {
  const source = (transcript || text || "").trim();
  if (source.length < 20) {
    const error = new Error("Please provide at least 20 characters to summarize.");
    error.status = 400;
    throw error;
  }
  const output = await generateGeminiContent({
    systemPrompt: "Summarize the supplied transcript in its original language (including Hindi or Hinglish). Return JSON only with {summary: string, keyTakeaways: string[], actionItems: string[]}. Base every item only on the transcript. Use an empty actionItems array when there are no explicit actions.",
    input: source,
    jsonMode: true,
    feature: "voice.summary",
  });
  const parsed = JSON.parse(output);
  if (typeof parsed.summary !== "string" || !Array.isArray(parsed.keyTakeaways) || !Array.isArray(parsed.actionItems)) {
    throw new Error("AI provider returned an invalid voice summary.");
  }
  return parsed;
};
