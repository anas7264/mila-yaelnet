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

function random(seed) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function fakeReview(previous, wordId, direction, rating, at) {
  const prior = previous?.card || {};
  return {
    version: 1,
    wordId,
    direction,
    card: {
      cardId: wordId + "::" + direction,
      dueAt: new Date(at + (rating === "again" ? 60_000 : 86_400_000)).toISOString(),
      lastReviewAt: new Date(at).toISOString(),
      stabilityFast: Number(prior.stabilityFast || 0) + 1,
      stability: Number(prior.stability || 0) + 1,
      difficulty: 5,
      reps: Number(prior.reps || 0) + 1,
      lapses: Number(prior.lapses || 0) + (rating === "again" ? 1 : 0),
      scheduledDays: rating === "again" ? 0 : 1,
      state: rating === "again" ? (prior.state === 2 ? 3 : 1) : 2,
      scheduleStatus: rating === "again" ? "learning" : "review"
    }
  };
}

function baseState() {
  return {
    version: 3,
    migrations: {},
    extras: [],
    progress: {
      "word-1": {
        attempts: 0, correct: 0, incorrect: 0, mistakes: 0,
        consecutiveCorrect: 0, lastAnswerAt: 0,
        favorite: false, mastered: false, fsrs: {}
      }
    },
    mistakes: [],
    sessions: [],
    settings: { theme: "light", dailyGoal: 10, defaultMode: "he-ar" },
    daily: { lastDate: "", streak: 0, completed: 0 },
    legacyTotals: null,
    adaptiveEventIds: {},
    learningEvents: {},
    lastSessionSummary: null,
    completedStageIds: []
  };
}

function snapshot(state) {
  return createSnapshot([[MAIN, JSON.stringify(state)]]);
}

function applyEvents(base, events) {
  const next = structuredClone(base);
  let progress = next.progress["word-1"];
  for (const event of [...events].sort((a, b) => a.at - b.at || a.eventId.localeCompare(b.eventId))) {
    const direction = event.direction;
    progress = {
      ...progress,
      attempts: progress.attempts + 1,
      correct: progress.correct + (event.correct ? 1 : 0),
      incorrect: progress.incorrect + (event.correct ? 0 : 1),
      mistakes: progress.mistakes + (event.correct ? 0 : 1),
      consecutiveCorrect: event.correct ? progress.consecutiveCorrect + 1 : 0,
      lastAnswerAt: event.at,
      fsrs: {
        ...progress.fsrs,
        [direction]: fakeReview(progress.fsrs[direction] || null, "word-1", direction, event.rating, event.at)
      }
    };
    next.learningEvents["answer:" + event.eventId] = event;
    next.adaptiveEventIds["answer:" + event.eventId] = event.at;
  }
  next.progress["word-1"] = progress;
  const dates = events.map(event => event.date).sort();
  if (dates.length) {
    next.daily = { lastDate: dates[dates.length - 1], streak: 1, completed: events.length };
  }
  return next;
}

function makeEvent(id, at, direction, correct, date = "2026-12-05") {
  return {
    eventId: id,
    wordId: "word-1",
    kind: "answer",
    rating: correct ? "good" : "again",
    correct,
    selectedWordId: null,
    source: "property-test",
    at,
    date,
    direction,
    section: "studio",
    mode: direction,
    scope: "all"
  };
}

test("randomized two-device event merges are lossless, deterministic, and directionally isolated", () => {
  for (let seed = 1; seed <= 60; seed += 1) {
    const rng = random(seed);
    const base = baseState();
    const localEvents = [];
    const remoteEvents = [];
    const total = 4 + Math.floor(rng() * 20);

    for (let index = 0; index < total; index += 1) {
      const direction = rng() < 0.5 ? "he-ar" : "ar-he";
      const correct = rng() < 0.65;
      const event = makeEvent(
        "s" + seed + "-e" + index,
        Date.parse("2026-12-05T08:00:00.000Z") + index * 1000,
        direction,
        correct
      );
      (rng() < 0.5 ? localEvents : remoteEvents).push(event);
    }

    const local = applyEvents(base, localEvents);
    const remote = applyEvents(base, remoteEvents);
    const merged = mergeSnapshots(snapshot(base), snapshot(local), snapshot(remote), { reviewFSRS: fakeReview });
    assert.equal(merged.ok, true, "seed " + seed + " should merge without conflict: " + merged.conflicts.join(", "));

    const mergedMain = JSON.parse(merged.snapshot.entries.find(([key]) => key === MAIN)[1]);
    const progress = mergedMain.progress["word-1"];
    const expectedCorrect = [...localEvents, ...remoteEvents].filter(event => event.correct).length;
    const expectedIncorrect = total - expectedCorrect;
    const expectedHeAr = [...localEvents, ...remoteEvents].filter(event => event.direction === "he-ar").length;
    const expectedArHe = total - expectedHeAr;

    assert.equal(progress.attempts, total, "no answer may be lost or double-counted");
    assert.equal(progress.correct, expectedCorrect);
    assert.equal(progress.incorrect, expectedIncorrect);
    assert.equal(progress.fsrs["he-ar"].card.reps, expectedHeAr);
    assert.equal(progress.fsrs["ar-he"].card.reps, expectedArHe);
    assert.equal(Object.keys(mergedMain.learningEvents).length, total);
    assert.equal(new Set(Object.keys(mergedMain.learningEvents)).size, total);

    const reversed = mergeSnapshots(snapshot(base), snapshot(remote), snapshot(local), { reviewFSRS: fakeReview });
    assert.equal(reversed.ok, true);
    assert.deepEqual(reversed.snapshot, merged.snapshot, "swapping device order must not change the merged snapshot");
  }
});

test("same event observed on both devices is replayed exactly once", () => {
  const base = baseState();
  const sharedEvent = makeEvent("shared", 1000, "he-ar", true);
  const local = applyEvents(base, [sharedEvent]);
  const remote = applyEvents(base, [sharedEvent]);
  const result = mergeSnapshots(snapshot(base), snapshot(local), snapshot(remote), { reviewFSRS: fakeReview });

  assert.equal(result.ok, true);
  const merged = JSON.parse(result.snapshot.entries.find(([key]) => key === MAIN)[1]);
  assert.equal(merged.progress["word-1"].attempts, 1);
  assert.equal(merged.progress["word-1"].fsrs["he-ar"].card.reps, 1);
  assert.deepEqual(Object.keys(merged.learningEvents), ["answer:shared"]);
});

test("reusing an event ID with a different payload is a hard merge conflict", () => {
  const base = baseState();
  const localEvent = makeEvent("reused", 1000, "he-ar", true);
  const remoteEvent = makeEvent("reused", 1000, "he-ar", false);
  const local = applyEvents(base, [localEvent]);
  const remote = applyEvents(base, [remoteEvent]);
  const result = mergeSnapshots(snapshot(base), snapshot(local), snapshot(remote), { reviewFSRS: fakeReview });

  assert.equal(result.ok, false);
  assert.ok(result.conflicts.some(path => path.includes("learningEvents")));
  assert.equal(result.snapshot, null);
});

test("derived counters changed without their corresponding event history cannot be silently auto-merged", () => {
  const base = baseState();
  const local = structuredClone(base);
  const remote = structuredClone(base);
  local.progress["word-1"].attempts = 1;
  local.progress["word-1"].correct = 1;
  remote.progress["word-1"].favorite = true;

  const result = mergeSnapshots(snapshot(base), snapshot(local), snapshot(remote), { reviewFSRS: fakeReview });
  assert.equal(result.ok, false);
  assert.ok(result.conflicts.some(path => path.includes("progress.word-1")));
});

test("malformed snapshot envelopes and invalid inner state JSON fail closed", () => {
  const base = baseState();
  const valid = snapshot(base);
  const invalidEnvelope = { format: "unexpected", version: 1, entries: [] };
  assert.equal(mergeSnapshots(valid, invalidEnvelope, valid, { reviewFSRS: fakeReview }).ok, false);

  const corrupted = createSnapshot([[MAIN, "{not-json"]]);
  const result = mergeSnapshots(valid, corrupted, valid, { reviewFSRS: fakeReview });
  assert.equal(result.ok, false);
  assert.ok(result.conflicts.some(path => path.includes("invalid-json")));
});
