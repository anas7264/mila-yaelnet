const REVIEW_STATUSES = Object.freeze(["new", "learning", "mastered"]);
const REVIEW_RATINGS = Object.freeze(["hard", "good", "easy"]);
const REVIEW_KEYS = Object.freeze(["status", "dueAt", "intervalDays", "ease", "repetitions", "lapses", "lastReviewedAt", "personalHint"]);

function timestamp(value) {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) && Number.isFinite(Date.parse(value));
}

function validReview(review) {
  if (!review || typeof review !== "object" || Array.isArray(review)) return false;
  const prototype = Object.getPrototypeOf(review);
  if (prototype !== Object.prototype && prototype !== null) return false;
  const keys = Reflect.ownKeys(review);
  if (keys.length !== REVIEW_KEYS.length || keys.some(key => typeof key !== "string" || !REVIEW_KEYS.includes(key))) return false;
  for (const key of REVIEW_KEYS) {
    const descriptor = Object.getOwnPropertyDescriptor(review, key);
    if (!descriptor || !Object.hasOwn(descriptor, "value") || descriptor.enumerable !== true) return false;
  }
  return typeof review.personalHint === "string" && review.personalHint.length <= 500 &&
    REVIEW_STATUSES.includes(review.status) &&
    timestamp(review.dueAt) &&
    (review.lastReviewedAt === null || timestamp(review.lastReviewedAt)) &&
    Number.isFinite(review.intervalDays) && review.intervalDays >= 0 && review.intervalDays <= 3650 &&
    Number.isFinite(review.ease) && review.ease >= 1.3 && review.ease <= 3.5 &&
    Number.isSafeInteger(review.repetitions) && review.repetitions >= 0 && review.repetitions <= 100000 &&
    Number.isSafeInteger(review.lapses) && review.lapses >= 0 && review.lapses <= 100000;
}

function createReviewState(now = new Date().toISOString()) {
  if (!timestamp(now)) throw new TypeError("Review clock must be a canonical UTC timestamp.");
  return {
    status: "new",
    dueAt: now,
    intervalDays: 0,
    ease: 2.5,
    repetitions: 0,
    lapses: 0,
    lastReviewedAt: null,
    personalHint: ""
  };
}

function normalizeReview(input, now = new Date().toISOString()) {
  if (input == null) return createReviewState(now);
  if (!validReview(input)) throw new TypeError("Expression review metadata is invalid.");
  return { ...input };
}

function addDays(now, days) {
  return new Date(Date.parse(now) + days * 86400000).toISOString();
}

function scheduleReview(input, rating, now = new Date().toISOString()) {
  const review = normalizeReview(input, now);
  if (!REVIEW_RATINGS.includes(rating)) throw new TypeError("Review rating must be hard, good, or easy.");
  if (!timestamp(now)) throw new TypeError("Review clock must be a canonical UTC timestamp.");

  let intervalDays = review.intervalDays;
  let ease = review.ease;
  let repetitions = review.repetitions;
  let lapses = review.lapses;

  if (rating === "hard") {
    intervalDays = repetitions === 0 ? 0.25 : Math.max(0.5, intervalDays * 0.5);
    ease = Math.max(1.3, ease - 0.2);
    repetitions = 0;
    lapses += 1;
  } else {
    if (repetitions === 0) intervalDays = rating === "easy" ? 2 : 1;
    else if (repetitions === 1) intervalDays = rating === "easy" ? 4 : 3;
    else intervalDays = Math.min(3650, Math.max(1, intervalDays * (rating === "easy" ? ease + 0.35 : ease)));
    if (rating === "easy") ease = Math.min(3.5, ease + 0.15);
    repetitions += 1;
  }

  const status = repetitions >= 3 && intervalDays >= 7 ? "mastered" : "learning";
  return {
    status,
    dueAt: addDays(now, intervalDays),
    intervalDays: Math.round(intervalDays * 100) / 100,
    ease: Math.round(ease * 100) / 100,
    repetitions,
    lapses,
    lastReviewedAt: now,
    personalHint: review.personalHint
  };
}

function setReviewStatus(input, status, now = new Date().toISOString()) {
  const review = normalizeReview(input, now);
  if (!REVIEW_STATUSES.includes(status)) throw new TypeError("Review status is not supported.");
  if (!timestamp(now)) throw new TypeError("Review clock must be a canonical UTC timestamp.");
  const dueAt = status === "mastered"
    ? addDays(now, Math.max(7, review.intervalDays || 14))
    : now;
  return { ...review, status, dueAt };
}

function isDue(input, now = new Date().toISOString()) {
  const review = normalizeReview(input, now);
  if (!timestamp(now)) throw new TypeError("Review clock must be a canonical UTC timestamp.");
  return review.status === "new" || Date.parse(review.dueAt) <= Date.parse(now);
}

function buildReviewQueue(expressions, options = {}) {
  if (!Array.isArray(expressions)) throw new TypeError("Expressions must be an array.");
  const now = options.now ?? new Date().toISOString();
  if (!timestamp(now)) throw new TypeError("Review clock must be a canonical UTC timestamp.");
  const limit = options.limit ?? 5;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new TypeError("Review queue limit must be between 1 and 100.");
  const dueOnly = options.dueOnly === true;
  const filtered = expressions.filter(expression => {
    const review = normalizeReview(expression.memory, now);
    if (options.status && review.status !== options.status) return false;
    return !dueOnly || isDue(review, now);
  });
  filtered.sort((a, b) => {
    const ar = normalizeReview(a.memory, now);
    const br = normalizeReview(b.memory, now);
    const aDue = Date.parse(ar.dueAt);
    const bDue = Date.parse(br.dueAt);
    return aDue - bDue || String(a.id).localeCompare(String(b.id));
  });
  return filtered.slice(0, limit);
}

function wordsOf(value) {
  return String(value ?? "").normalize("NFC").toLocaleLowerCase().match(/[\p{L}\p{M}]{3,}/gu) || [];
}

const STOP_WORDS = new Set(["هذا", "هذه", "ذلك", "التي", "الذي", "على", "إلى", "من", "في", "عن", "مع", "كان", "كانت", "يكون", "أن", "إن", "the", "and", "for", "with", "that", "this", "are", "was"]);

function expressionText(expression) {
  const paragraphs = Array.isArray(expression.paragraphs)
    ? expression.paragraphs.join(" ")
    : Object.values(expression.paragraphsById || {}).map(item => item.sourceText).join(" ");
  return [expression.title, paragraphs].filter(Boolean).join(" ");
}

function findRelatedExpressions(current, expressions, limit = 3) {
  if (!Array.isArray(expressions)) return [];
  const source = new Set(wordsOf(expressionText(current)).filter(word => !STOP_WORDS.has(word)));
  if (!source.size) return [];
  return expressions.filter(item => item && item.id !== current?.id).map(item => {
    const shared = [...new Set(wordsOf(expressionText(item)).filter(word => source.has(word) && !STOP_WORDS.has(word)))];
    return { ...item, relatedScore: shared.length, relatedWords: shared };
  }).filter(item => item.relatedScore > 0)
    .sort((a, b) => b.relatedScore - a.relatedScore || String(a.id).localeCompare(String(b.id)))
    .slice(0, Math.max(0, limit));
}

function createCloze(text, count = 1) {
  const source = String(text ?? "");
  const matches = [...source.matchAll(/\S+/gu)];
  if (!Number.isSafeInteger(count) || count < 1) throw new TypeError("Cloze count must be a positive integer.");
  if (matches.length < 2) return { prompt: source, answers: [], hiddenCount: 0 };
  const hiddenCount = Math.min(count, matches.length - 1);
  const selected = new Set();
  for (let index = 0; index < hiddenCount; index += 1) {
    selected.add(Math.min(matches.length - 1, Math.floor((index + 1) * matches.length / (hiddenCount + 1))));
  }
  const answers = [];
  let prompt = "";
  let cursor = 0;
  matches.forEach((match, index) => {
    const start = match.index;
    prompt += source.slice(cursor, start);
    if (selected.has(index)) {
      answers.push(match[0]);
      prompt += "＿＿＿＿";
    } else prompt += match[0];
    cursor = start + match[0].length;
  });
  prompt += source.slice(cursor);
  return { prompt, answers, hiddenCount: answers.length };
}

function selectChallenge(expressions, options = {}) {
  if (!Array.isArray(expressions) || expressions.length < 2) return null;
  const now = options.now ?? new Date().toISOString();
  const pool = buildReviewQueue(expressions, { now, limit: Math.min(100, expressions.length), dueOnly: false });
  const target = options.targetId
    ? expressions.find(item => item.id === options.targetId)
    : pool.find(item => String(item.memory?.personalHint ?? "").trim());
  if (!target || !String(target.memory?.personalHint ?? "").trim()) return null;
  const alternatives = pool.filter(item => item.id !== target.id).slice(0, 3);
  const choices = [...alternatives, target].map(item => ({ id: item.id, title: item.title || "تعبير بلا عنوان" }));
  return {
    prompt: String(target.memory.personalHint).trim(),
    answerId: target.id,
    choices
  };
}

export {
  REVIEW_STATUSES,
  REVIEW_RATINGS,
  createReviewState,
  normalizeReview,
  scheduleReview,
  setReviewStatus,
  isDue,
  buildReviewQueue,
  createCloze,
  findRelatedExpressions,
  selectChallenge
};
