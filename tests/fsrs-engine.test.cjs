"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");

let createFSRSEngine;
test.before(async () => {
  ({ createFSRSEngine } = await import("../static/fsrs-engine.mjs"));
});

const Rating = Object.freeze({ Again: 1, Hard: 2, Good: 3, Easy: 4 });

function fakeLibrary() {
  const calls = [];
  const created = [];
  return {
    calls,
    created,
    async DefaultScheduler(options) {
      assert.equal(options.version, "FSRS-7");
      assert.equal(options.desiredRetention, 0.9);
      assert.equal(options.enableShortTerm, true);
      assert.deepEqual(options.learningSteps, ["1m", "10m"]);
      assert.deepEqual(options.relearningSteps, ["10m"]);
      assert.equal(options.graduatingInterval, 1);
      assert.equal(options.allowModelOverride, true);
      return {
        newCard({ now, cardId }) {
          created.push({ now: now.getTime(), cardId });
          return {
            cardId, dueAt: now, lastReviewAt: null,
            stabilityFast: 0, stability: 0, difficulty: 0,
            reps: 0, lapses: 0, scheduledDays: 0,
            state: 0, scheduleStatus: "new"
          };
        },
        review({ card, now, grade }) {
          calls.push({ now: now.getTime(), grade, previous: card.reps, cardId: card.cardId });
          const scheduledDays = grade === Rating.Again ? 0 : (card.reps + 1);
          const next = {
            ...card,
            dueAt: new Date(now.getTime() + (grade === Rating.Again ? 60000 : 86400000)),
            lastReviewAt: now,
            stabilityFast: card.stabilityFast + 1,
            stability: card.stability + 1,
            difficulty: 5,
            scheduledDays,
            reps: card.reps + 1,
            lapses: card.lapses + (grade === Rating.Again ? 1 : 0),
            state: grade === Rating.Again ? (card.state === 2 ? 3 : 1) : 2,
            scheduleStatus: grade === Rating.Again ? "learning" : "review"
          };
          return {
            card: next,
            revlog: { ...card, rating: grade, reviewTime: now }
          };
        }
      };
    },
    Rating
  };
}

test("FSRS maps four ratings and keeps each recall direction independent", async () => {
  const library = fakeLibrary();
  const engine = await createFSRSEngine(library);
  const heAr = engine.reviewCardState(null, "word-1", "he-ar", "again", 1000);
  const arHe = engine.reviewCardState(null, "word-1", "ar-he", "easy", 2000);

  assert.equal(library.calls[0].grade, Rating.Again);
  assert.equal(library.calls[1].grade, Rating.Easy);
  assert.equal(heAr.direction, "he-ar");
  assert.equal(arHe.direction, "ar-he");
  assert.notEqual(heAr.card.dueAt, arHe.card.dueAt);
  assert.equal(heAr.card.reps, 1);
  assert.equal(arHe.card.reps, 1);
  assert.equal(heAr.revlog.rating, Rating.Again);
  assert.equal(heAr.revlog.scheduleStatus, "new");
  assert.equal(heAr.revlog.reviewTime, new Date(1000).toISOString());
  assert.equal(heAr.revlog.dueAt, new Date(1000).toISOString());
  assert.equal(heAr.revlog.cardId, "word-1::he-ar");
  assert.notEqual(library.created[0].cardId, library.created[1].cardId);
});

test("FSRS state survives JSON storage and is revived as Date values before the next review", async () => {
  const library = fakeLibrary();
  const engine = await createFSRSEngine(library);
  const first = engine.reviewCardState(null, "word-2", "he-ar", "good", 5000);
  const restored = JSON.parse(JSON.stringify(first));
  const second = engine.reviewCardState(restored, "word-2", "he-ar", "hard", 9000);

  assert.equal(second.card.reps, 2);
  assert.equal(library.calls[1].previous, 1);
  assert.equal(library.calls[1].now, 9000);
  assert.equal(library.calls[1].cardId, "word-2::he-ar");
  assert.throws(() => engine.reviewCardState(restored, "word-2", "ar-he", "good", 9000), /does not belong/);
});

test("due detection and manual review selection use the oldest overdue directional card", async () => {
  const engine = await createFSRSEngine(fakeLibrary());
  const heAr = engine.reviewCardState(null, "word-3", "he-ar", "again", 1000);
  const arHe = engine.reviewCardState(null, "word-3", "ar-he", "good", 2000);
  const progress = { fsrs: { "he-ar": heAr, "ar-he": arHe } };

  assert.equal(engine.isDue(progress, 62000), true);
  assert.equal(engine.preferredDirection(progress, "ar-he", 62000), "he-ar");
  assert.equal(engine.isDue(progress, Date.parse(arHe.card.dueAt)), true);
  assert.equal(engine.preferredDirection({ fsrs: { "ar-he": arHe } }, "he-ar", 1000), "he-ar");
});

test("invalid directions, ratings, and timestamps are rejected", async () => {
  const engine = await createFSRSEngine(fakeLibrary());
  assert.throws(() => engine.reviewCardState(null, "word", "both", "good", 1), /direction/);
  assert.throws(() => engine.reviewCardState(null, "word", "he-ar", "perfect", 1), /rating/);
  assert.throws(() => engine.reviewCardState(null, "word", "he-ar", "good", "not-a-date"), /valid date/);
  const valid = engine.reviewCardState(null, "word", "he-ar", "good", 1000);
  assert.throws(() => engine.reviewCardState({
    ...valid, card: { ...valid.card, state: 4 }
  }, "word", "he-ar", "good", 2000), /invalid state/);
  assert.throws(() => engine.reviewCardState({
    ...valid, card: { ...valid.card, cardId: "other::he-ar" }
  }, "word", "he-ar", "good", 2000), /card ID/);
});


test("FSRS Relearning state survives serialization and subsequent reviews", async () => {
  const engine = await createFSRSEngine(fakeLibrary());
  const first = engine.reviewCardState(null, "word-relearn", "he-ar", "good", 1000);
  const lapse = engine.reviewCardState(first, "word-relearn", "he-ar", "again", 2000);
  assert.equal(lapse.card.state, 3);
  const restored = JSON.parse(JSON.stringify(lapse));
  const recovered = engine.reviewCardState(restored, "word-relearn", "he-ar", "good", 3000);
  assert.equal(recovered.card.state, 2);
  assert.equal(recovered.card.reps, 3);
});

test("review direction resolver matches quiz modes and falls back consistently", async () => {
  const engine = await createFSRSEngine(fakeLibrary());
  assert.equal(engine.directionForMode("he-ar", "ar-he"), "he-ar");
  assert.equal(engine.directionForMode("typed-he-ar", "ar-he"), "he-ar");
  assert.equal(engine.directionForMode("ar-he", "he-ar"), "ar-he");
  assert.equal(engine.directionForMode("typed-ar-he", "he-ar"), "ar-he");
  assert.equal(engine.directionForMode("flashcards", "ar-he"), "ar-he");
  assert.equal(engine.directionForMode("matching", "he-ar"), "he-ar");
  assert.equal(engine.directionForMode("unknown", "invalid"), "he-ar");
});
