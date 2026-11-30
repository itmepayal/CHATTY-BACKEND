import { AITask } from "../models/ai-task.model.js";
import { dispatchNotificationWithOutcome } from "../../notifications/services/notification.service.js";
import { NOTIFICATION_CATEGORIES, NOTIFICATION_TYPES } from "../../notifications/models/notification.model.js";

const CLAIM_TTL_MS = 5 * 60 * 1000;
let timer = null;
let running = false;

const deliver = async (task, field, claimField, kind) => {
  const stillEligible = await AITask.exists({ _id: task._id, status: { $in: ["open", "pending", "in_progress"] }, dueAt: task.dueAt, [claimField]: { $ne: null } });
  if (!stillEligible) return;
  const key = `ai-task:${task._id}:${kind}`;
  const outcome = await dispatchNotificationWithOutcome({
    recipientId: task.userId,
    category: NOTIFICATION_CATEGORIES.SYSTEM,
    type: NOTIFICATION_TYPES.AI_TASK_REMINDER,
    title: kind === "due" ? "Task due now" : "Task due in one hour",
    body: task.title,
    data: { taskId: String(task._id), dueAt: task.dueAt },
    dedupKey: key,
  });
  if (outcome.ok) {
    await AITask.updateOne({ _id: task._id, [claimField]: { $ne: null } }, { $set: { [field]: new Date() }, $unset: { [claimField]: 1 } });
  } else {
    await AITask.updateOne({ _id: task._id, [claimField]: { $ne: null } }, { $unset: { [claimField]: 1 } });
  }
};

export const runTaskReminderSweep = async (now = new Date()) => {
  if (running) return;
  running = true;
  try {
    const open = { status: { $in: ["open", "pending", "in_progress"] }, dueAt: { $ne: null } };
    const eligible = await AITask.find({ ...open, dueAt: { $lte: new Date(now.getTime() + 60 * 60 * 1000) } }).limit(200).lean();
    for (const task of eligible) {
      const due = new Date(task.dueAt) <= now;
      const kind = due ? "due" : "one-hour";
      const field = due ? "reminderDueSentAt" : "reminderOneHourSentAt";
      const claimField = due ? "reminderDueClaimedAt" : "reminderOneHourClaimedAt";
      if (task[field]) continue;
      const stale = new Date(now.getTime() - CLAIM_TTL_MS);
      const claimed = await AITask.findOneAndUpdate(
        { _id: task._id, status: { $in: ["open", "pending", "in_progress"] }, dueAt: task.dueAt, [field]: null, $or: [{ [claimField]: null }, { [claimField]: { $lt: stale } }] },
        { $set: { [claimField]: now } },
        { new: true },
      ).lean();
      if (claimed) await deliver(claimed, field, claimField, kind);
    }
  } catch (error) {
    console.error("[TaskReminderScheduler] Sweep failed:", error?.message || error);
  } finally { running = false; }
};

export const startTaskReminderScheduler = async () => {
  if (timer) return;
  await runTaskReminderSweep();
  timer = setInterval(() => { void runTaskReminderSweep(); }, 60_000);
  timer.unref?.();
};

export const stopTaskReminderScheduler = () => { if (timer) clearInterval(timer); timer = null; };
