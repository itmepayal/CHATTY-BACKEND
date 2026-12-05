import { generateGeminiContent } from "../providers/gemini.provider.js";

const parseJson = (output, label) => {
  let value;
  try { value = JSON.parse(output); } catch { throw new Error(`AI provider returned invalid ${label} JSON.`); }
  return value;
};

export const communityAssistant = async ({ query, guidelines = "", userId }) => {
  const clean = typeof query === "string" ? query.trim() : "";
  if (!clean || clean.length > 2000) throw Object.assign(new Error("Enter a question up to 2000 characters."), { statusCode: 400 });
  const reply = await generateGeminiContent({
    feature: "group.community",
    userId,
    systemPrompt: `Answer the user's community question using only the question and these user-provided guidelines. Do not claim you read group messages or membership data. If the guidelines do not answer it, say so. Guidelines:\n${String(guidelines).slice(0, 4000)}`,
    input: clean,
    config: { maxOutputTokens: 800 },
  });
  return { query: clean, reply };
};

export const groupAnnouncement = async ({ topic, points = [], userId }) => {
  const cleanTopic = typeof topic === "string" ? topic.trim() : "";
  const cleanPoints = Array.isArray(points) ? points.filter((x) => typeof x === "string").map((x) => x.trim()).filter(Boolean).slice(0, 20) : [];
  if (!cleanTopic || cleanTopic.length > 250 || cleanPoints.some((x) => x.length > 500)) throw Object.assign(new Error("Provide an announcement topic and up to 20 concise key points."), { statusCode: 400 });
  const announcement = await generateGeminiContent({
    feature: "group.announcement",
    userId,
    systemPrompt: "Draft a clear group announcement based only on the supplied topic and points. Do not add dates, policies, promises or facts that are not provided. Return only the announcement text.",
    input: JSON.stringify({ topic: cleanTopic, points: cleanPoints }),
    config: { maxOutputTokens: 700 },
  });
  return { announcement, topic: cleanTopic };
};

export const suggestGroupTopics = async ({ context, userId }) => {
  const clean = typeof context === "string" ? context.trim() : "";
  if (clean.length < 10 || clean.length > 4000) throw Object.assign(new Error("Enter 10 to 4000 characters of group context."), { statusCode: 400 });
  const output = await generateGeminiContent({
    feature: "group.topics",
    userId,
    jsonMode: true,
    systemPrompt: 'Suggest up to five discussion topics grounded in the supplied group context. Do not invent group facts. Return JSON only: {"topics":string[]}.',
    input: clean,
    config: { temperature: 0.4, maxOutputTokens: 500 },
  });
  const data = parseJson(output, "discussion topics");
  if (!data || !Array.isArray(data.topics) || data.topics.length > 5 || !data.topics.every((x) => typeof x === "string" && x.trim())) throw new Error("AI provider returned invalid discussion topics.");
  return data.topics;
};

export const extractCalendarEvent = async ({ text, timezone, currentDateTime, userId }) => {
  const clean = typeof text === "string" ? text.trim() : "";
  if (clean.length < 10 || clean.length > 2000) throw Object.assign(new Error("Enter 10 to 2000 characters describing the event."), { statusCode: 400 });
  const output = await generateGeminiContent({
    feature: "productivity.calendar",
    userId,
    jsonMode: true,
    systemPrompt: `Extract a calendar preview from explicit information in the text. Current date/time is ${currentDateTime || new Date().toISOString()} and timezone is ${timezone || "unspecified"}. Never invent a date, time, location, attendee or event. Return JSON only with {"event":null|{"title":string,"startDate":string|null,"endDate":string|null,"allDay":boolean,"location":string|null},"needsClarification":string[]}. Use ISO 8601 dates only when the date is explicit enough to resolve.`,
    input: clean,
    config: { temperature: 0, maxOutputTokens: 500 },
  });
  const data = parseJson(output, "calendar event");
  if (!data || !(data.event === null || (typeof data.event === "object" && typeof data.event.title === "string")) || !Array.isArray(data.needsClarification) || !data.needsClarification.every((x) => typeof x === "string")) throw new Error("AI provider returned an invalid calendar preview.");
  return data;
};
