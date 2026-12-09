"use strict";

const DIRECTIONS = Object.freeze(["he-ar", "ar-he"]);
const RATINGS = Object.freeze(["again", "hard", "good", "easy"]);

function directionForMode(mode, fallback = "he-ar") {
  if (mode === "ar-he" || mode === "typed-ar-he") return "ar-he";
  if (mode === "he-ar" || mode === "typed-he-ar") return "he-ar";
  return DIRECTIONS.includes(fallback) ? fallback : "he-ar";
}

function asDate(value, label) {
  const date = value instanceof Date ? new Date(value.getTime()) : new Date(value);
  if (!Number.isFinite(date.getTime())) throw new TypeError(label + " must be a valid date.");
  return date;
}

function serializeCard(card) {
  if (!card || (typeof card.cardId !== "string" && typeof card.cardId !== "number")) {
    throw new TypeError("FSRS cardId is missing.");
  }
  const dueAt = asDate(card.dueAt, "card.dueAt");
  const lastReviewAt = card.lastReviewAt == null
    ? null
    : asDate(card.lastReviewAt, "card.lastReviewAt");
  const numeric = ["stabilityFast", "stability", "difficulty", "reps", "lapses", "scheduledDays", "state"];
  if (numeric.some(key => !Number.isFinite(Number(card[key])))) {
    throw new TypeError("FSRS card contains an invalid numeric field.");
  }
  if (!Number.isInteger(Number(card.state)) || Number(card.state) < 0 || Number(card.state) > 3) {
    throw new TypeError("FSRS card contains an invalid state.");
  }
  if (["stabilityFast", "stability", "difficulty", "reps", "lapses", "scheduledDays"]
      .some(key => Number(card[key]) < 0)) {
    throw new TypeError("FSRS card contains a negative numeric field.");
  }
  const scheduleStatus = ["new", "learning", "review"].includes(card.scheduleStatus)
    ? card.scheduleStatus
    : null;
  if (!scheduleStatus) throw new TypeError("FSRS card has an invalid schedule status.");

  const output = {
    cardId: String(card.cardId),
    dueAt: dueAt.toISOString(),
    lastReviewAt: lastReviewAt ? lastReviewAt.toISOString() : null,
    stabilityFast: Math.max(0, Number(card.stabilityFast)),
    stability: Math.max(0, Number(card.stability)),
    difficulty: Math.max(0, Number(card.difficulty)),
    reps: Math.max(0, Math.floor(Number(card.reps))),
    lapses: Math.max(0, Math.floor(Number(card.lapses))),
    scheduledDays: Math.max(0, Number(card.scheduledDays)),
    state: Math.floor(Number(card.state)),
    scheduleStatus
  };
  if (card.learningStep !== undefined && card.learningStep !== null) {
    if (!Number.isFinite(Number(card.learningStep))) throw new TypeError("card.learningStep must be numeric.");
    output.learningStep = Math.max(0, Math.floor(Number(card.learningStep)));
  }
  return output;
}

function reviveCard(state) {
  if (!state || state.version !== 1 || !state.card || typeof state.card !== "object" ||
      !DIRECTIONS.includes(state.direction) || typeof state.wordId !== "string") {
    throw new TypeError("Invalid FSRS card state.");
  }
  const card = serializeCard(state.card);
  const expectedCardId = state.wordId + "::" + state.direction;
  if (card.cardId !== expectedCardId) throw new TypeError("FSRS card ID does not match its word and direction.");
  return {
    ...card,
    dueAt: new Date(card.dueAt),
    lastReviewAt: card.lastReviewAt ? new Date(card.lastReviewAt) : null
  };
}

export async function createFSRSEngine(library) {
  if (!library || typeof library.DefaultScheduler !== "function" || !library.Rating) {
    throw new TypeError("A compatible ts-fsrs v6 library is required.");
  }

  const scheduler = await library.DefaultScheduler({
    version: "FSRS-7",
    desiredRetention: 0.9,
    maximumInterval: 36500,
    enableFuzz: false,
    enableShortTerm: true,
    learningSteps: ["1m", "10m"],
    relearningSteps: ["10m"],
    graduatingInterval: 1,
    allowModelOverride: true
  });

  if (!scheduler || typeof scheduler.newCard !== "function" || typeof scheduler.review !== "function") {
    throw new TypeError("ts-fsrs did not return a compatible scheduler.");
  }

  function reviewCardState(previousState, wordId, direction, rating, timestamp = Date.now()) {
    if (typeof wordId !== "string" || !wordId.trim()) throw new TypeError("wordId is required.");
    if (!DIRECTIONS.includes(direction)) throw new TypeError("Unsupported review direction.");
    if (!RATINGS.includes(rating)) throw new TypeError("Unsupported FSRS rating.");
    const now = asDate(timestamp, "timestamp");
    const card = previousState
      ? reviveCard(previousState)
      : scheduler.newCard({ now, cardId: wordId + "::" + direction });

    if (previousState && (previousState.wordId !== wordId || previousState.direction !== direction)) {
      throw new TypeError("FSRS state does not belong to this word and direction.");
    }

    const gradeKey = rating === "again" ? "Again" :
      rating === "hard" ? "Hard" : rating === "good" ? "Good" : "Easy";
    const grade = library.Rating[gradeKey];
    if (grade === undefined) throw new TypeError("ts-fsrs Rating." + gradeKey + " is unavailable.");

    const result = scheduler.review({ card, grade, now });
    if (!result?.card) throw new Error("FSRS did not return a scheduled card.");

    // Full review-event history (rating, direction, timestamp) remains in learningEvents.
    return {
      version: 1,
      wordId,
      direction,
      card: serializeCard(result.card)
    };
  }

  function getDueAt(progress, direction) {
    if (!DIRECTIONS.includes(direction)) throw new TypeError("Unsupported review direction.");
    const state = progress?.fsrs?.[direction];
    if (!state) return 0;
    try {
      return asDate(reviveCard(state).dueAt, "card.dueAt").getTime();
    } catch {
      return 0;
    }
  }

  function isDue(progress, now = Date.now()) {
    const time = asDate(now, "now").getTime();
    return DIRECTIONS.some(direction => {
      const dueAt = getDueAt(progress, direction);
      return dueAt > 0 && dueAt <= time;
    });
  }

  function preferredDirection(progress, preferred = "he-ar", now = Date.now()) {
    const time = asDate(now, "now").getTime();
    const due = DIRECTIONS
      .map(direction => ({ direction, dueAt: getDueAt(progress, direction) }))
      .filter(item => item.dueAt > 0 && item.dueAt <= time)
      .sort((a, b) => a.dueAt - b.dueAt);
    if (due.length) return due[0].direction;
    return DIRECTIONS.includes(preferred) ? preferred : "he-ar";
  }

  return Object.freeze({ reviewCardState, getDueAt, isDue, preferredDirection, directionForMode });
}
