import { generateGeminiContent, getGeminiClient } from "./gemini.provider.js";
import { getAiContext, recordAiRequestTelemetry, resolveEffectiveGeminiConfig } from "../services/aiGovernance.service.js";

const SUPPORTED_AUDIO_TYPES = new Set([
  "audio/aac", "audio/m4a", "audio/mp4", "audio/mpeg", "audio/mp3",
  "audio/ogg", "audio/opus", "audio/wav", "audio/webm", "audio/x-wav",
]);

export const isSupportedAudioType = (mimeType) => SUPPORTED_AUDIO_TYPES.has(String(mimeType || "").toLowerCase());

const playableAudio = (audio) => {
  const mimeType = String(audio.mimeType || "").toLowerCase();
  const pcm = mimeType.match(/^audio\/l16\s*;\s*rate=(\d+)(?:\s*;\s*channels=(\d+))?/);
  if (!pcm) return { mimeType: audio.mimeType || "audio/wav", audioBase64: audio.data };
  const sampleRate = Number(pcm[1]);
  const channels = Number(pcm[2] || 1);
  const bytes = Buffer.from(audio.data, "base64");
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + bytes.length, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * channels * 2, 28);
  header.writeUInt16LE(channels * 2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(bytes.length, 40);
  return { mimeType: "audio/wav", audioBase64: Buffer.concat([header, bytes]).toString("base64") };
};

export const transcribeAudio = async ({ audioBuffer, mimeType = "audio/webm", userId }) => {
  if (!Buffer.isBuffer(audioBuffer) || !audioBuffer.length) throw Object.assign(new Error("Choose an audio file to transcribe."), { statusCode: 400 });
  if (audioBuffer.length > 20 * 1024 * 1024) throw Object.assign(new Error("Audio files must be 20 MB or smaller."), { statusCode: 413 });
  if (!isSupportedAudioType(mimeType)) throw Object.assign(new Error("Use an AAC, M4A, MP3, OGG, OPUS, WAV or WebM audio file."), { statusCode: 415 });
  const output = await generateGeminiContent({
    feature: "voice.transcribe",
    userId,
    systemPrompt: "Transcribe only the supplied audio. Preserve the spoken language and wording. Return only the transcript. Do not add speaker names or commentary.",
    input: [{ role: "user", parts: [
      { text: "Transcribe the attached audio." },
      { inlineData: { mimeType, data: audioBuffer.toString("base64") } },
    ] }],
    config: { temperature: 0, maxOutputTokens: 4096 },
  });
  const transcript = output.trim();
  if (!transcript) throw Object.assign(new Error("The AI provider returned an empty transcript."), { statusCode: 502 });
  return { transcript, mimeType, mode: "gemini" };
};

export const synthesizeSpeech = async ({ text, voice = "Kore", speed = 1 }) => {
  const clean = typeof text === "string" ? text.trim() : "";
  if (!clean || clean.length > 8000) throw Object.assign(new Error("Text to speak must contain 1 to 8000 characters."), { statusCode: 400 });
  if (!Number.isFinite(speed) || speed < 0.5 || speed > 2) throw Object.assign(new Error("Speech speed must be between 0.5 and 2."), { statusCode: 400 });
  if (!process.env.GEMINI_TTS_MODEL) throw Object.assign(new Error("Speech generation is not configured. Set GEMINI_TTS_MODEL to an enabled Gemini TTS model."), { statusCode: 503, code: "TTS_NOT_CONFIGURED" });
  if (!new Set(["Zephyr", "Puck", "Charon", "Kore", "Fenrir", "Leda", "Orus", "Aoede"]).has(voice)) throw Object.assign(new Error("Choose a supported Gemini speech voice."), { statusCode: 400 });
  const settings = await resolveEffectiveGeminiConfig();
  if (!settings.geminiEnabled) throw Object.assign(new Error("Gemini is currently paused by an administrator."), { statusCode: 503, code: "PROVIDER_DISABLED" });
  const client = getGeminiClient();
  if (!client) throw Object.assign(new Error("Gemini is not configured on this server."), { statusCode: 503, code: "PROVIDER_UNCONFIGURED" });
  const startedAt = Date.now();
  const model = process.env.GEMINI_TTS_MODEL;
  const response = await client.models.generateContent({
    model,
    contents: [{ role: "user", parts: [{ text: `Read the following text aloud clearly and naturally at approximately ${speed}x pace:\n\n${clean}` }] }],
    config: {
      httpOptions: { timeout: 90_000 },
      abortSignal: AbortSignal.timeout(90_000),
      responseModalities: ["AUDIO"],
      speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } },
    },
  });
  const audio = response?.candidates?.flatMap((candidate) => candidate.content?.parts || []).find((part) => part.inlineData?.data)?.inlineData;
  if (!audio?.data) throw Object.assign(new Error("The speech provider returned no audio."), { statusCode: 502 });
  const ctx = getAiContext();
  const inputTokens = Number(response.usageMetadata?.promptTokenCount);
  const outputTokens = Number(response.usageMetadata?.candidatesTokenCount);
  if (ctx) {
    ctx.geminiAttempted = true;
    ctx.geminiSucceeded = true;
    ctx.model = model;
    if (Number.isFinite(inputTokens) && Number.isFinite(outputTokens)) {
      ctx.inputTokens = inputTokens;
      ctx.outputTokens = outputTokens;
    }
  }
  await recordAiRequestTelemetry({ requestId: ctx?.requestId, userId: ctx?.userId, feature: "voice.tts", category: "voice", provider: "gemini", model, status: "success", latencyMs: Date.now() - startedAt, inputTokens, outputTokens, httpStatus: 200 });
  return { text: clean, voice, speed, ...playableAudio(audio) };
};
