"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const STORE = require("../static/storage.js");

const MAIN = STORE.STATE_KEY;
const ADAPTIVE = "mila-yaelnet-adaptive-v1";

function memoryStorage(seed = {}) {
  const values = new Map(Object.entries(seed));
  let failKey = null;
  let failCount = 0;
  return {
    getItem(key) { return values.has(key) ? values.get(key) : null; },
    setItem(key, value) {
      if (key === failKey && failCount > 0) {
        failCount -= 1;
        throw new Error("simulated quota/security failure");
      }
      values.set(key, String(value));
    },
    removeItem(key) { values.delete(key); },
    dump(key) { return key === undefined ? Object.fromEntries(values) : (values.get(key) ?? null); },
    failWrites(key, count = 1) { failKey = key; failCount = count; }
  };
}

const validAdaptive = {
  version: 1,
  progress: {},
  policy: { minDelay: 2, maxDelay: 6, maxRetries: 3 },
  migrations: {},
  session: null
};

test("invalid backup input is rejected before either learning store is written", () => {
  const storage = memoryStorage({
    [MAIN]: JSON.stringify(STORE.createDefaultState()),
    [ADAPTIVE]: JSON.stringify(validAdaptive)
  });
  const before = storage.dump();

  for (const input of [
    "{not-json",
    JSON.stringify({ version: 2 }),
    JSON.stringify({ version: 3, progress: {}, adaptive: { version: 2 } }),
    JSON.stringify({ version: 3, progress: {}, adaptive: [] }),
    " ".repeat(4_000_001)
  ]) {
    const result = STORE.importBackup(input, storage);
    assert.equal(result.ok, false);
    assert.deepEqual(storage.dump(), before);
  }
});

test("prototype-pollution keys are dropped while valid state remains recoverable", () => {
  const raw = JSON.parse('{"version":3,"progress":{"__proto__":{"polluted":true},"constructor":{"polluted":true},"prototype":{"polluted":true},"safe":{"attempts":4,"correct":3,"incorrect":1}}}');
  const clean = STORE.sanitizeState(raw);

  assert.equal(Object.prototype.polluted, undefined);
  assert.deepEqual(Object.keys(clean.progress), ["safe"]);
  assert.equal(clean.progress.safe.attempts, 4);
  assert.equal(Object.getPrototypeOf(clean.progress), null);
});

test("state sanitizer clamps hostile counters and settings to documented bounds", () => {
  const raw = STORE.createDefaultState();
  raw.progress.safe = {
    attempts: 1e30, correct: -4, incorrect: "NaN", mistakes: 1e30,
    consecutiveCorrect: -1, favorite: "false", mastered: 0
  };
  raw.settings.dailyGoal = 100000;
  raw.settings.defaultCount = -20;
  raw.daily = { lastDate: "not-a-date", streak: 1e30, completed: -1 };

  const clean = STORE.sanitizeState(raw);
  assert.equal(clean.progress.safe.attempts, 1_000_000);
  assert.equal(clean.progress.safe.correct, 0);
  assert.equal(clean.progress.safe.incorrect, 0);
  assert.equal(clean.progress.safe.mistakes, 1_000_000);
  assert.equal(clean.progress.safe.consecutiveCorrect, 0);
  assert.equal(clean.settings.dailyGoal, 100);
  assert.equal(clean.settings.defaultCount, 1);
  assert.equal(clean.daily.lastDate, "");
  assert.equal(clean.daily.streak, 10_000);
  assert.equal(clean.daily.completed, 0);
});

test("malformed directional FSRS cards are discarded without discarding ordinary progress", () => {
  const raw = STORE.createDefaultState();
  raw.progress.word = {
    attempts: 5,
    correct: 3,
    incorrect: 2,
    fsrs: {
      "he-ar": {
        version: 1, wordId: "word", direction: "he-ar",
        card: {
          cardId: "attacker-controlled-id",
          dueAt: "2026-12-01T00:00:00.000Z",
          lastReviewAt: null,
          stabilityFast: 1, stability: 1, difficulty: 5,
          reps: 1, lapses: 0, scheduledDays: 1,
          state: 2, scheduleStatus: "review"
        }
      }
    }
  };

  const clean = STORE.sanitizeState(raw);
  assert.equal(clean.progress.word.attempts, 5);
  assert.deepEqual(clean.progress.word.fsrs, {});
});

test("failed main-store write leaves the existing adaptive store untouched", () => {
  const storage = memoryStorage({
    [MAIN]: JSON.stringify(STORE.createDefaultState()),
    [ADAPTIVE]: JSON.stringify(validAdaptive)
  });
  const before = storage.dump();
  storage.failWrites(MAIN);

  const next = STORE.createDefaultState();
  next.settings.theme = "dark";
  const result = STORE.importBackup(STORE.exportBackup(next, validAdaptive), storage);

  assert.equal(result.ok, false);
  assert.deepEqual(storage.dump(), before);
});

test("oversized normalized state is refused without replacing the previous state", () => {
  const storage = memoryStorage({ [MAIN]: JSON.stringify(STORE.createDefaultState()) });
  const before = storage.dump(MAIN);
  const huge = STORE.createDefaultState();
  huge.extras = Array.from({ length: 5000 }, (_, index) => ({
    id: "extra-" + index,
    he: "מילה-" + index,
    ar: "معنى-" + index,
    notes: "x".repeat(500)
  }));

  assert.equal(STORE.saveState(huge, storage), false);
  assert.equal(storage.dump(MAIN), before);
});

test("backup round trip is stable for both FSRS directions and event history", () => {
  const state = STORE.createDefaultState();
  const card = (wordId, direction, dueAt) => ({
    version: 1, wordId, direction,
    card: {
      cardId: wordId + "::" + direction,
      dueAt,
      lastReviewAt: "2026-12-01T10:00:00.000Z",
      stabilityFast: 1.2, stability: 2.3, difficulty: 5,
      reps: 3, lapses: 1, scheduledDays: 1,
      state: 3, scheduleStatus: "learning", learningStep: 0
    }
  });
  state.progress.word = {
    attempts: 4, correct: 3, incorrect: 1, mistakes: 1,
    favorite: true, mastered: false,
    fsrs: {
      "he-ar": card("word", "he-ar", "2026-12-06T10:00:00.000Z"),
      "ar-he": card("word", "ar-he", "2026-12-07T10:00:00.000Z")
    }
  };
  state.learningEvents["answer:event-1"] = {
    eventId: "event-1", wordId: "word", kind: "review-rating",
    rating: "again", correct: false, at: Date.parse("2026-12-01T10:00:00.000Z"),
    date: "2026-12-01", direction: "he-ar", section: "review"
  };

  const backup = STORE.exportBackup(state, validAdaptive);
  const validated = STORE.validateBackup(backup);
  assert.equal(validated.ok, true);
  assert.equal(validated.state.progress.word.fsrs["he-ar"].card.state, 3);
  assert.equal(validated.state.progress.word.fsrs["ar-he"].card.cardId, "word::ar-he");
  assert.equal(validated.state.learningEvents["answer:event-1"].rating, "again");
  assert.deepEqual(validated.adaptiveState, validAdaptive);
});

test("legacy backups without adaptive payload retain the current adaptive snapshot", () => {
  const storage = memoryStorage({ [ADAPTIVE]: JSON.stringify(validAdaptive) });
  const legacyBackup = STORE.exportBackup(STORE.createDefaultState());
  const imported = STORE.importBackup(legacyBackup, storage);

  assert.equal(imported.ok, true);
  assert.deepEqual(JSON.parse(storage.dump(ADAPTIVE)), validAdaptive);
});
