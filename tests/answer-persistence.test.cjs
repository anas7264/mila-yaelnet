"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const app = fs.readFileSync(path.join(__dirname, "..", "static/app.js"), "utf8");

function section(start, end) {
  const a = app.indexOf(start);
  const b = app.indexOf(end, a + start.length);
  assert.notEqual(a, -1, "missing " + start);
  assert.notEqual(b, -1, "missing " + end);
  return app.slice(a, b);
}

test("quiz and typed answers roll back progress and session state on local save failure", () => {
  for (const name of ["function submitCurrent", "function answerTyped"]) {
    const code = section(name, name === "function submitCurrent" ? "function answerChoice" : "function createMatchRound");
    assert.match(code, /captureLearningCheckpoint/);
    assert.match(code, /if \(!persist\(\)\)/);
    assert.match(code, /restoreLearningCheckpoint/);
  }
});

test("matching and flashcard answers roll back on local save failure", () => {
  const matching = section("function handleMatch", "function rateFlashcard");
  const flashcard = section("function rateFlashcard", "function nextQuestion");
  for (const code of [matching, flashcard]) {
    assert.match(code, /captureLearningCheckpoint/);
    assert.match(code, /if \(!persist\(\)\)/);
    assert.match(code, /restoreLearningCheckpoint/);
  }
});

test("session completion is persisted as one transaction with its final answer", () => {
  const next = section("function nextQuestion", "function finishSession");
  const finish = section("function finishSession", "function renderSessionSummary");
  assert.match(next, /captureLearningCheckpoint/);
  assert.match(next, /finishSession\(false\)/);
  assert.match(next, /if \(!persist\(\)\)/);
  assert.match(next, /restoreLearningCheckpoint/);
  assert.match(finish, /persistState && !persist\(\)/);
  assert.match(finish, /restoreLearningCheckpoint/);
});


test("flashcard rating is applied exactly once to the canonical FSRS scheduler", () => {
  const flashcard = section("function rateFlashcard", "function nextQuestion");
  assert.match(flashcard, /createAnswerEventId\(session\.id, session\.current, q\.targetWordId\),\s*\{ rating \}\s*\)/);
  assert.doesNotMatch(flashcard, /scheduleReview/,
    "rateFlashcard must not schedule a second time after recordAnswer");
  const recorder = section("function recordAnswer", "const ADAPTIVE_EVENT_LIMIT");
  assert.match(recorder, /metadata\?\.rating/);
  assert.match(recorder, /window\.MilaFSRS\.reviewCardState/);
  assert.match(recorder, /deferFSRS = metadata\?\.deferFSRS === true/);
  assert.match(recorder, /fsrsState \? \{ fsrs: \{ \.\.\.\(previous\.fsrs \|\| \{\}\), \[direction\]: fsrsState \} \} : \{\}/);
  assert.match(recorder, /schedulePending: deferFSRS/);
  assert.match(recorder, /kind: scheduleOnly \? "review-rating" : "answer"/);
  assert.match(recorder, /activeResult\?\.needsRating && activeResult\.ratingSubmitted/);
});
