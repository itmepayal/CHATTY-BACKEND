import {
  transcribeAudio as providerTranscribe,
  synthesizeSpeech as providerSpeech,
  summarizeVoiceNote as providerSummarize,
} from "../providers/voice.provider.js";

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

export const summarizeVoiceNote = async ({ transcript }) => {
  return providerSummarize({ transcript });
};
