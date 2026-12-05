"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

let createSnapshot;
let mergeSnapshots;
let fsrs;

test.before(async () => {
  ({ createSnapshot } = await import("../sync-core.mjs"));
  ({ mergeSnapshots } = await import("../sync-merge-core.mjs"));
  const [{ DefaultScheduler, Rating }, { createFSRSEngine }] = await Promise.all([
    import("ts-fsrs"),
    import("../static/fsrs-engine.mjs")
  ]);
  fsrs = await createFSRSEngine({ DefaultScheduler, Rating });
});

const MAIN = "mila-yaelnet-studio-v3";
const BASE_TIME = Date.parse("2026-12-05T08:00:00.000Z");
const reviewFSRS = (previous, wordId, direction, rating, at) =>
  fsrs.reviewCardState(previous, wordId, direction, rating, at);

function random(seed) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function baseState() {
  return {
    version: 3, migrations: {}, extras: [],
    progress: {
      "word-1": {
        attempts: 0, correct: 0, incorrect: 0, mistakes: 0,
        consecutiveCorrect: 0, lastAnswerAt: 0,
        favorite: false, mastered: false, fsrs: {}
      }
    },
    mistakes: [], sessions: [],
    settings: { theme: "light", dailyGoal: 10, defaultMode: "he-ar" },
    daily: { lastDate: "", streak: 0, completed: 0 },
    legacyTotals: null, adaptiveEventIds: {}, learningEvents: {},
    lastSessionSummary: null, completedStageIds: []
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
    const updatedCard = reviewFSRS(
      progress.fsrs[direction] || null,
      event.wordId,
      direction,
      event.rating,
      event.at
    );
    if (event.kind !== "review-rating") {
      progress = {
        ...progress,
        attempts: progress.attempts + 1,
        correct: progress.correct + (event.correct ? 1 : 0),
        incorrect: progress.incorrect + (event.correct ? 0 : 1),
        mistakes: progress.mistakes + (event.correct ? 0 : 1),
        consecutiveCorrect: event.correct ? progress.consecutiveCorrect + 1 : 0,
        lastAnswerAt: event.at
      };
    }
    progress = { ...progress, fsrs: { ...progress.fsrs, [direction]: updatedCard } };
    next.learningEvents["answer:" + event.eventId] = event;
    next.adaptiveEventIds["answer:" + event.eventId] = event.at;
  }
  next.progress["word-1"] = progress;
  const answerEvents = events.filter(event => event.kind !== "review-rating");
  const dates = answerEvents.map(event => event.date).sort();
  if (dates.length) {
    next.daily = { lastDate: dates[dates.length - 1], streak: 1, completed: answerEvents.length };
  }
  return next;
}

function makeEvent(id, at, direction, correct, date = "2026-12-05") {
  return {
    eventId: id, wordId: "word-1", kind: "answer",
    rating: correct ? "good" : "again", correct,
    selectedWordId: null, source: "property-test", at, date,
    direction, section: "studio", mode: direction, scope: "all"
  };
}

function mainStateFrom(snapshotValue) {
  const entry = snapshotValue.entries.find(([key]) => key === MAIN);
  assert.ok(entry, "merged snapshot must contain the main learning state");
  return JSON.parse(entry[1]);
}

test("randomized two-device merges replay the real pinned FSRS scheduler losslessly", () => {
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
        BASE_TIME + index * 1000,
        direction,
        correct
      );
      (rng() < 0.5 ? localEvents : remoteEvents).push(event);
    }

    const local = applyEvents(base, localEvents);
    const remote = applyEvents(base, remoteEvents);
    const merged = mergeSnapshots(snapshot(base), snapshot(local), snapshot(remote), { reviewFSRS });
    assert.equal(merged.ok, true, "seed " + seed + " should merge: " + merged.conflicts.join(", "));

    const allEvents = [...localEvents, ...remoteEvents];
    const reference = applyEvents(base, allEvents);
    const actual = mainStateFrom(merged.snapshot);
    const expected = reference.progress["word-1"];

    assert.equal(actual.progress["word-1"].attempts, total, "no answer may be lost or double-counted");
    assert.equal(actual.progress["word-1"].correct, allEvents.filter(event => event.correct).length);
    assert.equal(actual.progress["word-1"].incorrect, allEvents.filter(event => !event.correct).length);
    assert.deepEqual(actual.progress["word-1"].fsrs, expected.fsrs,
      "merged directional FSRS cards must equal real chronological replay");
    assert.equal(Object.keys(actual.learningEvents).length, total);
    assert.equal(new Set(Object.keys(actual.learningEvents)).size, total);

    const reversed = mergeSnapshots(snapshot(base), snapshot(remote), snapshot(local), { reviewFSRS });
    assert.equal(reversed.ok, true);
    assert.deepEqual(reversed.snapshot, merged.snapshot,
      "swapping device order must not change the merged snapshot");
  }
});


test("large two-device history replays 1,000 real FSRS reviews without truncation", () => {
  const base = baseState();
  const events = Array.from({ length: 1000 }, (_, index) => makeEvent(
    "bulk-" + index,
    BASE_TIME + index * 60_000,
    index % 3 === 0 ? "ar-he" : "he-ar",
    index % 5 !== 0
  ));
  const local = applyEvents(base, events.filter((_, index) => index % 2 === 0));
  const remote = applyEvents(base, events.filter((_, index) => index % 2 === 1));
  const merged = mergeSnapshots(snapshot(base), snapshot(local), snapshot(remote), { reviewFSRS });

  assert.equal(merged.ok, true, merged.conflicts.join(", "));
  const actual = mainStateFrom(merged.snapshot);
  const expected = applyEvents(base, events);
  assert.equal(Object.keys(actual.learningEvents).length, 1000);
  assert.equal(actual.progress["word-1"].attempts, 1000);
  assert.deepEqual(actual.progress["word-1"].fsrs, expected.progress["word-1"].fsrs);
});

test("same event observed on both devices is replayed exactly once by real FSRS", () => {
  const base = baseState();
  const sharedEvent = makeEvent("shared", BASE_TIME, "he-ar", true);
  const local = applyEvents(base, [sharedEvent]);
  const remote = applyEvents(base, [sharedEvent]);
  const result = mergeSnapshots(snapshot(base), snapshot(local), snapshot(remote), { reviewFSRS });

  assert.equal(result.ok, true);
  const merged = mainStateFrom(result.snapshot);
  assert.equal(merged.progress["word-1"].attempts, 1);
  assert.deepEqual(merged.progress["word-1"].fsrs["he-ar"],
    reviewFSRS(null, "word-1", "he-ar", "good", BASE_TIME));
  assert.deepEqual(Object.keys(merged.learningEvents), ["answer:shared"]);
});

test("manual ratings update FSRS but do not inflate answer or daily totals", () => {
  const base = baseState();
  const event = {
    ...makeEvent("manual-rating", BASE_TIME, "ar-he", false),
    kind: "review-rating",
    rating: "easy"
  };
  const local = applyEvents(base, [event]);
  const result = mergeSnapshots(snapshot(base), snapshot(local), snapshot(base), { reviewFSRS });

  assert.equal(result.ok, true, result.conflicts.join(", "));
  const merged = mainStateFrom(result.snapshot);
  assert.equal(merged.progress["word-1"].attempts, 0);
  assert.equal(merged.progress["word-1"].correct, 0);
  assert.deepEqual(merged.daily, base.daily);
  assert.deepEqual(merged.progress["word-1"].fsrs["ar-he"],
    reviewFSRS(null, "word-1", "ar-he", "easy", BASE_TIME));
});

test("reusing an event ID with a different payload is a hard merge conflict", () => {
  const base = baseState();
  const local = applyEvents(base, [makeEvent("reused", BASE_TIME, "he-ar", true)]);
  const remote = applyEvents(base, [makeEvent("reused", BASE_TIME, "he-ar", false)]);
  const result = mergeSnapshots(snapshot(base), snapshot(local), snapshot(remote), { reviewFSRS });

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

  const result = mergeSnapshots(snapshot(base), snapshot(local), snapshot(remote), { reviewFSRS });
  assert.equal(result.ok, false);
  assert.ok(result.conflicts.some(path => path.includes("progress.word-1")));
});

test("malformed snapshot envelopes and invalid inner state JSON fail closed", () => {
  const base = baseState();
  const valid = snapshot(base);
  const invalidEnvelope = { format: "unexpected", version: 1, entries: [] };
  assert.equal(mergeSnapshots(valid, invalidEnvelope, valid, { reviewFSRS }).ok, false);

  const corrupted = createSnapshot([[MAIN, "{not-json"]]);
  const result = mergeSnapshots(valid, corrupted, valid, { reviewFSRS });
  assert.equal(result.ok, false);
  assert.ok(result.conflicts.some(path => path.includes("invalid-json")));
});
