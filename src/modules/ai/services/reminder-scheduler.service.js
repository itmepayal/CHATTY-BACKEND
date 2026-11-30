import { Reminder } from "../models/reminder.model.js";
import { dispatchNotificationWithOutcome } from "../../notifications/services/notification.service.js";
import { NOTIFICATION_CATEGORIES, NOTIFICATION_TYPES } from "../../notifications/models/notification.model.js";
import { sendPushToUser } from "../../notifications/services/web-push.service.js";
import { reminderDedupeKeyFor } from "./reminder.service.js";

let timer = null;
let running = false;
const notify = async (reminder, { early = false, missed = false } = {}) => {
  const message = {
  recipientId: reminder.userId,
  category: NOTIFICATION_CATEGORIES.SYSTEM,
  type: NOTIFICATION_TYPES.REMINDER_FIRED,
  title: missed ? "Missed reminder" : early ? "Reminder coming up" : reminder.title,
  body: early ? `Due in ${reminder.preReminderMinutes} minutes` : reminder.title,
  data: { reminderId: String(reminder._id), remindAt: reminder.remindAt, title: reminder.title, early, missed },
  dedupKey: `reminder:${reminder._id}:${early ? "pre" : reminder.firedAt?.toISOString() || "due"}`,
  };
  const outcome = await dispatchNotificationWithOutcome(message);
  if (outcome.ok) await sendPushToUser(reminder.userId, { title: message.title, body: message.body, tag: message.dedupKey, data: message.data });
  return outcome;
};
const nextOccurrence = (reminder) => {
  const occurrence = new Date(reminder.remindAt); const { freq, interval = 1 } = reminder.recurrence || {};
  if (freq === "daily") occurrence.setUTCDate(occurrence.getUTCDate() + interval);
  else if (freq === "weekly") occurrence.setUTCDate(occurrence.getUTCDate() + interval * 7);
  else if (freq === "monthly") {
    const day = occurrence.getUTCDate();
    const monthStart = new Date(Date.UTC(occurrence.getUTCFullYear(), occurrence.getUTCMonth() + interval, 1));
    const lastDay = new Date(Date.UTC(monthStart.getUTCFullYear(), monthStart.getUTCMonth() + 1, 0)).getUTCDate();
    occurrence.setUTCFullYear(monthStart.getUTCFullYear(), monthStart.getUTCMonth(), Math.min(day, lastDay));
  }
  return occurrence;
};
const createNextOccurrence = async (reminder, now, model = Reminder) => {
  if (!reminder.recurrence) return;
  const nextAt = nextOccurrence(reminder);
  if (nextAt <= now) return;
  const dedupeKey = reminderDedupeKeyFor(reminder.title, nextAt);
  await model.updateOne({ userId: reminder.userId, dedupeKey }, { $setOnInsert: { userId: reminder.userId, title: reminder.title, remindAt: nextAt, timezone: reminder.timezone, originalPhrase: reminder.originalPhrase, dateAssumed: reminder.dateAssumed, timeAssumed: reminder.timeAssumed, recurrence: reminder.recurrence, status: "scheduled", sourceChatId: reminder.sourceChatId, sourceChatType: reminder.sourceChatType, sourceMessageId: reminder.sourceMessageId, taskId: reminder.taskId, preReminderMinutes: reminder.preReminderMinutes, dedupeKey } }, { upsert: true });
};

export const runReminderSweep = async (now = new Date(), { model = Reminder, deliver = notify } = {}) => {
  if (running) return; running = true;
  try {
    const preDue = await model.find({ status: "scheduled", preReminderMinutes: { $gt: 0 }, preNotifiedAt: null, remindAt: { $gt: now, $lte: new Date(now.getTime() + 24 * 60 * 60_000) } }).limit(200).lean();
    for (const row of preDue) {
      const threshold = row.remindAt.getTime() - row.preReminderMinutes * 60_000;
      if (threshold > now.getTime()) continue;
      const claimed = await model.findOneAndUpdate({ _id: row._id, status: "scheduled", preNotifiedAt: null }, { $set: { preNotifiedAt: now } }, { new: true }).lean();
      if (claimed) await deliver(claimed, { early: true });
    }

    // Missed reminders from downtime remain visible and still produce a catch-up notification.
    const missedRows = await model.find({ status: { $in: ["scheduled", "snoozed"] }, remindAt: { $lt: new Date(now.getTime() - 5 * 60_000) } }).limit(200).lean();
    for (const row of missedRows) {
      const claimed = await model.findOneAndUpdate({ _id: row._id, status: row.status, remindAt: row.remindAt }, { $set: { status: "missed", missedAt: now, firedAt: now } }, { new: true }).lean();
      // Notification delivery is recovered from the persisted pending state below.
    }

    const dueRows = await model.find({ status: { $in: ["scheduled", "snoozed"] }, remindAt: { $lte: now, $gte: new Date(now.getTime() - 5 * 60_000) } }).limit(200).lean();
    for (const row of dueRows) {
      const claimed = await model.findOneAndUpdate({ _id: row._id, status: row.status, remindAt: row.remindAt }, { $set: { status: "fired", firedAt: now, snoozedUntil: null } }, { new: true }).lean();
      if (!claimed) continue;
    }

    const staleClaim = new Date(now.getTime() - 2 * 60_000);
    const pendingDeliveries = await model.find({ status: { $in: ["fired", "missed"] }, deliveredAt: null, $or: [{ deliveryClaimedAt: null }, { deliveryClaimedAt: { $lt: staleClaim } }] }).limit(200).lean();
    for (const row of pendingDeliveries) {
      const claimed = await model.findOneAndUpdate({ _id: row._id, status: row.status, deliveredAt: null, $or: [{ deliveryClaimedAt: null }, { deliveryClaimedAt: { $lt: staleClaim } }] }, { $set: { deliveryClaimedAt: now } }, { new: true }).lean();
      if (!claimed) continue;
      const outcome = await deliver(claimed, { missed: claimed.status === "missed" });
      if (claimed.status === "fired" && claimed.recurrence) await createNextOccurrence(claimed, now, model);
      if (outcome.ok || outcome.status === "suppressed" || outcome.permanentFailure) await model.updateOne({ _id: claimed._id, deliveryClaimedAt: now }, { $set: { deliveredAt: now }, $unset: { deliveryClaimedAt: 1 } });
    }
  } catch (error) { console.error("[ReminderScheduler] Sweep failed:", error?.message || error); }
  finally { running = false; }
};

export const startReminderScheduler = async () => { if (timer) return; await runReminderSweep(); timer = setInterval(() => void runReminderSweep(), 30_000); timer.unref?.(); };
export const stopReminderScheduler = () => { if (timer) clearInterval(timer); timer = null; };
