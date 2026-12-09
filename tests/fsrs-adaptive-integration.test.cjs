"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Engine = require("../static/adaptive-engine.js");

const words = [
  { id: "due", he: "מילה", ar: "كلمة" },
  { id: "new", he: "חדש", ar: "جديد" },
  { id: "future", he: "מחר", ar: "غدًا" }
];

test("FSRS due cards precede new cards and future cards in adaptive sessions", () => {
  const now = Date.now();
  const scheduleFor = id => id === "due"
    ? { dueAt: now - 60_000 }
    : id === "future" ? { dueAt: now + 86_400_000 } : null;
  const state = Engine.startSession(Engine.createState(), words, "he-ar", () => 0, scheduleFor);
  assert.deepEqual(state.session.queue, ["due", "new", "future"]);
});

test("adaptive answers remain pending until a self-rating is recorded", () => {
  const initial = Engine.startSession(Engine.createState(), [words[0]], "he-ar", () => 0);
  const question = Engine.currentQuestion(initial, [words[0]]);
  const answered = Engine.submitAnswer(initial, [words[0]], "كلمة", { questionId: question.questionId, now: 1000 });
  assert.equal(answered.accepted, true);
  assert.equal(answered.state.session.lastResult.ratingSubmitted, false);
  const restored = Engine.normalizeState(JSON.parse(JSON.stringify(answered.state)));
  assert.equal(restored.session.lastResult.ratingSubmitted, false);
});

test("adaptive self-rating is the only point that sends an FSRS review event", () => {
  const ui = fs.readFileSync(path.join(__dirname, "../static/adaptive-ui.js"), "utf8");
  const app = fs.readFileSync(path.join(__dirname, "../static/app.js"), "utf8");
  const submit = ui.slice(ui.indexOf("function submitAdaptiveAnswer"), ui.indexOf("function rateAdaptiveAnswer"));
  const rate = ui.slice(ui.indexOf("function rateAdaptiveAnswer"), ui.indexOf("function handleAction"));
  assert.doesNotMatch(submit, /recordAdaptiveAnswer/);
  assert.match(rate, /recordAdaptiveAnswer/);
  assert.match(rate, /rating,/);
  assert.match(rate, /retentionBand: result\.retentionBand/);
  assert.match(rate, /Engine\.applySelfRating/);
  assert.match(ui, /data-adaptive-retention/);
  assert.match(app, /!\["again", "hard", "good", "easy"\]\.includes\(event\.rating\)/);
  assert.match(app, /retentionBand: event\.retentionBand/);
  assert.match(app, /getFSRSCard/);
});

test("normal quiz answers defer scheduling and one self-rating creates the FSRS event", () => {
  const app = fs.readFileSync(path.join(__dirname, "../static/app.js"), "utf8");
  const merge = fs.readFileSync(path.join(__dirname, "../sync-merge-core.mjs"), "utf8");
  const storage = fs.readFileSync(path.join(__dirname, "../static/storage.js"), "utf8");
  const submit = app.slice(app.indexOf("function submitCurrent"), app.indexOf("function answerChoice"));
  const typed = app.slice(app.indexOf("function answerTyped"), app.indexOf("function createMatchRound"));
  const rating = app.slice(app.indexOf("function setReviewRating"), app.indexOf("function beginSession"));
  assert.match(submit, /deferFSRS: true/);
  assert.match(typed, /deferFSRS: true/);
  assert.match(rating, /scheduleOnly: true/);
  assert.match(rating, /ui\.session\.direction === "ar-he"/);
  assert.match(rating, /activeResult\?\.needsRating && activeResult\.ratingSubmitted/);
  assert.match(merge, /event\.schedulePending !== true/);
  assert.match(storage, /item\.schedulePending === true/);
});

test("matching pairs defer correct-answer scheduling until each pair is self-rated", () => {
  const app = fs.readFileSync(path.join(__dirname, "../static/app.js"), "utf8");
  const render = app.slice(app.indexOf("function renderMatching"), app.indexOf("function completeMatchRoundIfRated"));
  const match = app.slice(app.indexOf("function handleMatch"), app.indexOf("function rateFlashcard"));
  assert.match(render, /data-action="rate-word"/);
  assert.match(render, /data-rating="hard"/);
  assert.match(match, /deferFSRS: true/);
  assert.match(app, /ui\.session\?\.mode === "matching"/);
  assert.match(app, /completeMatchRoundIfRated\(ui\.session\)/);
});

test("sessions cannot be ended while a revealed answer is still awaiting its FSRS rating", () => {
  const app = fs.readFileSync(path.join(__dirname, "../static/app.js"), "utf8");
  const finish = app.slice(app.indexOf("function finishSession"), app.indexOf("function renderSessionSummary"));
  assert.match(finish, /session\.results\.some\(result => result\?\.needsRating && !result\.ratingSubmitted\)/);
  assert.match(finish, /لا تضيع مراجعات FSRS-7/);
});

test("FSRS self-rating is mandatory before advancing a typed or choice question", () => {
  const app = fs.readFileSync(path.join(__dirname, "../static/app.js"), "utf8");
  const next = app.slice(app.indexOf("function nextQuestion"), app.indexOf("function finishSession"));
  assert.match(next, /previousResult\?\.needsRating && !previousResult\.ratingSubmitted/);
});
