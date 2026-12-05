import { generateGeminiContent } from "../providers/gemini.provider.js";

const parseJson = (output, label) => {
  try { return JSON.parse(output); }
  catch { throw new Error(`AI provider returned invalid ${label} JSON.`); }
};

const cleanTranscript = (transcript) => {
  const clean = typeof transcript === "string" ? transcript.trim() : "";
  if (clean.length < 10 || clean.length > 12000) throw Object.assign(new Error("Transcript must contain 10 to 12000 characters."), { statusCode: 400 });
  return clean;
};

export const generateCallCaption = async ({ transcript, speakerId, callId, userId }) => {
  const clean = cleanTranscript(transcript);
  const text = await generateGeminiContent({
    feature: "calling.caption",
    userId,
    systemPrompt: "Format the supplied speech-recognition transcript as a readable live-caption segment. Preserve the original words and language; add punctuation only. Do not invent or omit content. Return only the caption text.",
    input: clean,
    config: { maxOutputTokens: 300, temperature: 0 },
  });
  return { callId: callId || null, speakerId: speakerId || null, timestamp: new Date().toISOString(), text, isFinal: true };
};

export const summarizeCall = async ({ transcript, callId, durationSeconds, userId }) => {
  const output = await generateGeminiContent({
    feature: "calling.summary",
    userId,
    jsonMode: true,
    systemPrompt: 'Summarize only the supplied call transcript. Do not infer attendees, dates, decisions or actions. Return JSON: {"summary":string,"actionItems":string[]}.',
    input: cleanTranscript(transcript),
    config: { maxOutputTokens: 900 },
  });
  const data = parseJson(output, "call summary");
  if (typeof data.summary !== "string" || !Array.isArray(data.actionItems) || !data.actionItems.every((item) => typeof item === "string")) throw new Error("AI provider returned an invalid call summary.");
  return { callId: callId || null, ...(Number.isFinite(durationSeconds) ? { durationSeconds } : {}), ...data };
};

export const extractMeetingMinutes = async ({ transcript, title = "Meeting", userId }) => {
  const output = await generateGeminiContent({
    feature: "calling.minutes",
    userId,
    jsonMode: true,
    systemPrompt: 'Create meeting minutes only from the supplied transcript. Do not infer attendees, dates, decisions or next steps. Return JSON: {"executiveSummary":string,"decisionsMade":string[],"nextSteps":string[]}. Return empty arrays if none are explicit.',
    input: `Title: ${String(title).slice(0, 200)}\n\nTranscript:\n${cleanTranscript(transcript)}`,
    config: { maxOutputTokens: 1200 },
  });
  const data = parseJson(output, "meeting minutes");
  if (typeof data.executiveSummary !== "string" || !Array.isArray(data.decisionsMade) || !data.decisionsMade.every((item) => typeof item === "string") || !Array.isArray(data.nextSteps) || !data.nextSteps.every((item) => typeof item === "string")) throw new Error("AI provider returned invalid meeting minutes.");
  return { title: String(title).slice(0, 200), ...data };
};

// These are suggested WebRTC constraints only; the calling engine applies its own settings.
export const getNoiseSuppressionProfile = () => ({
  audioConstraints: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1, sampleRate: 48000 },
  filterMode: "browser-native",
  latencyToleranceMs: 20,
});
