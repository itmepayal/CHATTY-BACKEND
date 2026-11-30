import test from "node:test";
import assert from "node:assert/strict";
import { validateLandingContent } from "../src/modules/landing/landing-content.service.js";

const sample = () => ({ hero: { title: "hello", primaryUrl: "javascript:alert(1)", secondaryUrl: "https://chatty.example" }, about: { description: "<script>alert(1)</script>", highlights: ["a"] }, information: { name: "Chatty", logoUrl: "data:image/svg+xml,x" }, features: [{ id: "one", title: "One", imageUrl: "//evil.example/image.jpg" }, { id: "two", title: "Two" }], faq: [{ question: "Q", answer: "A" }] });

test("landing content sanitizes URLs, strips control characters and preserves feature order", () => {
  const content = validateLandingContent(sample());
  assert.equal(content.hero.primaryUrl, "");
  assert.equal(content.hero.secondaryUrl, "https://chatty.example");
  assert.equal(content.information.logoUrl, "");
  assert.equal(content.features[0].imageUrl, "");
  assert.deepEqual(content.features.map((f) => f.order), [0, 1]);
  assert.equal(content.faq[0].answer, "A");
});

test("landing content rejects oversized collections", () => {
  const content = sample(); content.features = Array.from({ length: 61 }, (_, i) => ({ id: String(i) }));
  assert.throws(() => validateLandingContent(content), /exceeds allowed item limits/);
});
