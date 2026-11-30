import test from "node:test";
import assert from "node:assert/strict";
import { detectReminders, resolveLocalDateExpression } from "../src/modules/ai/services/reminder.service.js";

const resolve = (phrase, base, timezone = "Asia/Calcutta") => resolveLocalDateExpression(phrase, { now: new Date(base), timezone });

test("resolves next-day 5 PM as India Standard Time", () => {
  const result = resolve("tomorrow at 5 PM", "2026-11-30T05:00:00.000Z");
  assert.equal(result.remindAt.toISOString(), "2026-12-01T11:30:00.000Z");
  assert.equal(result.timeAssumed, false);
});

test("resolves Hindi kal subah 9 baje", () => {
  const result = resolve("kal subah 9 baje meeting hai", "2026-11-30T05:00:00.000Z");
  assert.equal(result.remindAt.toISOString(), "2026-12-01T03:30:00.000Z");
});

test("handles midnight without shifting the calendar date", () => {
  const result = resolve("tomorrow at 12 AM", "2026-11-30T05:00:00.000Z");
  assert.equal(result.remindAt.toISOString(), "2026-11-30T18:30:00.000Z");
});

test("handles month end and the DST-free Asia/Calcutta zone", () => {
  const result = resolve("tomorrow 9 AM", "2026-01-31T04:00:00.000Z");
  assert.equal(result.remindAt.toISOString(), "2026-02-01T03:30:00.000Z");
  assert.equal(resolve("tomorrow 9 AM", "2026-01-31T04:00:00.000Z", "Asia/Calcutta").remindAt.toISOString(), result.remindAt.toISOString());
});

test("preserves a resolved past time instead of silently moving it", () => {
  const now = "2026-11-30T06:00:00.000Z";
  const result = resolve("today at 9 AM", now);
  assert.ok(result.remindAt < new Date(now));
});

test("resolves relative durations and next weekday recurrence time", () => {
  assert.equal(resolve("in 2 hours", "2026-11-30T05:00:00.000Z").remindAt.toISOString(), "2026-11-30T07:00:00.000Z");
  assert.equal(resolve("next Monday at 10:30 AM", "2026-11-30T05:00:00.000Z").remindAt.toISOString(), "2026-12-07T05:00:00.000Z");
});

test("resolves parso and a deadline before Friday", () => {
  assert.equal(resolve("parso at 9 AM", "2026-11-30T05:00:00.000Z").remindAt.toISOString(), "2026-12-02T03:30:00.000Z");
  assert.equal(resolve("Friday se pehle at 9 AM", "2026-11-30T05:00:00.000Z").remindAt.toISOString(), "2026-12-03T03:30:00.000Z");
});

test("defaults a date-only month expression to 9 AM IST", () => {
  const result = resolve("15 Dec", "2026-11-30T05:00:00.000Z");
  assert.equal(result.remindAt.toISOString(), "2026-12-15T03:30:00.000Z");
  assert.equal(result.timeAssumed, true);
});

test("a text with no temporal cue returns an empty result without calling the model", async () => {
  assert.deepEqual(await detectReminders({ text: "The movie was great and the acting was excellent." }), { reminders: [], isEmpty: true });
});
