import assert from "node:assert/strict";
import test from "node:test";
import * as aiWritingService from "../src/modules/ai/services/aiWriting.service.js";
import * as smartReplyService from "../src/modules/ai/services/smartReply.service.js";
import * as aiTranslationService from "../src/modules/ai/services/aiTranslation.service.js";
import * as aiSummaryService from "../src/modules/ai/services/aiSummary.service.js";
import * as aiImageService from "../src/modules/ai/services/aiImage.service.js";
import * as aiVoiceService from "../src/modules/ai/services/aiVoice.service.js";
import * as aiModerationService from "../src/modules/ai/services/aiModeration.service.js";
import * as aiProductivityService from "../src/modules/ai/services/aiProductivity.service.js";
import * as aiCallService from "../src/modules/ai/services/aiCall.service.js";
import * as aiSearchService from "../src/modules/ai/services/aiSearch.service.js";

test("AI Ecosystem - Module A: Grammar & Writing", async () => {
  const correct = await aiWritingService.correctEnglish("teh meeting is tommorow");
  assert.ok(correct.corrected);
  assert.ok(correct.corrected.toLowerCase().includes("the"));

  const rewrite = await aiWritingService.rewriteText("wanna do this today", "formal");
  assert.ok(rewrite.rewritten);

  const composed = await aiWritingService.composeMessage({
    intent: "Ask for status report",
    tone: "professional",
  });
  assert.ok(composed.composed);
  assert.equal(composed.tone, "professional");

  const email = await aiWritingService.generateEmail({
    recipient: "Engineering Team",
    subject: "Sprint Sync",
    points: ["All unit tests passing", "Deployment scheduled"],
  });
  assert.ok(email.email.includes("Sprint Sync"));
});

test("AI Ecosystem - Module A: Smart Replies & Translation", async () => {
  const replies = await smartReplyService.generateSmartReplies({
    lastMessage: "Are you free for a quick sync call?",
  });
  assert.equal(replies.suggestions.length, 3);

  const trans = await aiTranslationService.translateMessage({
    text: "kya haal hai",
    targetLanguage: "en",
  });
  assert.ok(trans.translated.toLowerCase().includes("how are you"));

  const lang = await aiTranslationService.detectLanguage("नमस्ते कैसे हैं आप");
  assert.equal(lang.language, "hi");
});

test("AI Ecosystem - Module B: Summarization", async () => {
  const sum = await aiSummaryService.summarizeMessage(
    "We have tested all the modules. The server is ready. The client has zero warnings. Deployment is approved.",
  );
  assert.ok(sum.summary);
  assert.ok(sum.keyPoints.length > 0);

  const conv = await aiSummaryService.summarizeConversation({
    messages: [
      { sender: "Alice", text: "Did you push the fix?" },
      { sender: "Bob", text: "Yes, all tests are passing." },
    ],
  });
  assert.ok(conv.summary);
  assert.ok(Array.isArray(conv.topics));
});

test("AI Ecosystem - Module C: AI Image Studio", async () => {
  const img = await aiImageService.generateImage({
    prompt: "Modern emerald chat interface icon",
    style: "digital_art",
  });
  assert.ok(img.url);
  assert.equal(img.style, "digital_art");

  const avatar = await aiImageService.generateAvatar({ name: "Alex" });
  assert.ok(avatar.url);

  const sticker = await aiImageService.generateSticker({ prompt: "Celebration", emotion: "happy" });
  assert.ok(sticker.url);
});

test("AI Ecosystem - Module D: AI Voice Studio", async () => {
  const trans = await aiVoiceService.transcribeAudio({
    audioUrl: "https://example.com/audio.webm",
  });
  assert.ok(trans.transcript);
  assert.ok(trans.segments.length > 0);

  const speech = await aiVoiceService.synthesizeSpeech({
    text: "Hello from Chatty AI speech engine.",
  });
  assert.ok(speech.audioUrl);
});

test("AI Ecosystem - Module E: AI Productivity & Tasks", async () => {
  const tasks = await aiProductivityService.extractTasks({
    text: "Please prepare the quarterly presentation and we need to deploy to staging.",
  });
  assert.ok(tasks.count >= 1);
  assert.ok(tasks.tasks.length >= 1);

  const reminder = await aiProductivityService.suggestReminders({
    text: "Meeting scheduled tomorrow at 5 pm.",
  });
  assert.equal(reminder.reminderSuggested, true);

  const search = await aiSearchService.naturalLanguageSearch({
    query: "quarterly presentation",
    messages: [
      { id: 1, text: "Here is the quarterly presentation draft." },
      { id: 2, text: "What are we having for lunch?" },
    ],
  });
  assert.equal(search.count, 1);
  assert.equal(search.results[0].id, 1);
});

test("AI Ecosystem - Module F: Security Guard & Secret Scanner", async () => {
  const spam = await aiModerationService.checkSpam("Claim your free bitcoin and earn money fast now!");
  assert.equal(spam.isSpam, true);

  const phishing = await aiModerationService.checkPhishing("Your account has been suspended update password now!");
  assert.equal(phishing.isPhishing, true);

  const leak = await aiModerationService.scanPrivacyLeaks("My test API key is AIzaSyD1234567890123456789012345678901");
  assert.equal(leak.hasSensitiveData, true);

  const clean = await aiModerationService.moderateContent({ text: "Hello team, see you in the meeting!" });
  assert.equal(clean.safe, true);
});

test("AI Ecosystem - Module G: Calling AI & Minutes", async () => {
  const caption = await aiCallService.generateCallCaption({
    audioChunk: "test",
    callId: "call-123",
  });
  assert.equal(caption.callId, "call-123");

  const profile = aiCallService.getNoiseSuppressionProfile();
  assert.equal(profile.audioConstraints.echoCancellation, true);
  assert.equal(profile.audioConstraints.noiseSuppression, true);

  const minutes = await aiCallService.extractMeetingMinutes({
    transcript: "We agreed on the design and next steps.",
  });
  assert.ok(minutes.executiveSummary);
  assert.ok(minutes.decisionsMade.length > 0);
});
