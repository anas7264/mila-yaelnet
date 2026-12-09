"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
let createSnapshot;
let mergeSnapshots;
test.before(async () => {
  ({ createSnapshot } = await import("../sync-core.mjs"));
  ({ mergeSnapshots } = await import("../sync-merge-core.mjs"));
});

const MAIN = "mila-yaelnet-studio-v3";
const ADAPTIVE = "mila-yaelnet-adaptive-v1";
const reviewFSRS = (previous, wordId, direction, rating, at) => {
  const prior = previous?.card || {};
  const reps = (Number(prior.reps) || 0) + 1;
  return {
    version: 1, wordId, direction,
    card: {
      cardId: wordId + "::" + direction,
      dueAt: new Date(at + (rating === "again" ? 60000 : 86400000)).toISOString(),
      lastReviewAt: new Date(at).toISOString(),
      stabilityFast: (Number(prior.stabilityFast) || 0) + 1,
      stability: (Number(prior.stability) || 0) + 1,
      difficulty: 5,
      reps,
      lapses: (Number(prior.lapses) || 0) + (rating === "again" ? 1 : 0),
      scheduledDays: rating === "again" ? 0 : 1,
      state: rating === "again" ? 1 : 2,
      scheduleStatus: rating === "again" ? "learning" : "review"
    }
  };
};
const snapshot = (main, adaptive = null) => createSnapshot([
  [MAIN, JSON.stringify(main)],
  ...(adaptive ? [[ADAPTIVE, JSON.stringify(adaptive)]] : [])
]);
const baseProgress = {
  attempts: 2, correct: 1, incorrect: 1, mistakes: 1, consecutiveCorrect: 0,
  fsrs: {}, lastAnswerAt: 100, favorite: false, mastered: false
};
const baseMain = () => ({
  version: 3, migrations: {}, extras: [], progress: { "word-1": { ...baseProgress } },
  mistakes: [], sessions: [], settings: { theme: "light", dailyGoal: 10 },
  daily: { lastDate: "2026-11-22", streak: 3, completed: 2 },
  legacyTotals: null, adaptiveEventIds: { "answer:old": 100 },
  learningEvents: {
    "answer:old": { eventId: "old", wordId: "word-1", correct: false, at: 100, date: "2026-11-22", direction: null }
  },
  lastSessionSummary: null, completedStageIds: []
});
const event = (eventId, correct, at, direction = null) => ({
  eventId, wordId: "word-1", kind: "answer",
  rating: correct ? "good" : "again",
  correct, selectedWordId: null, source: "التدريب التكيفي",
  at, date: "2026-11-23", direction,
  section: "adaptive", mode: "adaptive-" + direction, scope: "adaptive"
});
const applyOne = (previous, correct, at, direction = "he-ar") => {
  const rating = correct ? "good" : "again";
  const next = {
    ...previous,
    attempts: previous.attempts + 1,
    correct: previous.correct + (correct ? 1 : 0),
    incorrect: previous.incorrect + (correct ? 0 : 1),
    mistakes: previous.mistakes + (correct ? 0 : 1),
    consecutiveCorrect: correct ? previous.consecutiveCorrect + 1 : 0,
    lastAnswerAt: at,
    fsrs: {
      ...(previous.fsrs || {}),
      [direction]: reviewFSRS(previous.fsrs?.[direction], "word-1", direction, rating, at)
    }
  };
  return next;
};

test("three-way merge replays independent answer events instead of maxing counters", () => {
  const base = baseMain();
  const one = event("event-1", true, 200, "he-ar");
  const two = event("event-2", false, 300, "ar-he");
  const local = structuredClone(base);
  const remote = structuredClone(base);
  local.learningEvents["answer:event-1"] = one;
  local.adaptiveEventIds["answer:event-1"] = 200;
  local.progress["word-1"] = { ...applyOne(baseProgress, true, 200, "he-ar"), favorite: true };
  local.daily = { lastDate: "2026-11-23", streak: 4, completed: 1 };
  local.sessions = [{ id: "session-local", finishedAt: 220, total: 1 }];
  remote.learningEvents["answer:event-2"] = two;
  remote.adaptiveEventIds["answer:event-2"] = 300;
  remote.progress["word-1"] = applyOne(baseProgress, false, 300, "ar-he");
  remote.daily = { lastDate: "2026-11-23", streak: 4, completed: 1 };
  remote.mistakes = [{ id: "mistake-remote", wordId: "word-1", createdAt: 300 }];
  remote.sessions = [{ id: "session-remote", finishedAt: 310, total: 1 }];

  const baseAdaptive = {
    version: 1,
    progress: { "word-1": {
      heToAr: { attempts: 1, correct: 1, incorrect: 0, consecutiveCorrect: 1, failures: 0, priority: 2, cooldownCycles: 0, lastSeenAt: 100, lastResult: "correct" },
      arToHe: { attempts: 1, correct: 0, incorrect: 1, consecutiveCorrect: 0, failures: 1, priority: 3, cooldownCycles: 0, lastSeenAt: 100, lastResult: "incorrect" }
    } },
    session: null, policy: { minDelay: 2, maxDelay: 6, maxRetries: 3 }, migrations: {}
  };
  const localAdaptive = structuredClone(baseAdaptive);
  localAdaptive.progress["word-1"].heToAr = {
    attempts: 2, correct: 2, incorrect: 0, consecutiveCorrect: 2, failures: 0, priority: 1, cooldownCycles: 0, lastSeenAt: 200, lastResult: "correct"
  };
  const remoteAdaptive = structuredClone(baseAdaptive);
  remoteAdaptive.progress["word-1"].arToHe = {
    attempts: 2, correct: 0, incorrect: 2, consecutiveCorrect: 0, failures: 2, priority: 7, cooldownCycles: 0, lastSeenAt: 300, lastResult: "incorrect"
  };

  const result = mergeSnapshots(
    snapshot(base, baseAdaptive),
    snapshot(local, localAdaptive),
    snapshot(remote, remoteAdaptive),
    { reviewFSRS }
  );
  assert.equal(result.ok, true, result.conflicts?.join(", "));
  const mergedEntries = Object.fromEntries(result.snapshot.entries);
  const mergedMain = JSON.parse(mergedEntries[MAIN]);
  const mergedAdaptive = JSON.parse(mergedEntries[ADAPTIVE]);
  assert.equal(mergedMain.progress["word-1"].attempts, 4);
  assert.equal(mergedMain.progress["word-1"].correct, 2);
  assert.equal(mergedMain.progress["word-1"].incorrect, 2);
  assert.equal(mergedMain.progress["word-1"].fsrs["he-ar"].card.reps, 1);
  assert.equal(mergedMain.progress["word-1"].fsrs["ar-he"].card.reps, 1);
  assert.equal(mergedMain.progress["word-1"].dueAt, undefined);
  assert.equal(mergedMain.progress["word-1"].favorite, true);
  assert.deepEqual(mergedMain.daily, { lastDate: "2026-11-23", streak: 4, completed: 2 });
  assert.deepEqual(mergedMain.sessions.map(item => item.id).sort(), ["session-local", "session-remote"]);
  assert.equal(mergedMain.mistakes.length, 1);
  assert.equal(mergedAdaptive.progress["word-1"].heToAr.attempts, 2);
  assert.equal(mergedAdaptive.progress["word-1"].arToHe.attempts, 2);
});

test("same answer event arriving on both devices is replayed only once", () => {
  const base = baseMain();
  const shared = event("same-event", true, 200);
  const local = structuredClone(base);
  const remote = structuredClone(base);
  for (const state of [local, remote]) {
    state.learningEvents["answer:same-event"] = shared;
    state.adaptiveEventIds["answer:same-event"] = 200;
    state.progress["word-1"] = applyOne(baseProgress, true, 200, "he-ar");
  }
  const result = mergeSnapshots(snapshot(base), snapshot(local), snapshot(remote), { reviewFSRS });
  assert.equal(result.ok, true, result.conflicts?.join(", "));
  const merged = JSON.parse(Object.fromEntries(result.snapshot.entries)[MAIN]);
  assert.equal(merged.progress["word-1"].attempts, 3);
  assert.equal(Object.keys(merged.learningEvents).filter(id => id === "answer:same-event").length, 1);
});

test("concurrent legacy progress changes without event payloads remain a conflict", () => {
  const base = baseMain();
  const local = structuredClone(base);
  const remote = structuredClone(base);
  local.progress["word-1"] = { ...baseProgress, attempts: 3, correct: 2 };
  remote.progress["word-1"] = { ...baseProgress, attempts: 3, incorrect: 2 };
  const result = mergeSnapshots(snapshot(base), snapshot(local), snapshot(remote), { reviewFSRS });
  assert.equal(result.ok, false);
  assert.ok(result.conflicts.some(path => path.includes("progress.word-1")));
});

test("independent settings and append-only arrays merge without conflict", () => {
  const base = baseMain();
  const local = structuredClone(base);
  const remote = structuredClone(base);
  local.settings.theme = "dark";
  local.sessions.push({ id: "local", finishedAt: 100 });
  remote.settings.dailyGoal = 20;
  remote.sessions.push({ id: "remote", finishedAt: 200 });
  const result = mergeSnapshots(snapshot(base), snapshot(local), snapshot(remote), { reviewFSRS });
  assert.equal(result.ok, true, result.conflicts?.join(", "));
  const merged = JSON.parse(Object.fromEntries(result.snapshot.entries)[MAIN]);
  assert.equal(merged.settings.theme, "dark");
  assert.equal(merged.settings.dailyGoal, 20);
  assert.deepEqual(merged.sessions.map(item => item.id).sort(), ["local", "remote"]);
});

test("same-field concurrent settings edits are not silently overwritten", () => {
  const base = baseMain();
  const local = structuredClone(base);
  const remote = structuredClone(base);
  local.settings.theme = "dark";
  remote.settings.theme = "contrast";
  const result = mergeSnapshots(snapshot(base), snapshot(local), snapshot(remote), { reviewFSRS });
  assert.equal(result.ok, false);
  assert.ok(result.conflicts.some(path => path.includes("settings.theme")));
});
test("manual review ratings replay FSRS without inflating answer or daily totals", () => {
  const base = baseMain();
  const local = structuredClone(base);
  const review = {
    ...event("manual-review-1", true, 500, "ar-he"),
    kind: "review-rating",
    rating: "easy"
  };
  local.learningEvents["answer:manual-review-1"] = review;
  local.adaptiveEventIds["answer:manual-review-1"] = 500;
  local.progress["word-1"] = {
    ...baseProgress,
    fsrs: { "ar-he": reviewFSRS(null, "word-1", "ar-he", "easy", 500) }
  };
  const result = mergeSnapshots(snapshot(base), snapshot(local), snapshot(base), { reviewFSRS });
  assert.equal(result.ok, true, result.conflicts?.join(", "));
  const merged = JSON.parse(Object.fromEntries(result.snapshot.entries)[MAIN]);
  assert.equal(merged.progress["word-1"].attempts, 2);
  assert.equal(merged.progress["word-1"].correct, 1);
  assert.equal(merged.progress["word-1"].fsrs["ar-he"].card.reps, 1);
  assert.deepEqual(merged.daily, base.daily);
});


test("a deferred answer plus its self-rating replays exactly one FSRS review across devices", () => {
  const base = baseMain();
  const local = structuredClone(base);
  const answer = {
    ...event("quiz-answer-pending", true, 200, "he-ar"),
    schedulePending: true
  };
  const rating = {
    ...event("quiz-self-rating", true, 300, "he-ar"),
    kind: "review-rating",
    rating: "hard"
  };
  local.learningEvents["answer:quiz-answer-pending"] = answer;
  local.learningEvents["answer:quiz-self-rating"] = rating;
  local.adaptiveEventIds["answer:quiz-answer-pending"] = 200;
  local.adaptiveEventIds["answer:quiz-self-rating"] = 300;
  local.progress["word-1"] = {
    ...baseProgress,
    attempts: 3,
    correct: 2,
    consecutiveCorrect: 1,
    lastAnswerAt: 200,
    fsrs: { "he-ar": reviewFSRS(null, "word-1", "he-ar", "hard", 300) }
  };

  const result = mergeSnapshots(snapshot(base), snapshot(local), snapshot(base), { reviewFSRS });
  assert.equal(result.ok, true, result.conflicts?.join(", "));
  const merged = JSON.parse(Object.fromEntries(result.snapshot.entries)[MAIN]);
  assert.equal(merged.progress["word-1"].attempts, 3);
  assert.equal(merged.progress["word-1"].correct, 2);
  assert.equal(merged.progress["word-1"].fsrs["he-ar"].card.reps, 1);
  assert.equal(merged.progress["word-1"].fsrs["he-ar"].card.difficulty, 5);
});

test("studio quiz events never mutate the separate adaptive retry progress", () => {
  const base = baseMain();
  const baseAdaptive = {
    version: 1,
    progress: { "word-1": {
      heToAr: { attempts: 3, correct: 2, incorrect: 1, consecutiveCorrect: 0, failures: 1, priority: 4, cooldownCycles: 0, lastSeenAt: 100, lastResult: "incorrect" },
      arToHe: { attempts: 1, correct: 1, incorrect: 0, consecutiveCorrect: 1, failures: 0, priority: 1, cooldownCycles: 0, lastSeenAt: 90, lastResult: "correct" }
    } },
    session: null, policy: { minDelay: 2, maxDelay: 6, maxRetries: 3 }, migrations: {}
  };
  const local = structuredClone(base);
  const remote = structuredClone(base);
  const studioEvent = { ...event("studio-only", true, 200, "he-ar"), section: "studio", mode: "he-ar", scope: "all", source: "مختبر التدريب" };
  local.learningEvents["answer:studio-only"] = studioEvent;
  local.adaptiveEventIds["answer:studio-only"] = 200;
  local.progress["word-1"] = applyOne(base.progress["word-1"], true, 200, "he-ar");

  const result = mergeSnapshots(
    snapshot(base, baseAdaptive),
    snapshot(local, baseAdaptive),
    snapshot(remote, baseAdaptive),
    { reviewFSRS }
  );
  assert.equal(result.ok, true, result.conflicts?.join(", "));
  const entries = Object.fromEntries(result.snapshot.entries);
  const mergedAdaptive = JSON.parse(entries[ADAPTIVE]);
  assert.deepEqual(mergedAdaptive.progress["word-1"], baseAdaptive.progress["word-1"]);
  const mergedMain = JSON.parse(entries[MAIN]);
  assert.equal(mergedMain.progress["word-1"].attempts, 3);
  assert.equal(mergedMain.progress["word-1"].fsrs["he-ar"].card.reps, 1);
});

test("adaptive correct-but-guessed answer replays as an FSRS lapse without corrupting accuracy or retention telemetry", () => {
  const base = baseMain();
  const baseAdaptive = {
    version: 1,
    progress: { "word-1": {
      heToAr: { attempts: 0, correct: 0, incorrect: 0, consecutiveCorrect: 0, failures: 0, priority: 0, cooldownCycles: 0, lastSeenAt: 0, lastResult: null },
      arToHe: { attempts: 0, correct: 0, incorrect: 0, consecutiveCorrect: 0, failures: 0, priority: 0, cooldownCycles: 0, lastSeenAt: 0, lastResult: null }
    } },
    session: null, policy: { minDelay: 2, maxDelay: 6, maxRetries: 3 }, migrations: {}
  };
  const local = structuredClone(base);
  const remote = structuredClone(base);
  const localAdaptive = structuredClone(baseAdaptive);
  const guessed = {
    ...event("adaptive-guessed", true, 600, "he-ar"),
    rating: "again",
    section: "adaptive",
    mode: "adaptive-mcq-he-ar",
    retentionBand: "4-7-days",
    fsrsDueAt: new Date(600 + 60000).toISOString(),
    fsrsRevlog: {
      cardId: "word-1::he-ar", dueAt: new Date(600).toISOString(),
      lastReviewAt: null, reviewTime: new Date(600).toISOString(),
      stabilityFast: 0, stability: 0, difficulty: 0, scheduledDays: 0,
      state: 0, scheduleStatus: "new", rating: 1
    }
  };
  local.learningEvents["answer:adaptive-guessed"] = guessed;
  local.adaptiveEventIds["answer:adaptive-guessed"] = 600;
  local.progress["word-1"] = {
    ...baseProgress,
    attempts: baseProgress.attempts + 1,
    correct: baseProgress.correct + 1,
    consecutiveCorrect: 0,
    lastAnswerAt: 600,
    mastered: false,
    fsrs: { "he-ar": reviewFSRS(baseProgress.fsrs["he-ar"], "word-1", "he-ar", "again", 600) }
  };
  localAdaptive.progress["word-1"].heToAr = {
    ...baseAdaptive.progress["word-1"].heToAr,
    attempts: 1, correct: 1, incorrect: 0, consecutiveCorrect: 0,
    failures: 1, priority: 3, cooldownCycles: 0, lastSeenAt: 600, lastResult: "correct"
  };

  const result = mergeSnapshots(
    snapshot(base, baseAdaptive),
    snapshot(local, localAdaptive),
    snapshot(remote, baseAdaptive),
    { reviewFSRS }
  );
  assert.equal(result.ok, true, result.conflicts?.join(", "));
  const entries = Object.fromEntries(result.snapshot.entries);
  const mergedMain = JSON.parse(entries[MAIN]);
  const mergedAdaptive = JSON.parse(entries[ADAPTIVE]);
  const card = mergedAdaptive.progress["word-1"].heToAr;

  assert.equal(mergedMain.progress["word-1"].fsrs["he-ar"].card.lapses, 1);
  assert.equal(mergedMain.progress["word-1"].consecutiveCorrect, 0);
  assert.equal(mergedMain.progress["word-1"].mastered, false);
  assert.equal(card.correct, 1);
  assert.equal(card.incorrect, 0);
  assert.equal(card.failures, 1);
  assert.equal(card.consecutiveCorrect, 0);
  assert.equal(card.priority, 3);
  assert.equal(mergedMain.learningEvents["answer:adaptive-guessed"].retentionBand, "4-7-days");
  assert.equal(mergedMain.learningEvents["answer:adaptive-guessed"].fsrsDueAt, new Date(600 + 60000).toISOString());
  assert.equal(mergedMain.learningEvents["answer:adaptive-guessed"].fsrsRevlog.rating, 1);
});
