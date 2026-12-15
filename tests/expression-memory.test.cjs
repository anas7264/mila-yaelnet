"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
let memory;
test.before(async () => { memory = await import("../static/expression-memory.mjs"); });

const NOW = "2026-12-15T12:00:00.000Z";

test("new expressions start in the new state and are immediately due", () => {
  const review = memory.createReviewState(NOW);
  assert.equal(review.status, "new");
  assert.equal(review.dueAt, NOW);
  assert.equal(review.repetitions, 0);
  assert.equal(memory.isDue(review, NOW), true);
});

test("review ratings schedule progressively and update mastery state", () => {
  let review = memory.createReviewState(NOW);
  review = memory.scheduleReview(review, "good", NOW);
  assert.equal(review.intervalDays, 1);
  assert.equal(review.status, "learning");
  assert.equal(review.repetitions, 1);

  review = memory.scheduleReview(review, "easy", "2026-12-16T12:00:00.000Z");
  assert.ok(review.intervalDays > 1);
  assert.equal(review.repetitions, 2);

  review = memory.scheduleReview(review, "easy", "2026-12-17T12:00:00.000Z");
  review = memory.scheduleReview(review, "easy", "2026-12-18T12:00:00.000Z");
  assert.equal(review.status, "mastered");
  assert.ok(Date.parse(review.dueAt) > Date.parse("2026-12-18T12:00:00.000Z"));
});

test("hard ratings shorten intervals, reduce ease, and invalid ratings are rejected", () => {
  const initial = { ...memory.createReviewState(NOW), repetitions: 3, intervalDays: 12, ease: 2.4 };
  const hard = memory.scheduleReview(initial, "hard", NOW);
  assert.ok(hard.intervalDays < initial.intervalDays);
  assert.ok(hard.ease < initial.ease);
  assert.throws(() => memory.scheduleReview(initial, "impossible", NOW), /rating/i);
});

test("manual status changes preserve the schedule and validate supported states", () => {
  const initial = memory.createReviewState(NOW);
  const mastered = memory.setReviewStatus(initial, "mastered");
  assert.equal(mastered.status, "mastered");
  assert.equal(mastered.dueAt, initial.dueAt);
  assert.equal(memory.isDue(mastered, NOW), true);
  assert.throws(() => memory.setReviewStatus(initial, "forgotten"), /status/i);
});

test("cloze generation hides one or more words without exposing them in the prompt", () => {
  const result = memory.createCloze("חשוב ללמוד עברית בכל יום", 2);
  assert.equal(result.hiddenCount, 2);
  assert.doesNotMatch(result.prompt, /ללמוד|בכל/);
  assert.deepEqual(result.answers.sort(), ["ללמוד", "בכל"].sort());
  assert.equal(memory.createCloze("שלום", 1).hiddenCount, 0);
});

test("review queue prioritizes overdue items and limits quick sessions to five", () => {
  const expressions = Array.from({ length: 8 }, (_, index) => ({
    id: String(index),
    memory: {
      ...memory.createReviewState(NOW),
      status: index < 2 ? "learning" : "new",
      dueAt: index === 0 ? "2026-12-14T12:00:00.000Z" : NOW
    }
  }));
  const queue = memory.buildReviewQueue(expressions, { now: NOW, limit: 5, dueOnly: true });
  assert.equal(queue.length, 5);
  assert.equal(queue[0].id, "0");
});

test("related expressions are ranked by meaningful shared words and exclude self", () => {
  const current = { id: "a", title: "التعليم والتعلم", paragraphs: ["التعلم يساعد الطالب على النجاح"] };
  const related = [
    { id: "a", title: "التعليم والتعلم", paragraphs: ["التعلم يساعد الطالب"] },
    { id: "b", title: "أهمية التعلم", paragraphs: ["التعلم المستمر يحقق النجاح"] },
    { id: "c", title: "الرياضة والصحة", paragraphs: ["النشاط البدني مفيد"] }
  ];
  assert.deepEqual(memory.findRelatedExpressions(current, related).map(item => item.id), ["b"]);
});

test("normalization repairs missing legacy review metadata without accepting corrupt values", () => {
  const normalized = memory.normalizeReview(null, NOW);
  assert.equal(normalized.status, "new");
  assert.equal(normalized.dueAt, NOW);
  assert.throws(() => memory.normalizeReview({ status: "bad", dueAt: NOW }, NOW), /review/i);
});

test("legacy expression documents receive default review metadata and preserve it on update", async () => {
  const model = await import("../static/expression-model.mjs");
  const paragraph = model.createParagraph({ sourceText: "שלום עולם", now: NOW });
  const expression = model.createExpression({ id: "64000000-0000-4000-8000-000000000001", title: "Legacy", paragraphs: [paragraph], now: NOW });
  const legacy = { ...expression };
  delete legacy.memory;
  const validated = model.validateExpression(legacy);
  assert.equal(validated.ok, true);
  assert.equal(validated.value.memory.status, "new");
  assert.equal(validated.value.memory.dueAt, NOW);
  const updated = model.updateExpressionMemory(validated.value, { ...validated.value.memory, personalHint: "مقدمة عن الموضوع" }, NOW);
  assert.equal(updated.memory.personalHint, "مقدمة عن الموضوع");
});

test("review metadata rejects accessors, inherited fields, symbols, and unknown properties", () => {
  const valid = memory.createReviewState(NOW);
  const accessor = { ...valid };
  Object.defineProperty(accessor, "personalHint", { enumerable: true, get() { throw new Error("getter executed"); } });
  assert.throws(() => memory.normalizeReview(accessor, NOW), /review/i);
  assert.throws(() => memory.normalizeReview({ ...valid, unexpected: true }, NOW), /review/i);
  const symbol = { ...valid, [Symbol("extra")]: true };
  assert.throws(() => memory.normalizeReview(symbol, NOW), /review/i);
  const inherited = Object.create(valid);
  assert.throws(() => memory.normalizeReview(inherited, NOW), /review/i);
});

test("recall normalization ignores Hebrew niqqud, Arabic tashkeel, punctuation, and extra spaces", () => {
  assert.equal(memory.normalizeRecallAnswer("שָׁלוֹם،"), memory.normalizeRecallAnswer("שלום"));
  assert.equal(memory.normalizeRecallAnswer("مُسَاوَاة"), memory.normalizeRecallAnswer("مساواة"));
  assert.equal(memory.normalizeRecallAnswer("  שלום   עולם! "), memory.normalizeRecallAnswer("שלום עולם"));
});
