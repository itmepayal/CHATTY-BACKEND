import { AITask } from "../models/ai-task.model.js";
import { AIReminder } from "../models/ai-reminder.model.js";

const TASK_VERB_PATTERNS = [
  /\b(?:i will|i'll|please|we need to|don't forget to|make sure to)\s+([^.!?\n]+)/gi,
  /\b(?:todo|task|action item)[:\s]+([^.!?\n]+)/gi,
];

export const extractTasks = async ({ text, chatId = null, userId }) => {
  const clean = text || "";
  const extracted = [];

  for (const pattern of TASK_VERB_PATTERNS) {
    let match;
    while ((match = pattern.exec(clean)) !== null) {
      const taskTitle = match[1].trim();
      if (taskTitle.length > 3 && !extracted.includes(taskTitle)) {
        extracted.push(taskTitle);
      }
    }
  }

  const tasks = [];
  for (const title of extracted) {
    if (userId) {
      try {
        const task = await AITask.create({
          userId,
          title: title.slice(0, 150),
          chatId,
          sourceText: clean.slice(0, 300),
          priority: "medium",
        });
        tasks.push(task);
      } catch (_e) {}
    } else {
      tasks.push({ title, status: "pending", priority: "medium" });
    }
  }

  return { count: tasks.length, tasks };
};

export const suggestReminders = async ({ text, chatId = null, userId }) => {
  const clean = text || "";
  // Check for time markers (tomorrow, friday, 5 pm, etc.)
  const hasTime = /\b(tomorrow|tonight|friday|monday|today at \d+|at \d+ (?:am|pm))\b/i.test(clean);

  if (!hasTime) {
    return { reminderSuggested: false };
  }

  const triggerAt = new Date(Date.now() + 24 * 60 * 60 * 1000); // Default tomorrow

  let reminder = null;
  if (userId) {
    try {
      reminder = await AIReminder.create({
        userId,
        title: clean.slice(0, 100),
        triggerAt,
        chatId,
      });
    } catch (_e) {}
  }

  return {
    reminderSuggested: true,
    reminder: reminder || { title: clean.slice(0, 100), triggerAt },
  };
};

export const getUserTasks = async (userId, status = null) => {
  const query = { userId };
  if (status) query.status = status;
  return AITask.find(query).sort({ createdAt: -1 });
};

export const updateTaskStatus = async (taskId, userId, status) => {
  return AITask.findOneAndUpdate(
    { _id: taskId, userId },
    { status },
    { new: true },
  );
};
