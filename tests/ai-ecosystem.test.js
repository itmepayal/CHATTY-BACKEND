import assert from "node:assert/strict";
import test from "node:test";
import * as aiWritingService from "../src/modules/ai/services/aiWriting.service.js";
import * as smartReplyService from "../src/modules/ai/services/smartReply.service.js";
import * as aiTranslationService from "../src/modules/ai/services/aiTranslation.service.js";
import * as aiSummaryService from "../src/modules/ai/services/aiSummary.service.js";
import * as aiVoiceService from "../src/modules/ai/services/aiVoice.service.js";
import * as aiModerationService from "../src/modules/ai/services/aiModeration.service.js";
import * as aiProductivityService from "../src/modules/ai/services/aiProductivity.service.js";
import * as aiCallService from "../src/modules/ai/services/aiCall.service.js";
import { __test__ as geminiTest } from "../src/modules/ai/providers/gemini.provider.js";

const reminderFixture = {
  reminders: [{ title: "Meeting", remindAt: "2026-12-05T17:00:00+05:30", originalPhrase: "tomorrow at 5 pm", dateAssumed: false, timeAssumed: false, recurrence: null, confidence: 0.9 }],
  isEmpty: false,
};

test.before(() => {
  geminiTest.setGenerateContent(({ config }) => {
    const prompt = String(config?.systemInstruction || "");
    if (prompt.includes("meeting minutes")) return { text: JSON.stringify({ executiveSummary: "The team agreed on design and next steps.", decisionsMade: ["Design approved"], nextSteps: ["Review next steps"] }) };
    if (prompt.includes("call transcript")) return { text: JSON.stringify({ summary: "The participants discussed the project.", actionItems: ["Review the project"] }) };
    if (prompt.includes("live-caption")) return { text: "We agreed to review the project next week." };
    if (prompt.includes("Transcribe only the supplied audio")) return { text: "We agreed to review the project next week." };
    if (prompt.includes("Summarize the supplied transcript")) return { text: JSON.stringify({ summary: "A project discussion.", keyTakeaways: ["The project was discussed."], actionItems: [] }) };
    if (prompt.includes("Extract only explicitly stated actionable tasks")) return { text: JSON.stringify({ tasks: [{ title: "Prepare the quarterly presentation", assignee: null, dueAt: null, dueText: null, priority: "medium", dependsOn: null }], isEmpty: false }) };
    if (prompt.includes("Extract only dates/times explicitly present")) return { text: JSON.stringify(reminderFixture) };
    if (prompt.includes("Summarize only the supplied conversation")) return { text: JSON.stringify({ summary: "Alice asked about the fix; Bob confirmed it was pushed.", topics: ["The fix"], actionItems: [], sentiment: "neutral" }) };
    return { text: "A grounded AI result." };
  });
});

test.after(() => geminiTest.resetGenerateContent());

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

test("AI Ecosystem - Module C: AI Voice Studio", async () => {
  const trans = await aiVoiceService.transcribeAudio({
    audioBuffer: Buffer.from("test audio"),
    mimeType: "audio/webm",
  });
  assert.ok(trans.transcript);
  assert.equal(trans.mode, "gemini");

  await assert.rejects(
    aiVoiceService.synthesizeSpeech({ text: "Hello from Chatty AI speech engine." }),
    (error) => error.code === "TTS_NOT_CONFIGURED",
  );
});

test("AI Ecosystem - Module D: AI Productivity & Tasks", async () => {
  const tasks = await aiProductivityService.extractTasks({
    text: "Please prepare the quarterly presentation and we need to deploy to staging.",
  });
  assert.ok(tasks.tasks.length >= 1);
  assert.ok(tasks.tasks.length >= 1);

  const reminder = await aiProductivityService.suggestReminders({
    text: "Meeting scheduled tomorrow at 5 pm.",
  });
  assert.equal(reminder.reminderSuggested, true);
});

test("AI Ecosystem - Module E: Security Guard & Secret Scanner", async () => {
  const spam = await aiModerationService.checkSpam("Claim your free bitcoin and earn money fast now!");
  assert.equal(spam.isSpam, true);

  const phishing = await aiModerationService.checkPhishing("Your account has been suspended update password now!");
  assert.equal(phishing.isPhishing, true);

  const leak = await aiModerationService.scanPrivacyLeaks("My test API key is AIzaSyD1234567890123456789012345678901");
  assert.equal(leak.hasSensitiveData, true);

  const clean = await aiModerationService.moderateContent({ text: "Hello team, see you in the meeting!" });
  assert.equal(clean.safe, true);
});

test("AI Ecosystem - Module F: Calling AI & Minutes", async () => {
  const caption = await aiCallService.generateCallCaption({
    transcript: "We confirmed the project update.",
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
