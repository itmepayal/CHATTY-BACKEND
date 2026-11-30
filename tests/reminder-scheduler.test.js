import test from "node:test";
import assert from "node:assert/strict";
import { runReminderSweep } from "../src/modules/ai/services/reminder-scheduler.service.js";
import { snoozeReminder } from "../src/modules/ai/services/reminder.service.js";
import { Reminder } from "../src/modules/ai/models/reminder.model.js";

const equal = (a, b) => a instanceof Date && b instanceof Date ? a.getTime() === b.getTime() : a === b;
const matches = (row, filter) => Object.entries(filter).every(([key, expected]) => {
  if (key === "$or") return expected.some((part) => matches(row, part));
  const actual = row[key];
  if (expected && typeof expected === "object" && !(expected instanceof Date)) return Object.entries(expected).every(([op, value]) => {
    if (op === "$in") return value.includes(actual);
    if (op === "$gt") return actual != null && new Date(actual) > new Date(value);
    if (op === "$gte") return actual != null && new Date(actual) >= new Date(value);
    if (op === "$lt") return actual != null && new Date(actual) < new Date(value);
    if (op === "$lte") return actual != null && new Date(actual) <= new Date(value);
    return false;
  });
  if (expected === null) return actual == null;
  return equal(actual, expected);
});
const fakeModel = (initial) => {
  const rows = structuredClone(initial);
  const query = (value) => ({ limit() { return this; }, lean() { return Promise.resolve(value); } });
  return {
    rows,
    find(filter) { return query(rows.filter((row) => matches(row, filter))); },
    findOneAndUpdate(filter, update) { const row = rows.find((candidate) => matches(candidate, filter)); if (row) { Object.assign(row, update.$set || {}); for (const key of Object.keys(update.$unset || {})) delete row[key]; } return query(row ? structuredClone(row) : null); },
    async updateOne(filter, update, options) { let row = rows.find((candidate) => matches(candidate, filter)); if (!row && options?.upsert) { row = { ...(update.$setOnInsert || {}) }; rows.push(row); } return { matchedCount: row ? 1 : 0 }; },
  };
};

test("due recurring reminder is delivered once and creates the next occurrence", async () => {
  const now = new Date("2026-12-01T00:00:00.000Z");
  const model = fakeModel([{ _id: "weekly-1", userId: "u1", title: "Standup", remindAt: new Date(now.getTime() - 1000), timezone: "Asia/Calcutta", status: "scheduled", recurrence: { freq: "weekly", interval: 1 }, dedupeKey: "weekly", preReminderMinutes: 10, deliveredAt: null }]);
  const delivered = [];
  const deliver = async (r) => { delivered.push(r._id); return { ok: true, status: "sent" }; };
  await runReminderSweep(now, { model, deliver });
  await runReminderSweep(now, { model, deliver });
  assert.deepEqual(delivered, ["weekly-1"]);
  assert.equal(model.rows.find((r) => r._id === "weekly-1").status, "fired");
  assert.equal(model.rows.filter((r) => r._id !== "weekly-1").length, 1);
  assert.equal(model.rows.find((r) => r._id !== "weekly-1").remindAt.toISOString(), "2026-12-07T23:59:59.000Z");
});

test("snoozed due reminder fires once, and missed reminders are recovered after restart", async () => {
  const now = new Date("2026-12-01T00:00:00.000Z");
  const model = fakeModel([
    { _id: "snoozed", userId: "u1", title: "Snoozed", remindAt: new Date(now.getTime() - 1000), status: "snoozed", dedupeKey: "s1", preReminderMinutes: 0, deliveredAt: null },
    { _id: "offline", userId: "u1", title: "Missed while offline", remindAt: new Date(now.getTime() - 10 * 60_000), status: "scheduled", dedupeKey: "s2", preReminderMinutes: 0, deliveredAt: null },
  ]);
  const delivered = [];
  const deliver = async (r, flags) => { delivered.push([r._id, !!flags.missed]); return { ok: true, status: "sent" }; };
  await runReminderSweep(now, { model, deliver });
  await runReminderSweep(now, { model, deliver });
  assert.deepEqual(delivered, [["snoozed", false], ["offline", true]]);
  assert.equal(model.rows.find((r) => r._id === "offline").status, "missed");
  assert.equal(model.rows.find((r) => r._id === "snoozed").status, "fired");
});

test("10-minute snooze reschedules a reminder in the future", async () => {
  const saved = { _id: "r1", userId: "u1", title: "Call", timezone: "Asia/Calcutta", status: "fired", remindAt: new Date(), dedupeKey: "original", async save() { return this; } };
  const findOne = Reminder.findOne; const exists = Reminder.exists;
  Reminder.findOne = async () => saved; Reminder.exists = async () => null;
  try {
    const before = Date.now(); const result = await snoozeReminder("r1", "u1", { preset: "10m" });
    assert.equal(result.status, "snoozed");
    assert.ok(result.remindAt.getTime() >= before + 9 * 60_000);
    assert.ok(result.remindAt.getTime() <= Date.now() + 10 * 60_000);
    assert.equal(result.deliveredAt, null);
  } finally { Reminder.findOne = findOne; Reminder.exists = exists; }
});
