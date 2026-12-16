"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const STORE = require("../static/storage.js");

const ADAPTIVE_KEY = "mila-yaelnet-adaptive-v1";

function createStorage() {
  const values = new Map();
  let shouldFailAdaptive = false;
  return {
    getItem(key) { return values.has(key) ? values.get(key) : null; },
    setItem(key, value) {
      if (key === ADAPTIVE_KEY && shouldFailAdaptive) {
        shouldFailAdaptive = false;
        throw new Error("quota exceeded");
      }
      values.set(key, String(value));
    },
    removeItem(key) { values.delete(key); },
    dump(key) { return values.get(key) ?? null; },
    failNextAdaptiveWrite() { shouldFailAdaptive = true; }
  };
}

const adaptiveState = {
  version: 1,
  progress: {
    "word-1": {
      heToAr: { attempts: 4, correct: 3, incorrect: 1 },
      arToHe: { attempts: 2, correct: 1, incorrect: 1 }
    }
  },
  policy: { minDelay: 2, maxDelay: 4, maxRetries: 3 },
  migrations: {},
  session: null
};

test("JSON backup includes adaptive progress and restores it with main progress", () => {
  const storage = createStorage();
  const mainState = STORE.createDefaultState();
  const backup = STORE.exportBackup(mainState, adaptiveState);
  const parsed = JSON.parse(backup);
  assert.deepEqual(parsed.adaptive, adaptiveState);

  const validated = STORE.validateBackup(backup);
  assert.equal(validated.ok, true);
  assert.deepEqual(validated.adaptiveState, adaptiveState);

  const imported = STORE.importBackup(backup, storage);
  assert.equal(imported.ok, true);
  assert.deepEqual(JSON.parse(storage.dump(ADAPTIVE_KEY)), adaptiveState);
  assert.ok(storage.dump("mila-yaelnet-studio-v3"));
});

test("legacy backup without adaptive data preserves current adaptive progress", () => {
  const storage = createStorage();
  storage.setItem(ADAPTIVE_KEY, JSON.stringify(adaptiveState));
  const backup = STORE.exportBackup(STORE.createDefaultState());
  const imported = STORE.importBackup(backup, storage);
  assert.equal(imported.ok, true);
  assert.deepEqual(JSON.parse(storage.dump(ADAPTIVE_KEY)), adaptiveState);
});

test("adaptive write failure rolls back the main learning state", () => {
  const storage = createStorage();
  const previousMain = JSON.stringify(STORE.createDefaultState());
  const previousAdaptive = JSON.stringify(adaptiveState);
  storage.setItem("mila-yaelnet-studio-v3", previousMain);
  storage.setItem(ADAPTIVE_KEY, previousAdaptive);
  storage.failNextAdaptiveWrite();

  const nextState = STORE.createDefaultState();
  nextState.settings.theme = "dark";
  const result = STORE.importBackup(STORE.exportBackup(nextState, {
    ...adaptiveState,
    progress: {}
  }), storage);

  assert.equal(result.ok, false);
  assert.equal(storage.dump("mila-yaelnet-studio-v3"), previousMain);
  assert.equal(storage.dump(ADAPTIVE_KEY), previousAdaptive);
});

test("main backups preserve directional FSRS state and discard legacy scheduler fields", () => {
  const state = STORE.createDefaultState();
  const reviewedAt = new Date("2026-12-01T10:00:00.000Z");
  state.progress["word-fsrs"] = {
    attempts: 3, correct: 2, incorrect: 1, mistakes: 1,
    favorite: true, mastered: false,
    dueAt: 123, intervalDays: 4, repetitions: 2, ease: 2.3,
    lastReviewedAt: reviewedAt.getTime(),
    fsrs: {
      "he-ar": {
        version: 1, wordId: "word-fsrs", direction: "he-ar",
        card: {
          cardId: "word-fsrs::he-ar", dueAt: "2026-12-02T10:00:00.000Z",
          lastReviewAt: reviewedAt.toISOString(), stabilityFast: 1.9,
          stability: 2.4, difficulty: 5.2, reps: 2, lapses: 1,
          scheduledDays: 0.5, state: 3, scheduleStatus: "learning"
        }
      },
      "ar-he": {
        version: 1, wordId: "word-fsrs", direction: "ar-he",
        card: {
          cardId: "mismatched-card-id", dueAt: "2026-12-02T10:00:00.000Z",
          lastReviewAt: reviewedAt.toISOString(), stabilityFast: 0.8,
          stability: 1, difficulty: 5, reps: 1, lapses: 0,
          scheduledDays: 1, state: 2, scheduleStatus: "review"
        }
      }
    }
  };
  state.learningEvents["answer:review-1"] = {
    eventId: "review-1", wordId: "word-fsrs", kind: "review-rating",
    rating: "easy", correct: true, at: reviewedAt.getTime(),
    date: "2026-12-01", direction: "he-ar"
  };

  const clean = STORE.sanitizeState(state);
  assert.equal(clean.progress["word-fsrs"].fsrs["he-ar"].card.reps, 2);
  assert.equal(clean.progress["word-fsrs"].fsrs["he-ar"].card.state, 3);
  assert.equal(clean.progress["word-fsrs"].fsrs["ar-he"], undefined);
  assert.equal(clean.progress["word-fsrs"].dueAt, undefined);
  assert.equal(clean.progress["word-fsrs"].intervalDays, undefined);
  assert.equal(clean.progress["word-fsrs"].repetitions, undefined);
  assert.equal(clean.learningEvents["answer:review-1"].kind, "review-rating");
  assert.equal(clean.learningEvents["answer:review-1"].rating, "easy");

  const backup = STORE.exportBackup(clean);
  const restored = STORE.validateBackup(backup);
  assert.equal(restored.ok, true);
  assert.equal(restored.state.progress["word-fsrs"].fsrs["he-ar"].card.reps, 2);
  assert.equal(restored.state.progress["word-fsrs"].fsrs["he-ar"].card.state, 3);
  assert.equal(restored.state.progress["word-fsrs"].dueAt, undefined);
});


test("legacy due date is migrated even when only the reverse-direction FSRS card exists", () => {
  const state = STORE.createDefaultState();
  const legacyDueAt = Date.parse("2026-12-01T10:00:00.000Z");
  state.settings.defaultMode = "he-ar";
  state.progress["word-mixed"] = {
    attempts: 2,
    correct: 1,
    incorrect: 1,
    dueAt: legacyDueAt,
    fsrs: {
      "ar-he": {
        version: 1,
        wordId: "word-mixed",
        direction: "ar-he",
        card: {
          cardId: "word-mixed::ar-he",
          dueAt: "2026-12-03T10:00:00.000Z",
          lastReviewAt: "2026-12-02T10:00:00.000Z",
          stabilityFast: 1,
          stability: 1,
          difficulty: 5,
          reps: 1,
          lapses: 0,
          scheduledDays: 1,
          state: 2,
          scheduleStatus: "review"
        }
      }
    }
  };

  const clean = STORE.sanitizeState(state);
  const progress = clean.progress["word-mixed"];
  assert.equal(progress.fsrs["ar-he"].card.reps, 1);
  assert.equal(progress.fsrs["he-ar"].legacyDueOnly, true);
  assert.equal(progress.fsrs["he-ar"].card.dueAt, new Date(legacyDueAt).toISOString());
});


test("smart-learning preferences survive state normalization, JSON backup, and restore", () => {
  const storage = createStorage();
  const state = STORE.createDefaultState();
  state.settings.smartLearning = {
    schemaVersion: 1,
    level: "advanced",
    dailyMinutes: 35,
    dailyGoal: 16,
    targetDate: "2027-10-01",
    remindersEnabled: true,
    reminderFrequency: "each_visit",
    lastReminderDismissedDate: "2026-12-15",
    remindersTime: "19:15",
    preferredDirection: "ar-he",
    onboardingComplete: true,
    lastLearningContext: { view: "stage", stageId: "stage-3" }
  };

  const clean = STORE.sanitizeState(state);
  assert.equal(clean.settings.smartLearning.level, "advanced");
  assert.equal(clean.settings.smartLearning.dailyMinutes, 35);
  assert.equal(clean.settings.smartLearning.dailyGoal, 16);
  assert.equal(clean.settings.smartLearning.remindersEnabled, true);
  assert.equal(clean.settings.smartLearning.reminderFrequency, "each_visit");
  assert.equal(clean.settings.smartLearning.lastReminderDismissedDate, "2026-12-15");
  assert.deepEqual(clean.settings.smartLearning.lastLearningContext, { view: "stage", stageId: "stage-3" });

  const backup = STORE.exportBackup(clean);
  const restored = STORE.validateBackup(backup);
  assert.equal(restored.ok, true);
  assert.equal(restored.state.settings.smartLearning.targetDate, "2027-10-01");

  const imported = STORE.importBackup(backup, storage);
  assert.equal(imported.ok, true);
  const persisted = STORE.loadState(storage, []);
  assert.equal(persisted.settings.smartLearning.remindersTime, "19:15");
  assert.equal(persisted.settings.smartLearning.preferredDirection, "ar-he");
  assert.equal(persisted.settings.smartLearning.reminderFrequency, "each_visit");
  assert.equal(persisted.settings.smartLearning.lastReminderDismissedDate, "2026-12-15");
});

test("smart-learning settings are bounded and malformed resume targets are discarded", () => {
  const state = STORE.createDefaultState();
  state.settings.smartLearning = {
    level: "system",
    dailyMinutes: 100000,
    dailyGoal: -10,
    targetDate: "not-a-date",
    remindersEnabled: "yes",
    reminderFrequency: "unbounded",
    lastReminderDismissedDate: "2026-99-99",
    remindersTime: "25:99",
    preferredDirection: "root-shell",
    onboardingComplete: 1,
    lastLearningContext: { view: "admin", stageId: "x".repeat(400) }
  };
  const clean = STORE.sanitizeState(state).settings.smartLearning;
  assert.equal(clean.level, "intermediate");
  assert.equal(clean.dailyMinutes, 120);
  assert.equal(clean.dailyGoal, 1);
  assert.equal(clean.targetDate, null);
  assert.equal(clean.remindersEnabled, false);
  assert.equal(clean.reminderFrequency, "daily");
  assert.equal(clean.lastReminderDismissedDate, null);
  assert.equal(clean.remindersTime, "18:00");
  assert.equal(clean.preferredDirection, "he-ar");
  assert.equal(clean.onboardingComplete, false);
  assert.equal(clean.lastLearningContext, null);
});
