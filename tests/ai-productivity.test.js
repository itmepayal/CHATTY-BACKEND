import test from "node:test";
import assert from "node:assert/strict";
import { validateExtraction } from "../src/modules/ai/services/aiProductivity.service.js";

const valid = {
  tasks: [{ title: "Send the invoice", assignee: "Rohit", dueAt: "2026-11-30T18:00:00+05:30", dueText: "kal tak (6 PM assumed)", priority: "medium", dependsOn: null }],
  isEmpty: false,
};

test("accepts a complete strict extraction result", () => {
  assert.equal(validateExtraction(valid), true);
});

test("rejects malformed task fields, invalid dates, extra keys and inconsistent empty state", () => {
  assert.equal(validateExtraction({ ...valid, extra: true }), false);
  assert.equal(validateExtraction({ ...valid, isEmpty: true }), false);
  assert.equal(validateExtraction({ tasks: [{ ...valid.tasks[0], dueAt: "tomorrow" }], isEmpty: false }), false);
  assert.equal(validateExtraction({ tasks: [{ ...valid.tasks[0], priority: "urgent" }], isEmpty: false }), false);
  assert.equal(validateExtraction({ tasks: [{ ...valid.tasks[0], extra: "invented" }], isEmpty: false }), false);
  assert.equal(validateExtraction({ tasks: [], isEmpty: true }), true);
});
