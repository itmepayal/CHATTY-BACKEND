import { createHash } from "node:crypto";
import { z } from "zod";
import { Reminder } from "../models/reminder.model.js";
import { AITask } from "../models/ai-task.model.js";
import { generateGeminiContent } from "../providers/gemini.provider.js";

const inputError = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode, isOperational: true });

const recurrenceSchema = z.object({ freq: z.enum(["daily", "weekly", "monthly"]), interval: z.number().int().min(1), byWeekday: z.array(z.number().int().min(0).max(6)).optional() }).strict().nullable();
export const detectedRemindersSchema = z.object({ reminders: z.array(z.object({ title: z.string().trim().min(1).max(250), remindAt: z.string().datetime({ offset: true }), originalPhrase: z.string().min(1).max(500), dateAssumed: z.boolean(), timeAssumed: z.boolean(), recurrence: recurrenceSchema, confidence: z.number().min(0).max(1) }).strict()).max(30), isEmpty: z.boolean() }).strict().refine((v) => v.isEmpty === (v.reminders.length === 0));

const tzParts = (date, timezone) => {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(date);
  return Object.fromEntries(parts.map((p) => [p.type, p.value]));
};
const localToUtc = (y, m, d, h, min, timezone) => {
  const guess = Date.UTC(y, m - 1, d, h, min);
  const p = tzParts(new Date(guess), timezone);
  const represented = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute);
  return new Date(guess - (represented - guess));
};
const plusDays = (date, n) => { const d = new Date(date); d.setUTCDate(d.getUTCDate() + n); return d; };

export const resolveLocalDateExpression = (phrase, { now = new Date(), timezone = "Asia/Calcutta" } = {}) => {
  if (!Intl.DateTimeFormat().resolvedOptions || !timezone) throw inputError("A valid timezone is required.");
  // Validates timezone and obtains local calendar fields.
  const p = tzParts(now, timezone); const y = +p.year; const m = +p.month; const day = +p.day; const hour = +p.hour; const minute = +p.minute;
  const text = String(phrase || "").toLocaleLowerCase().replace(/[०-९]/g, (digit) => String("०१२३४५६७८९".indexOf(digit))).replace(/कल/g, "kal").replace(/परसों/g, "parso").replace(/सुबह/g, "subah").replace(/शाम/g, "shaam").replace(/बजे/g, "baje");
  const duration = text.match(/\bin\s+(\d+)\s+(minute|minutes|min|hour|hours|day|days)\b/);
  if (duration) {
    const unit = duration[2].startsWith("min") ? 60_000 : duration[2].startsWith("hour") ? 3_600_000 : 86_400_000;
    return { remindAt: new Date(now.getTime() + Number(duration[1]) * unit), timeAssumed: false, dateAssumed: false };
  }
  const weekdayNames = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
  const weekday = weekdayNames.findIndex((name) => text.includes(name));
  let dayOffset = /\b(day after tomorrow|parso)\b/.test(text) ? 2 : /\b(tomorrow|kal)\b/.test(text) ? 1 : 0;
  if (/\bnext\s+(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/.test(text)) dayOffset = ((weekday - new Date(Date.UTC(y, m - 1, day)).getUTCDay() + 7) % 7) || 7;
  else if (weekday >= 0) { const diff = (weekday - new Date(Date.UTC(y, m - 1, day)).getUTCDay() + 7) % 7; dayOffset = diff || 7; }
  if (/\bse\s+pehle\b/.test(text) && weekday >= 0) dayOffset = Math.max(0, dayOffset - 1);
  let target = plusDays(new Date(Date.UTC(y, m - 1, day)), dayOffset); let targetY = target.getUTCFullYear(); let targetM = target.getUTCMonth() + 1; let targetD = target.getUTCDate();
  const dateMatch = text.match(/\b(\d{1,2})\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/);
  if (dateMatch) { const months = ["jan","feb","mar","apr","may","jun","jul","aug","sep","oct","nov","dec"]; targetM = months.indexOf(dateMatch[2]) + 1; targetD = Number(dateMatch[1]); targetY = y; if (localToUtc(targetY,targetM,targetD,9,0,timezone) <= now) targetY++; }
  const timeMatch = text.match(/\b(\d{1,2})(?::(\d{2}))?\s*(am|pm|baje)?\b/);
  let targetHour = 9; let targetMinute = 0; let timeAssumed = !timeMatch;
  if (timeMatch && (timeMatch[3] || /\d{1,2}:\d{2}/.test(text) || /\bat\s+\d{1,2}\b/.test(text) || /\bsubah|morning|evening|night|tonight\b/.test(text))) {
    targetHour = Number(timeMatch[1]); targetMinute = Number(timeMatch[2] || 0);
    if (/pm|evening|night|tonight/.test(text) && targetHour < 12) targetHour += 12;
    if (/am|subah|morning/.test(text) && targetHour === 12) targetHour = 0;
  } else timeAssumed = true;
  const remindAt = localToUtc(targetY, targetM, targetD, targetHour, targetMinute, timezone);
  return { remindAt, dateAssumed: dayOffset === 0 && !dateMatch && !weekday && !/\b(today|tonight)\b/.test(text), timeAssumed };
};

export const detectReminders = async ({ text, timezone = "Asia/Calcutta", currentDateTime = new Date().toISOString(), sourceChatId, userId }) => {
  if (typeof text !== "string" || text.trim().length < 10 || text.length > 2000) throw inputError("Text must contain 10 to 2000 characters.");
  try { new Intl.DateTimeFormat("en", { timeZone: timezone }); } catch { throw inputError("Timezone must be a valid IANA timezone."); }
  const referenceTime = new Date(currentDateTime);
  if (Number.isNaN(referenceTime.getTime())) throw inputError("currentDateTime must be a valid ISO date.");
  const hasTemporalCue = /\b(tomorrow|today|tonight|next\s+\w+|monday|tuesday|wednesday|thursday|friday|saturday|sunday|in\s+\d+\s+(minutes?|hours?|days?)|\d{1,2}(?::\d{2})?\s*(am|pm)|\d{1,2}\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)|every\s+(day|week|month|\w+)|kal|parso|subah|shaam|baje)\b|[\u0900-\u097f]/i.test(text);
  if (!hasTemporalCue) return { reminders: [], isEmpty: true };
  const systemPrompt = `Extract only dates/times explicitly present in the text. Support English, Hindi and Hinglish. Do not invent events or dates. Resolve relative dates against ${currentDateTime} in ${timezone}. If date only, set 09:00 local and timeAssumed true. If vague time is present, use the most likely local interpretation and set assumptions accurately. Preserve recurrence. Output JSON with exact keys: {"reminders":[{"title":"string","remindAt":"ISO-8601 with offset","originalPhrase":"string","dateAssumed":boolean,"timeAssumed":boolean,"recurrence":null|{"freq":"daily|weekly|monthly","interval":number,"byWeekday"?:number[]},"confidence":number}],"isEmpty":boolean}. No extra keys.`;
  let lastError;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const output = await generateGeminiContent({ feature: "productivity.reminders.detect", userId, systemPrompt: `${systemPrompt}${attempt ? " Previous JSON failed schema validation. Correct the output." : ""}`, input: text, jsonMode: true, config: { temperature: 0, maxOutputTokens: 1800 } });
      const data = detectedRemindersSchema.parse(JSON.parse(typeof output === "string" ? output : output?.text || ""));
      return { ...data, reminders: data.reminders.map((r) => { const phrase = r.originalPhrase.toLocaleLowerCase(); const localCue = /\b(tomorrow|today|tonight|next\s+(monday|tuesday|wednesday|thursday|friday|saturday|sunday)|monday|tuesday|wednesday|thursday|friday|saturday|sunday|in\s+\d+\s+(minutes?|hours?|days?)|\d{1,2}\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)|kal|parso)\b|[\u0900-\u097f]/i.test(phrase); const resolved = localCue ? resolveLocalDateExpression(r.originalPhrase, { now: referenceTime, timezone }) : { remindAt: new Date(r.remindAt), dateAssumed: r.dateAssumed, timeAssumed: r.timeAssumed }; return { ...r, remindAt: resolved.remindAt.toISOString(), dateAssumed: r.dateAssumed || resolved.dateAssumed, timeAssumed: r.timeAssumed || resolved.timeAssumed, isPast: resolved.remindAt < referenceTime }; }) };
    } catch (error) { lastError = error; }
  }
  const error = new Error("Reminder detection could not validate the AI response. Please try again."); error.statusCode = 502; error.isOperational = true; error.cause = lastError; throw error;
};

const normalize = (v) => String(v || "").trim().toLocaleLowerCase().replace(/\s+/g, " ");
export const reminderDedupeKeyFor = (title, remindAt) => createHash("sha256").update(`${normalize(title)}|${new Date(remindAt).toISOString()}`).digest("hex");
export const listReminders = (userId, query = {}) => {
  const filter = { userId };
  if (query.status && ["scheduled","fired","snoozed","dismissed","completed","missed"].includes(query.status)) filter.status = query.status;
  if (query.upcoming === "true") { filter.status = { $in: ["scheduled","snoozed"] }; filter.remindAt = { $gte: new Date() }; }
  if (query.overdue === "true") { filter.status = { $in: ["scheduled","snoozed","missed"] }; filter.remindAt = { $lt: new Date() }; }
  return Reminder.find(filter).sort({ remindAt: 1, createdAt: -1 }).lean();
};
export const createReminder = async (userId, input) => {
  if (!input || typeof input.title !== "string" || !input.title.trim() || input.title.trim().length > 250 || Number.isNaN(Date.parse(input.remindAt))) throw inputError("A title and valid reminder time are required.");
  if (input.originalPhrase != null && (typeof input.originalPhrase !== "string" || input.originalPhrase.length > 500)) throw inputError("Original phrase must be at most 500 characters.");
  if (input.timezone != null) { try { new Intl.DateTimeFormat("en", { timeZone: input.timezone }); } catch { throw inputError("Timezone must be a valid IANA timezone."); } }
  if (input.preReminderMinutes != null && (!Number.isInteger(input.preReminderMinutes) || input.preReminderMinutes < 0 || input.preReminderMinutes > 1440)) throw inputError("Pre-reminder minutes must be between 0 and 1440.");
  if (input.recurrence != null && (!input.recurrence || !["daily", "weekly", "monthly"].includes(input.recurrence.freq) || !Number.isInteger(input.recurrence.interval || 1) || (input.recurrence.interval || 1) < 1 || (input.recurrence.byWeekday && (!Array.isArray(input.recurrence.byWeekday) || input.recurrence.byWeekday.some((day) => !Number.isInteger(day) || day < 0 || day > 6))))) throw inputError("Recurrence must be a daily, weekly or monthly schedule.");
  if (input.taskId != null && !(await AITask.exists({ _id: input.taskId, userId }))) throw inputError("Linked task not found.", 404);
  const remindAt = new Date(input.remindAt); const dedupeKey = reminderDedupeKeyFor(input.title, remindAt);
  const existing = await Reminder.findOne({ userId, dedupeKey }); if (existing) return existing;
  if (input.sourceChatType != null && !["direct", "group"].includes(input.sourceChatType)) throw inputError("Source chat type must be direct or group.");
  try { return await Reminder.create({ userId, title: input.title.trim(), remindAt, timezone: input.timezone || process.env.REMINDER_DEFAULT_TIMEZONE || "Asia/Calcutta", originalPhrase: input.originalPhrase || "", dateAssumed: !!input.dateAssumed, timeAssumed: !!input.timeAssumed, recurrence: input.recurrence || null, sourceChatId: input.sourceChatId || null, sourceChatType: input.sourceChatType || null, sourceMessageId: input.sourceMessageId || null, taskId: input.taskId || null, preReminderMinutes: input.preReminderMinutes ?? 10, dedupeKey }); }
  catch (e) { if (e.code === 11000) return Reminder.findOne({ userId, dedupeKey }); throw e; }
};
export const updateReminder = async (id, userId, input) => {
  const allowed = new Set(["title","remindAt","recurrence"]); if (!input || !Object.keys(input).length || Object.keys(input).some((k) => !allowed.has(k))) throw inputError("Reminder update contains unsupported fields.");
  if (input.title != null && (typeof input.title !== "string" || !input.title.trim() || input.title.trim().length > 250)) throw inputError("A valid title is required.");
  if (input.remindAt != null && Number.isNaN(Date.parse(input.remindAt))) throw inputError("A valid reminder time is required.");
  const current = await Reminder.findOne({ _id: id, userId }); if (!current) return null;
  Object.assign(current, input); if (input.remindAt || input.title) current.dedupeKey = reminderDedupeKeyFor(current.title, current.remindAt);
  if (input.remindAt || input.title) {
    const duplicate = await Reminder.exists({ userId, dedupeKey: current.dedupeKey, _id: { $ne: current._id } });
    if (duplicate) throw inputError("A reminder with this title and time already exists.", 409);
  }
  if (current.status === "fired" || current.status === "snoozed" || current.status === "missed") current.status = "scheduled";
  current.firedAt = null; current.snoozedUntil = null; await current.save(); return current;
};
export const deleteReminder = (id, userId) => Reminder.findOneAndDelete({ _id: id, userId });
export const completeReminder = (id, userId) => Reminder.findOneAndUpdate({ _id: id, userId, status: { $in: ["scheduled","snoozed","fired","missed"] } }, { $set: { status: "completed", snoozedUntil: null } }, { new: true });
export const snoozeReminder = async (id, userId, input = {}) => {
  const current = await Reminder.findOne({ _id: id, userId, status: { $in: ["scheduled","snoozed","fired","missed"] } }); if (!current) return null;
  let until; if (input.until != null) { if (Number.isNaN(Date.parse(input.until))) throw inputError("Custom snooze time must be a valid date."); until = new Date(input.until); }
  else if (input.preset === "1h") until = new Date(Date.now() + 60 * 60_000);
  else if (input.preset === "tomorrow") { const p = tzParts(new Date(), current.timezone); const tomorrow = plusDays(new Date(Date.UTC(+p.year, +p.month-1, +p.day)), 1); until = localToUtc(tomorrow.getUTCFullYear(),tomorrow.getUTCMonth()+1,tomorrow.getUTCDate(),9,0,current.timezone); }
  else if (input.preset === "10m" || input.preset == null) until = new Date(Date.now() + 10 * 60_000);
  else throw inputError("Snooze must be 10 minutes, 1 hour, tomorrow, or a custom time.");
  if (until <= new Date()) throw inputError("Snooze time must be in the future.");
  const dedupeKey = reminderDedupeKeyFor(current.title, until);
  if (await Reminder.exists({ userId, dedupeKey, _id: { $ne: current._id } })) throw inputError("A reminder with this title and time already exists.", 409);
  current.remindAt = until; current.dedupeKey = dedupeKey; current.snoozedUntil = until; current.status = "snoozed"; current.firedAt = null; current.deliveredAt = null; await current.save(); return current;
};

export const __test__ = { localToUtc };
