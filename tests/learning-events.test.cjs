"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const STORE = require("../static/storage.js");

test("learning answer events survive state sanitization with bounded validated payloads", () => {
  const state = STORE.createDefaultState();
  state.learningEvents = {
    "answer:event-1": {
      eventId: "event-1",
      wordId: "word-1",
      correct: false,
      selectedWordId: "word-2",
      source: "التدريب التكيفي",
      at: 1730000000000,
      date: "2026-11-23",
      direction: "ar-he",
      retentionBand: "4-7-days",
      fsrsDueAt: "2026-11-25T00:00:00.000Z",
      fsrsRevlog: {
        cardId: "word-4::he-ar",
        dueAt: "2026-11-25T00:00:00.000Z",
        lastReviewAt: null,
        reviewTime: "2026-11-24T00:00:00.000Z",
        stabilityFast: 0,
        stability: 0,
        difficulty: 0,
        scheduledDays: 0,
        state: 0,
        scheduleStatus: "new",
        rating: 3
      }
    },
    "answer:bad": { wordId: {}, correct: "yes" },
    "__proto__": { wordId: "word-3", correct: true }
  };
  const clean = STORE.sanitizeState(state);
  assert.deepEqual(clean.learningEvents["answer:event-1"], {
    eventId: "event-1",
    wordId: "word-1",
    kind: "answer",
    rating: null,
    correct: false,
    selectedWordId: "word-2",
    source: "التدريب التكيفي",
    at: 1730000000000,
    date: "2026-11-23",
    direction: "ar-he",
    retentionBand: "4-7-days",
    fsrsDueAt: "2026-11-25T00:00:00.000Z",
    fsrsRevlog: {
        cardId: "word-4::he-ar",
        dueAt: "2026-11-25T00:00:00.000Z",
        lastReviewAt: null,
        reviewTime: "2026-11-24T00:00:00.000Z",
        stabilityFast: 0,
        stability: 0,
        difficulty: 0,
        scheduledDays: 0,
        state: 0,
        scheduleStatus: "new",
        rating: 3
      },
    section: "adaptive",
    mode: "",
    scope: "",
    sessionId: null
  });
  assert.equal(clean.learningEvents["answer:bad"], undefined);
  assert.equal(Object.keys(clean.learningEvents).length, 1);
});

test("learning answer event journal is bounded to the latest 2048 events", () => {
  const state = STORE.createDefaultState();
  state.learningEvents = {};
  for (let i = 0; i < 2050; i++) {
    state.learningEvents["answer:event-" + i] = {
      eventId: "event-" + i, wordId: "word-" + i, correct: true, at: i
    };
  }
  const clean = STORE.sanitizeState(state);
  assert.equal(Object.keys(clean.learningEvents).length, 2048);
  assert.equal(clean.learningEvents["answer:event-0"], undefined);
  assert.ok(clean.learningEvents["answer:event-2049"]);
});

test("answer recording attaches event payload and adaptive direction metadata", () => {
  const app = fs.readFileSync(path.join(__dirname, "..", "static/app.js"), "utf8");
  assert.match(app, /state\.learningEvents\[ledgerKey\] = \{/);
  assert.match(app, /^\s*direction,$/m);
  assert.match(app, /kind: scheduleOnly \? "review-rating" : "answer"/);
  assert.match(app, /rating: requestedRating/);
  assert.match(app, /recordAnswer\(wordId, event\.correct, null, "التدريب التكيفي", eventId, \{/);
  assert.match(app, /sessionId: event\.sessionId/);
  assert.match(app, /retentionBand: event\.retentionBand/);
  assert.match(app, /fsrsDueAt/);
  assert.match(app, /fsrsRevlog: fsrsState\.revlog/);
  assert.match(app, /fsrsIntervalDaysTotal/);
  assert.match(fs.readFileSync(path.join(__dirname, "..", "static/storage.js"), "utf8"), /sanitizeFSRSRevlog/);
  assert.match(fs.readFileSync(path.join(__dirname, "..", "static/storage.js"), "utf8"), /retentionBand/);
  assert.match(fs.readFileSync(path.join(__dirname, "..", "static/storage.js"), "utf8"), /fsrsDueAt/);
assert.match(app, /section: "adaptive"/);
assert.match(app, /const answerEvents = Object\.values\(state\.learningEvents \|\| \{\}\)/);
assert.match(app, /توزيع الإجابات حسب أقسام الموقع/);
assert.match(app, /آخر الإجابات المسجلة/);
  assert.match(app, /state\.learningEvents = previousLearningEvents/);
});

test("learning event analytics metadata survives sanitization for all sections", () => {
  const state = STORE.createDefaultState();
  state.learningEvents = {
    "answer:adaptive": {
      eventId: "adaptive", wordId: "w1", correct: true, at: 100,
      source: "التدريب التكيفي", direction: "he-ar",
      section: "adaptive", mode: "adaptive-he-ar", scope: "adaptive",
      sessionId: "adaptive-session"
    },
    "answer:flashcard": {
      eventId: "flashcard", wordId: "w2", correct: false, at: 200,
      source: "جلسة البطاقات", direction: "ar-he",
      section: "flashcards", mode: "flashcards", scope: "due",
      sessionId: "session-2"
    },
    "answer:review": {
      eventId: "review", wordId: "w3", correct: true, at: 300,
      kind: "review-rating", rating: "easy", section: "review"
    }
  };
  const clean = STORE.sanitizeState(state);
  assert.equal(clean.learningEvents["answer:adaptive"].section, "adaptive");
  assert.equal(clean.learningEvents["answer:adaptive"].mode, "adaptive-he-ar");
  assert.equal(clean.learningEvents["answer:adaptive"].scope, "adaptive");
  assert.equal(clean.learningEvents["answer:adaptive"].sessionId, "adaptive-session");
  assert.equal(clean.learningEvents["answer:flashcard"].section, "flashcards");
  assert.equal(clean.learningEvents["answer:flashcard"].mode, "flashcards");
  assert.equal(clean.learningEvents["answer:review"].section, "review");
  assert.equal(clean.learningEvents["answer:review"].kind, "review-rating");
});

test("invalid self-reported retention and FSRS dates are discarded without losing the answer event", () => {
  const state = STORE.createDefaultState();
  state.learningEvents = {
    "answer:invalid-telemetry": {
      eventId: "invalid-telemetry", wordId: "word-4", correct: true, at: 500,
      retentionBand: "forever", fsrsDueAt: "not-a-date",
      fsrsRevlog: { cardId: "x", dueAt: "not-a-date" }, section: "adaptive"
    }
  };
  const clean = STORE.sanitizeState(state);
  const event = clean.learningEvents["answer:invalid-telemetry"];
  assert.ok(event);
  assert.equal(event.retentionBand, undefined);
  assert.equal(event.fsrsDueAt, undefined);
  assert.equal(event.fsrsRevlog, undefined);
});
