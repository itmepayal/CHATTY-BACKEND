import test from "node:test";
import assert from "node:assert/strict";
import { canReserveUsage, getIstMonthWindow } from "../src/modules/ai/services/ai-token-usage.service.js";

test("AI token quota month window follows Asia/Kolkata calendar boundaries", () => {
  const justBeforeIstMidnight = getIstMonthWindow(new Date("2026-10-31T18:29:59.999Z"));
  const atIstMidnight = getIstMonthWindow(new Date("2026-10-31T18:30:00.000Z"));
  assert.equal(justBeforeIstMidnight.monthKey, "2026-10");
  assert.equal(atIstMidnight.monthKey, "2026-11");
  assert.equal(atIstMidnight.start.toISOString(), "2026-10-31T18:30:00.000Z");
});

test("quota allows a reservation exactly at the limit and blocks one token over", () => {
  assert.equal(canReserveUsage({ used: 95, estimate: 5, limit: 100 }), true);
  assert.equal(canReserveUsage({ used: 95, estimate: 6, limit: 100 }), false);
});

test("concurrent quota reservations are evaluated against occupied and pending tokens", () => {
  const limit = 100;
  const firstReservation = { used: 50, estimate: 30, limit };
  assert.equal(canReserveUsage(firstReservation), true);
  assert.equal(canReserveUsage({ used: 80, estimate: 21, limit }), false);
});
