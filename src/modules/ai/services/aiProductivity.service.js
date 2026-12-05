import { createHash } from "node:crypto";
import { AITask } from "../models/ai-task.model.js";
import { Reminder } from "../models/reminder.model.js";
import { reminderDedupeKeyFor, detectReminders } from "./reminder.service.js";
import { generateGeminiContent } from "../providers/gemini.provider.js";

const validPriorities = new Set(["high", "medium", "low"]);
const isTextOrNull = (v) => v === null || typeof v === "string";

export const validateExtraction = (value) => {
  if (!value || typeof value !== "object" || Object.keys(value).some((k) => !["tasks", "isEmpty"].includes(k)) || !Array.isArray(value.tasks) || typeof value.isEmpty !== "boolean") return false;
  if (value.isEmpty !== (value.tasks.length === 0)) return false;
  return value.tasks.every((task) => task && typeof task === "object" && Object.keys(task).every((k) => ["title", "assignee", "dueAt", "dueText", "priority", "dependsOn"].includes(k)) && ["title", "assignee", "dueAt", "dueText", "priority", "dependsOn"].every((k) => Object.hasOwn(task, k)) && typeof task.title === "string" && task.title.trim().length > 0 && isTextOrNull(task.assignee) && isTextOrNull(task.dueText) && isTextOrNull(task.dependsOn) && (task.dueAt === null || (typeof task.dueAt === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(task.dueAt) && !Number.isNaN(Date.parse(task.dueAt)))) && validPriorities.has(task.priority));
};

export const extractTasks = async ({ text, timezone = "Asia/Calcutta", currentDateTime = new Date().toISOString(), userId }) => {
  if (typeof text !== "string" || text.trim().length < 15 || text.length > 2000) throw new Error("Text must contain 15 to 2000 characters.");
  const systemPrompt = `Extract only explicitly stated actionable tasks from the supplied text. Support English, Hindi and Hinglish. Keep each title in the source language. Do not infer tasks, names, owners or deadlines. Decisions, opinions and observations are not tasks. Missing owner is null; everyone/team/sab log is assignee Team. Missing deadline is null. Resolve relative deadlines using timezone ${timezone} and current datetime ${currentDateTime}. Date-only deadlines use 18:00 local time and dueText must append "(6 PM assumed)" to mark that assumption. Output JSON only with exact shape {"tasks":[{"title":"string","assignee":"string|null","dueAt":"ISO8601|null","dueText":"string|null","priority":"high|medium|low","dependsOn":"string|null"}],"isEmpty":boolean}. Include no additional keys.`;
  let lastError;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const output = await generateGeminiContent({ feature: "productivity.tasks", userId, systemPrompt: `${systemPrompt}${attempt ? " Previous output failed validation. Follow the schema exactly." : ""}`, input: text, jsonMode: true, config: { temperature: 0, maxOutputTokens: 1800 } });
    try {
      const parsed = JSON.parse(typeof output === "string" ? output : output?.text || "");
      if (validateExtraction(parsed)) return parsed;
      lastError = new Error("The AI returned tasks in an invalid format.");
    } catch (error) { lastError = error; }
  }
  throw new Error(`Task extraction failed validation after retry: ${lastError?.message || "invalid response"}`);
};

const normalized = (v) => String(v || "").trim().toLocaleLowerCase().replace(/\s+/g, " ");
const dedupeKeyFor = ({ title, assignee, dueAt }) => createHash("sha256").update(JSON.stringify([normalized(title), normalized(assignee), dueAt ? new Date(dueAt).toISOString() : null])).digest("hex");

export const getUserTasks = (userId) => AITask.find({ userId }).sort({ status: 1, dueAt: 1, dueDate: 1, createdAt: -1 }).lean();

export const createTask = async (userId, input) => {
  if (!input || typeof input.title !== "string" || !input.title.trim() || input.title.trim().length > 250) throw new Error("A valid task title is required.");
  if (input.assignee != null && typeof input.assignee !== "string") throw new Error("Assignee must be text or null.");
  if (input.priority && !validPriorities.has(input.priority)) throw new Error("Priority must be high, medium or low.");
  if (input.dueAt != null && Number.isNaN(Date.parse(input.dueAt))) throw new Error("Due date must be a valid ISO date.");
  const dueAt = input.dueAt ? new Date(input.dueAt) : null;
  const safeInput = { title: input.title.trim(), assignee: input.assignee?.trim() || null, dueAt, dueTextOriginal: input.dueTextOriginal || null, priority: input.priority || "medium", sourceChatId: input.sourceChatId || null, description: input.description || "" };
  const key = dedupeKeyFor(safeInput);
  const [indexedMatch, legacyTasks] = await Promise.all([
    AITask.findOne({ userId, dedupeKey: key }).lean(),
    AITask.find({ userId, dedupeKey: null }).select("title assignee dueAt dueDate").lean(),
  ]);
  if (indexedMatch) return indexedMatch;
  const legacyMatch = legacyTasks.find((item) => dedupeKeyFor({ title: item.title, assignee: item.assignee, dueAt: item.dueAt || item.dueDate }) === key);
  if (legacyMatch) return AITask.findById(legacyMatch._id);
  const task = { ...safeInput, userId, dueDate: dueAt, chatId: safeInput.sourceChatId, dedupeKey: key, status: "open" };
  try { return await AITask.create(task); }
  catch (error) {
    if (error?.code === 11000) return AITask.findOne({ userId, dedupeKey: task.dedupeKey });
    throw error;
  }
};

export const updateTask = async (taskId, userId, input) => {
  const allowed = new Set(["title", "assignee", "dueAt", "priority", "status"]);
  if (!input || Object.keys(input).some((key) => !allowed.has(key))) throw new Error("Task update contains unsupported fields.");
  if (Object.hasOwn(input, "title") && (typeof input.title !== "string" || !input.title.trim() || input.title.trim().length > 250)) throw new Error("A valid task title is required.");
  if (Object.hasOwn(input, "assignee") && input.assignee != null && typeof input.assignee !== "string") throw new Error("Assignee must be text or null.");
  if (Object.hasOwn(input, "priority") && !validPriorities.has(input.priority)) throw new Error("Priority must be high, medium or low.");
  if (Object.hasOwn(input, "status") && !["open", "done", "pending", "in_progress", "completed", "cancelled"].includes(input.status)) throw new Error("Invalid task status.");
  if (Object.hasOwn(input, "dueAt") && input.dueAt != null && Number.isNaN(Date.parse(input.dueAt))) throw new Error("Due date must be a valid ISO date.");
  const update = { ...input };
  if (Object.hasOwn(update, "dueAt")) {
    update.dueAt = update.dueAt ? new Date(update.dueAt) : null;
    update.dueDate = update.dueAt;
    update.reminderOneHourSentAt = null;
    update.reminderDueSentAt = null;
    update.reminderOneHourClaimedAt = null;
    update.reminderDueClaimedAt = null;
  }
  if (update.status === "done" || update.status === "completed" || update.status === "cancelled") {
    update.reminderOneHourClaimedAt = null;
    update.reminderDueClaimedAt = null;
  } else if (update.status === "open" || update.status === "pending" || update.status === "in_progress") {
    update.reminderOneHourSentAt = null;
    update.reminderDueSentAt = null;
    update.reminderOneHourClaimedAt = null;
    update.reminderDueClaimedAt = null;
  }
  if (update.status === "done") update.status = "done";
  if (update.status === "open") update.status = "open";
  if (update.title || Object.hasOwn(update, "assignee") || Object.hasOwn(update, "dueAt")) {
    const current = await AITask.findOne({ _id: taskId, userId }).lean();
    if (!current) return null;
    Object.assign(update, { dedupeKey: dedupeKeyFor({ title: Object.hasOwn(update, "title") ? update.title : current.title, assignee: Object.hasOwn(update, "assignee") ? update.assignee : current.assignee, dueAt: Object.hasOwn(update, "dueAt") ? update.dueAt : current.dueAt }) });
  }
  const saved = await AITask.findOneAndUpdate({ _id: taskId, userId }, { $set: update }, { new: true, runValidators: true });
  if (saved) {
    const linked = { taskId: saved._id, userId, status: { $in: ["scheduled", "snoozed"] } };
    if (["done", "completed", "cancelled"].includes(saved.status) || !saved.dueAt) await Reminder.updateMany(linked, { $set: { status: "completed", snoozedUntil: null } });
    else if (saved.dueAt) await Reminder.updateMany(linked, { $set: { title: saved.title, remindAt: saved.dueAt, dedupeKey: reminderDedupeKeyFor(saved.title, saved.dueAt), status: "scheduled", snoozedUntil: null, firedAt: null, deliveredAt: null } });
  }
  return saved;
};

export const deleteTask = async (taskId, userId) => {
  const deleted = await AITask.findOneAndDelete({ _id: taskId, userId });
  if (deleted) await Reminder.deleteMany({ taskId: deleted._id, userId });
  return deleted;
};

export const suggestReminders = async ({ text, chatId, userId, timezone, currentDateTime }) => {
  const result = await detectReminders({ text, sourceChatId: chatId, userId, timezone, currentDateTime });
  return {
    ...result,
    reminderSuggested: result.reminders.length > 0,
  };
};
export const updateTaskStatus = (taskId, userId, status) => updateTask(taskId, userId, { status: status === "completed" ? "done" : status === "pending" ? "open" : status });
