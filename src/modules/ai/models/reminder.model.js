import mongoose from "mongoose";

const recurrenceSchema = new mongoose.Schema({
  freq: { type: String, enum: ["daily", "weekly", "monthly"], required: true },
  interval: { type: Number, min: 1, default: 1 },
  byWeekday: [{ type: Number, min: 0, max: 6 }],
}, { _id: false });

const reminderSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
  title: { type: String, required: true, trim: true, maxlength: 250 },
  remindAt: { type: Date, required: true },
  timezone: { type: String, required: true, default: "Asia/Calcutta" },
  originalPhrase: { type: String, default: "", maxlength: 500 },
  dateAssumed: { type: Boolean, default: false },
  timeAssumed: { type: Boolean, default: false },
  recurrence: { type: recurrenceSchema, default: null },
  status: { type: String, enum: ["scheduled", "fired", "snoozed", "dismissed", "completed", "missed"], default: "scheduled", index: true },
  sourceChatId: { type: String, default: null },
  sourceChatType: { type: String, enum: ["direct", "group", null], default: null },
  sourceMessageId: { type: String, default: null },
  taskId: { type: mongoose.Schema.Types.ObjectId, ref: "AITask", default: null },
  preReminderMinutes: { type: Number, min: 0, max: 1440, default: 10 },
  firedAt: { type: Date, default: null },
  preNotifiedAt: { type: Date, default: null },
  deliveredAt: { type: Date, default: null },
  deliveryClaimedAt: { type: Date, default: null },
  snoozedUntil: { type: Date, default: null },
  missedAt: { type: Date, default: null },
  dedupeKey: { type: String, required: true },
}, { timestamps: true });

reminderSchema.index({ status: 1, remindAt: 1 });
reminderSchema.index({ userId: 1, dedupeKey: 1 }, { unique: true });
export const Reminder = mongoose.models.Reminder || mongoose.model("Reminder", reminderSchema);
export default Reminder;
