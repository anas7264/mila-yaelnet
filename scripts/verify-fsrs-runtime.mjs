import assert from "node:assert/strict";
import { DefaultScheduler, Rating } from "ts-fsrs";
import { createFSRSEngine } from "../static/fsrs-engine.mjs";

const engine = await createFSRSEngine({ DefaultScheduler, Rating });
const now = Date.parse("2026-12-05T10:00:00.000Z");

const first = engine.reviewCardState(null, "runtime-word", "he-ar", "easy", now);
assert.equal(first.card.reps, 1);
assert.equal(first.revlog.rating, Rating.Easy);
assert.equal(first.revlog.scheduleStatus, "new");
assert.equal(Date.parse(first.revlog.reviewTime), now);
assert.equal(first.revlog.stabilityFast, 0);
const firstAgain = engine.reviewCardState(null, "runtime-again", "he-ar", "again", now);
assert.equal(firstAgain.card.scheduleStatus, "learning");
assert.ok(Date.parse(firstAgain.card.dueAt) > now);
assert.ok(Date.parse(firstAgain.card.dueAt) <= now + 60_000 + 2_000);
assert.equal(first.card.cardId, "runtime-word::he-ar");
assert.ok(Number.isFinite(Date.parse(first.card.dueAt)));

const restored = JSON.parse(JSON.stringify(first));
const second = engine.reviewCardState(restored, "runtime-word", "he-ar", "again", now + 86_400_000);
assert.equal(second.card.reps, 2);
assert.equal(second.card.lapses, 1);
assert.ok(["learning", "review"].includes(second.card.scheduleStatus));
assert.ok(Number.isFinite(engine.getDueAt({ fsrs: { "he-ar": second } }, "he-ar")));

const third = engine.reviewCardState(JSON.parse(JSON.stringify(second)), "runtime-word", "he-ar", "easy", now + 86_460_000);
assert.equal(third.card.reps, 3);
assert.equal(third.card.lastReviewAt, new Date(now + 86_460_000).toISOString());

const legacyDueOnly = {
  version: 1,
  wordId: "legacy-word",
  direction: "he-ar",
  legacyDueOnly: true,
  card: {
    cardId: "legacy-word::he-ar",
    dueAt: new Date(now - 7 * 86_400_000),
    lastReviewAt: null,
    stabilityFast: 0,
    stability: 0,
    difficulty: 0,
    reps: 0,
    lapses: 0,
    scheduledDays: 0,
    state: 0,
    scheduleStatus: "new"
  }
};
const migratedLegacy = engine.reviewCardState(legacyDueOnly, "legacy-word", "he-ar", "good", now);
assert.equal(migratedLegacy.card.reps, 1);
assert.equal(migratedLegacy.card.lastReviewAt, new Date(now).toISOString());

const reverse = engine.reviewCardState(null, "runtime-word", "ar-he", "hard", now);
assert.notEqual(reverse.card.cardId, first.card.cardId);
assert.equal(reverse.direction, "ar-he");

assert.throws(
  () => engine.reviewCardState({ ...restored, card: { ...restored.card, cardId: "wrong-card" } }, "runtime-word", "he-ar", "good", now),
  /card ID/
);

console.log("ts-fsrs 6.0.1 / FSRS-7 runtime integration passed");
