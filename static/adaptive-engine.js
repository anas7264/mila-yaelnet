(function attachMilaAdaptive(root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.MilaAdaptiveEngine = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function createMilaAdaptiveEngine() {
  "use strict";
  const VERSION = 1;
  const DIRECTIONS = Object.freeze(["he-ar", "ar-he"]);
  const RETENTION_BANDS = Object.freeze(["today", "1-3-days", "4-7-days", "over-7-days", "not-known"]);
  const DEFAULT_POLICY = Object.freeze({ minDelay: 2, maxDelay: 4, maxRetries: 3 });
  const normalizeRetentionBand = value => RETENTION_BANDS.includes(value) ? value : null;
  const clamp = (value, min, max) => Math.max(min, Math.min(max, Number(value) || 0));
  const randomIndex = (random, min, max) => min + Math.floor(clamp(random(), 0, 0.999999999) * (max - min + 1));

  function normalizeText(value) {
    return String(value ?? "").normalize("NFC").toLocaleLowerCase()
      .replace(/[\u0591-\u05C7]/g, "")
      .replace(/[\u064B-\u065F\u0670\u0640]/g, "")
      .replace(/[.,،؛:!?؟()[\]{}"'«»/|\\_–—-]/g, " ")
      .replace(/\s+/g, " ").trim();
  }
  function aliases(value) {
    return String(value ?? "").split(/[\/|،,;؛]+/u).map(normalizeText).filter(Boolean);
  }
  function uniqueWords(words) {
    const seen = new Set();
    return (Array.isArray(words) ? words : []).filter(word => {
      if (!word || typeof word.id !== "string" || !word.id || seen.has(word.id)) return false;
      if (!String(word.he ?? "").trim() || !String(word.ar ?? "").trim()) return false;
      seen.add(word.id); return true;
    });
  }
  function gradeAnswer(word, direction, answer) {
    if (!word || !DIRECTIONS.includes(direction)) return false;
    return Boolean(normalizeText(answer)) && aliases(word[direction === "he-ar" ? "ar" : "he"]).includes(normalizeText(answer));
  }
  function createState() {
    return { version: VERSION, progress: {}, session: null, policy: { ...DEFAULT_POLICY }, migrations: {} };
  }
  function normalizeCard(card) {
    const source = card && typeof card === "object" ? card : {};
    return {
      attempts: clamp(source.attempts, 0, 1000000),
      correct: clamp(source.correct, 0, 1000000),
      incorrect: clamp(source.incorrect, 0, 1000000),
      consecutiveCorrect: clamp(source.consecutiveCorrect, 0, 1000000),
      failures: clamp(source.failures, 0, 1000000),
      priority: clamp(source.priority, 0, 100),
      cooldownCycles: Math.round(clamp(source.cooldownCycles, 0, 20)),
      lastSeenAt: Number(source.lastSeenAt) || 0,
      lastResult: source.lastResult === "correct" || source.lastResult === "incorrect" ? source.lastResult : null
    };
  }
  function normalizeState(raw) {
    const state = createState();
    if (!raw || raw.version !== VERSION || typeof raw !== "object" || Array.isArray(raw)) return state;
    if (raw.progress && typeof raw.progress === "object" && !Array.isArray(raw.progress)) {
      for (const [wordId, value] of Object.entries(raw.progress)) {
        if (!wordId || wordId.length > 120 || !value || typeof value !== "object") continue;
        state.progress[wordId] = { heToAr: normalizeCard(value.heToAr), arToHe: normalizeCard(value.arToHe) };
      }
    }
    const policy = raw.policy && typeof raw.policy === "object" ? raw.policy : {};
    state.policy = {
      minDelay: Math.round(clamp(policy.minDelay ?? DEFAULT_POLICY.minDelay, 1, 8)),
      maxDelay: Math.round(clamp(policy.maxDelay ?? DEFAULT_POLICY.maxDelay, 2, 12)),
      maxRetries: Math.round(clamp(policy.maxRetries ?? DEFAULT_POLICY.maxRetries, 1, 5))
    };
    if (state.policy.maxDelay < state.policy.minDelay) state.policy.maxDelay = state.policy.minDelay;
    const migrations = raw.migrations && typeof raw.migrations === "object" && !Array.isArray(raw.migrations) ? raw.migrations : {};
    state.migrations = { academicWordIdsV1: Boolean(migrations.academicWordIdsV1) };
    const session = raw.session;
    if (session && typeof session === "object" && DIRECTIONS.includes(session.direction) &&
        Array.isArray(session.queue) && session.queue.every(id => typeof id === "string") && session.queue.length <= 10000) {
      const queue = [...session.queue];
      state.session = {
        id: typeof session.id === "string" ? session.id.slice(0, 100) : "resumed",
        direction: session.direction,
        mode: session.mode === "multiple-choice" ? "multiple-choice" : "recall",
        questionLimit: session.mode === "multiple-choice" ? Math.round(clamp(session.questionLimit ?? queue.length, 1, 200)) : 0,
        completed: Boolean(session.completed),
        queue,
        cursor: Math.round(clamp(session.cursor, 0, Math.max(0, queue.length))),
        cycle: Math.max(1, Math.round(clamp(session.cycle, 1, 1000000))),
        retryCounts: session.retryCounts && typeof session.retryCounts === "object" ? { ...session.retryCounts } : {},
        answered: Boolean(session.answered), paused: Boolean(session.paused),
        questionId: typeof session.questionId === "string" ? session.questionId.slice(0, 180) : "",
        attempts: clamp(session.attempts, 0, 10000000),
        correct: clamp(session.correct, 0, 10000000),
        incorrect: clamp(session.incorrect, 0, 10000000),
        startedAt: Math.max(0, Number(session.startedAt) || 0),
        results: Array.isArray(session.results) ? session.results.slice(-10000)
          .filter(item => item && typeof item.questionId === "string" && typeof item.wordId === "string" && typeof item.correct === "boolean")
          .map(item => {
            const result = {
              questionId: item.questionId.slice(0, 180), wordId: item.wordId.slice(0, 120),
              correct: item.correct, at: Math.max(0, Number(item.at) || 0),
              direction: DIRECTIONS.includes(item.direction) ? item.direction : session.direction,
              retentionBand: normalizeRetentionBand(item.retentionBand)
            };
            if (typeof item.selectedWordId === "string") result.selectedWordId = item.selectedWordId.slice(0, 120);
            return result;
          }) : [],
        wrongWordIds: Array.isArray(session.wrongWordIds) ? [...new Set(session.wrongWordIds.filter(id => typeof id === "string").map(id => id.slice(0, 120)))].slice(0, 200) : [],
        lastResult: session.lastResult && typeof session.lastResult === "object" ? {
          ...session.lastResult,
          retentionBand: normalizeRetentionBand(session.lastResult.retentionBand),
          // Legacy answered sessions already exposed their answer; new answers
          // require an explicit retention choice or skip before feedback reveal.
          retentionConfirmed: session.lastResult.retentionConfirmed !== false,
          // Old sessions had no explicit self-rating step; treat them as completed.
          ratingSubmitted: session.lastResult.ratingSubmitted !== false
        } : null
      };
      if (state.session.mode === "multiple-choice" && state.session.cursor >= queue.length) {
        state.session.completed = true;
        state.session.answered = true;
      } else if (state.session.cursor >= queue.length) {
        state.session.answered = true;
      }
    }
    return state;
  }
  function mergeAdaptiveCards(target, source) {
    if (!target) return normalizeCard(source);
    if (!source) return normalizeCard(target);
    const a = normalizeCard(target);
    const b = normalizeCard(source);
    const latest = b.lastSeenAt >= a.lastSeenAt ? b : a;
    return normalizeCard({
      attempts: a.attempts + b.attempts,
      correct: a.correct + b.correct,
      incorrect: a.incorrect + b.incorrect,
      consecutiveCorrect: latest.consecutiveCorrect,
      failures: a.failures + b.failures,
      priority: Math.max(a.priority, b.priority),
      cooldownCycles: Math.max(a.cooldownCycles, b.cooldownCycles),
      lastSeenAt: Math.max(a.lastSeenAt, b.lastSeenAt),
      lastResult: latest.lastResult
    });
  }

  function migrateWordIds(rawState, idMap = {}) {
    const state = normalizeState(rawState);
    if (state.migrations.academicWordIdsV1) {
      return { state, migrated: false, alreadyMigrated: true, mappedProgressCount: 0, mappedSessionReferenceCount: 0 };
    }
    const mappings = idMap instanceof Map ? Object.fromEntries(idMap) :
      (idMap && typeof idMap === "object" && !Array.isArray(idMap) ? idMap : {});
    let mappedProgressCount = 0;
    let mappedSessionReferenceCount = 0;

    for (const [oldId, newIdValue] of Object.entries(mappings)) {
      const newId = String(newIdValue || "");
      if (!oldId || !newId || oldId === newId || !state.progress[oldId]) continue;
      const source = state.progress[oldId];
      const target = state.progress[newId];
      const sourceRecord = {
        heToAr: normalizeCard(source.heToAr),
        arToHe: normalizeCard(source.arToHe)
      };
      state.progress[newId] = {
        heToAr: mergeAdaptiveCards(target?.heToAr, sourceRecord.heToAr),
        arToHe: mergeAdaptiveCards(target?.arToHe, sourceRecord.arToHe)
      };
      delete state.progress[oldId];
      mappedProgressCount += 1;
    }

    const mapId = id => typeof id === "string" ? String(mappings[id] || id) : id;
    if (state.session) {
      const session = state.session;
      session.queue = session.queue.map(id => {
        const mapped = mapId(id);
        if (mapped !== id) mappedSessionReferenceCount += 1;
        return mapped;
      });
      const retryCounts = {};
      for (const [id, count] of Object.entries(session.retryCounts || {})) {
        const mapped = mapId(id);
        retryCounts[mapped] = Math.max(Number(retryCounts[mapped]) || 0, Number(count) || 0);
      }
      session.retryCounts = retryCounts;
      session.results = session.results.map(item => ({ ...item, wordId: mapId(item.wordId) }));
      session.wrongWordIds = [...new Set(session.wrongWordIds.map(mapId))];
      if (session.lastResult && typeof session.lastResult.wordId === "string") {
        session.lastResult = { ...session.lastResult, wordId: mapId(session.lastResult.wordId) };
      }
    }

    state.migrations.academicWordIdsV1 = true;
    return { state, migrated: true, mappedProgressCount, mappedSessionReferenceCount };
  }

  function shuffle(items, random) {
    const result = [...items];
    for (let i = result.length - 1; i > 0; i -= 1) {
      const j = Math.floor(clamp(random(), 0, 0.999999999) * (i + 1));
      [result[i], result[j]] = [result[j], result[i]];
    }
    return result;
  }
  function cardFor(state, wordId, direction) {
    if (!state.progress[wordId]) state.progress[wordId] = { heToAr: normalizeCard(), arToHe: normalizeCard() };
    const key = direction === "he-ar" ? "heToAr" : "arToHe";
    if (!state.progress[wordId][key]) state.progress[wordId][key] = normalizeCard();
    return state.progress[wordId][key];
  }
  function makeQuestionId(session) {
    return session.id + ":" + session.cycle + ":" + session.cursor + ":" + session.queue[session.cursor];
  }
  function startSession(rawState, words, direction, random = Math.random, scheduleFor = null, options = {}) {
    if (!DIRECTIONS.includes(direction)) throw new TypeError("Unsupported recall direction");
    const state = normalizeState(rawState), pool = uniqueWords(words);
    if (!pool.length) throw new Error("No valid vocabulary words");
    const mode = options.mode === "multiple-choice" ? "multiple-choice" : "recall";
    const limit = mode === "multiple-choice" ? Math.round(clamp(options.questionLimit ?? 10, 1, 200)) : 0;
    const prioritized = prioritizeCycle({ ...state, session: { direction } }, pool.map(word => word.id), random, scheduleFor);
    const queue = mode === "multiple-choice" ? prioritized.slice(0, Math.min(limit, prioritized.length)) : prioritized;
    if (!queue.length) throw new Error("No eligible vocabulary words");
    const id = "adaptive-" + Date.now().toString(36) + "-" + Math.floor(random() * 0x7fffffff).toString(36);
    const session = {
      id, direction, mode, questionLimit: mode === "multiple-choice" ? queue.length : 0, completed: false,
      queue, cursor: 0, cycle: 1, retryCounts: {}, answered: false, paused: false, questionId: "",
      attempts: 0, correct: 0, incorrect: 0, startedAt: Date.now(), results: [], wrongWordIds: [], lastResult: null
    };
    session.questionId = makeQuestionId(session);
    state.session = session;
    return state;
  }
  function currentQuestion(rawState, words) {
    const state = normalizeState(rawState), session = state.session;
    if (!session || session.cursor >= session.queue.length) return null;
    const wordId = session.queue[session.cursor], word = uniqueWords(words).find(item => item.id === wordId);
    if (!word) return null;
    return { word, wordId, direction: session.direction, mode: session.mode || "recall",
      questionId: session.questionId || makeQuestionId(session),
      position: session.cursor + 1, cycle: session.cycle, totalInCycle: session.queue.length,
      answered: session.answered, paused: session.paused };
  }
  function recordAttempt(state, word, correct, options = {}) {
    const session = state.session, now = Number(options.now) || Date.now();
    const random = typeof options.random === "function" ? options.random : Math.random;
    const card = cardFor(state, word.id, session.direction);
    card.attempts += 1; card.lastSeenAt = now; card.lastResult = correct ? "correct" : "incorrect";
    if (correct) {
      // Correctness and memory strength are separate signals. Do not lower
      // adaptive priority until the learner has submitted the FSRS self-rating.
      card.correct += 1;
    } else {
      card.incorrect += 1; card.failures += 1; card.consecutiveCorrect = 0; card.cooldownCycles = 0;
      card.priority = Math.min(100, card.priority + 2 + Math.min(card.failures, 3));
    }
    session.attempts += 1;
    if (correct) session.correct += 1; else session.incorrect += 1;
    const selectedWordId = typeof options.selectedWordId === "string" ? options.selectedWordId.slice(0, 120) : null;
    session.answered = true;
    session.lastResult = { wordId: word.id, correct, at: now, ratingSubmitted: false,
      retentionBand: null, retentionConfirmed: false,
      ...(selectedWordId ? { selectedWordId } : {}) };
    session.results.push({ questionId: session.questionId, wordId: word.id, correct, at: now,
      direction: session.direction, retentionBand: null, ...(selectedWordId ? { selectedWordId } : {}) });
    if (!correct && !session.wrongWordIds.includes(word.id) && session.wrongWordIds.length < 200) session.wrongWordIds.push(word.id);
    if (session.results.length > 10000) session.results.splice(0, session.results.length - 10000);
    let retryAfter = null;
    if (!correct && session.mode !== "multiple-choice") {
      const retries = Math.max(0, Number(session.retryCounts[word.id]) || 0);
      if (retries < state.policy.maxRetries) {
        const delay = randomIndex(random, state.policy.minDelay, state.policy.maxDelay);
        const available = session.queue.length - session.cursor - 1;
        if (available >= delay) {
          session.queue.splice(session.cursor + delay + 1, 0, word.id);
          session.retryCounts[word.id] = retries + 1;
          retryAfter = delay;
        }
      }
    }
    return { state, accepted: true, correct, word, retryAfter };
  }

  function submitAnswer(rawState, words, answer, options = {}) {
    const state = normalizeState(rawState), session = state.session;
    if (!session || session.mode !== "recall" || session.paused || session.answered ||
        !options.questionId || options.questionId !== session.questionId) return { state, accepted: false, reason: "duplicate-or-stale" };
    const word = uniqueWords(words).find(item => item.id === session.queue[session.cursor]);
    if (!word) return { state, accepted: false, reason: "word-unavailable" };
    return recordAttempt(state, word, gradeAnswer(word, session.direction, answer), options);
  }

  function submitChoiceAnswer(rawState, words, selectedWordId, options = {}) {
    const state = normalizeState(rawState), session = state.session;
    if (!session || session.mode !== "multiple-choice" || session.paused || session.answered ||
        !options.questionId || options.questionId !== session.questionId) return { state, accepted: false, reason: "duplicate-or-stale" };
    const pool = uniqueWords(words);
    const word = pool.find(item => item.id === session.queue[session.cursor]);
    if (!word) return { state, accepted: false, reason: "word-unavailable" };
    const choiceIds = [...new Set((Array.isArray(options.choiceIds) ? options.choiceIds : [])
      .filter(id => typeof id === "string" && pool.some(item => item.id === id)))];
    if (choiceIds.length !== 4 || !choiceIds.includes(word.id) || !choiceIds.includes(selectedWordId)) {
      return { state, accepted: false, reason: "invalid-choice" };
    }
    return recordAttempt(state, word, selectedWordId === word.id, { ...options, selectedWordId });
  }

  function setRetentionBand(rawState, retentionBand) {
    const state = normalizeState(rawState), session = state.session, result = session?.lastResult;
    if (!session || !session.answered || session.paused || !result ||
        result.ratingSubmitted || result.retentionConfirmed) {
      return { state, accepted: false, reason: "no-editable-answer" };
    }
    if (retentionBand !== null && retentionBand !== "" && !RETENTION_BANDS.includes(retentionBand)) {
      return { state, accepted: false, reason: "invalid-retention-band" };
    }
    const normalized = retentionBand ? normalizeRetentionBand(retentionBand) : null;
    result.retentionBand = normalized;
    result.retentionConfirmed = true;
    const row = session.results.find(item => item.questionId === session.questionId);
    if (row) row.retentionBand = normalized;
    return { state, accepted: true, retentionBand: normalized };
  }

  function applySelfRating(rawState, rating) {
    const state = normalizeState(rawState), session = state.session, result = session?.lastResult;
    if (!session || !session.answered || session.paused || !result ||
        !result.retentionConfirmed || result.ratingSubmitted) {
      return { state, accepted: false, reason: "missing-retention-confirmation-or-duplicate-rating" };
    }
    if (!["again", "hard", "good", "easy"].includes(rating) || (!result.correct && rating !== "again")) {
      return { state, accepted: false, reason: "invalid-rating" };
    }
    const card = cardFor(state, result.wordId, session.direction);
    if (result.correct) {
      if (rating === "again") {
        // A correct MCQ/typed response can still be a guess or an unstable
        // memory. Treat Again as a lapse for adaptive prioritization as well.
        card.failures += 1;
        card.consecutiveCorrect = 0;
        card.cooldownCycles = 0;
        card.priority = Math.min(100, card.priority + 2 + Math.min(card.failures, 3));
      } else {
        card.consecutiveCorrect += 1;
        const priorityReduction = rating === "easy" ? 2 : rating === "good" ? 1 : 0;
        card.priority = Math.max(0, card.priority - priorityReduction);
        card.cooldownCycles = rating === "easy"
          ? (card.consecutiveCorrect >= 5 ? 2 : card.consecutiveCorrect >= 3 ? 1 : 0)
          : rating === "good" && card.consecutiveCorrect >= 5 ? 1 : 0;
      }
    }
    result.rating = rating;
    result.ratingSubmitted = true;
    return { state, accepted: true };
  }

  function applyMultipleChoiceRating(rawState, rating) {
    const state = normalizeState(rawState);
    if (state.session?.mode !== "multiple-choice") {
      return { state, accepted: false, reason: "not-multiple-choice" };
    }
    return applySelfRating(state, rating);
  }

  function prioritizeCycle(state, ids, random, scheduleFor = null) {
    if (typeof scheduleFor === "function") {
      const now = Date.now();
      return shuffle(ids, random).sort((a, b) => {
        const da = Number(scheduleFor(a, state.session.direction)?.dueAt) || 0;
        const db = Number(scheduleFor(b, state.session.direction)?.dueAt) || 0;
        const rank = value => value > 0 && value <= now ? 0 : value === 0 ? 1 : 2;
        const priorityScore = id => {
          const card = cardFor(state, id, state.session.direction);
          return card.priority + Math.min(card.failures, 10) * 0.15 -
            Math.min(card.consecutiveCorrect, 5) * 0.2;
        };
        return rank(da) - rank(db) || da - db || priorityScore(b) - priorityScore(a);
      });
    }
    const eligible = [];
    for (const id of ids) {
      const card = cardFor(state, id, state.session.direction);
      if (card.cooldownCycles > 0) card.cooldownCycles -= 1;
      else eligible.push(id);
    }
    const pool = eligible.length ? eligible : ids;
    return shuffle(pool, random).sort((a, b) => {
      const ca = cardFor(state, a, state.session.direction), cb = cardFor(state, b, state.session.direction);
      const scoreA = ca.priority + Math.min(ca.failures, 10) * 0.15 - Math.min(ca.consecutiveCorrect, 5) * 0.2;
      const scoreB = cb.priority + Math.min(cb.failures, 10) * 0.15 - Math.min(cb.consecutiveCorrect, 5) * 0.2;
      return scoreB - scoreA;
    });
  }
  function advance(rawState, words, random = Math.random, scheduleFor = null) {
    const state = normalizeState(rawState), session = state.session;
    if (!session || !session.answered || session.paused ||
        !session.lastResult?.retentionConfirmed || !session.lastResult?.ratingSubmitted) {
      return { state, advanced: false };
    }
    session.cursor += 1;
    if (session.mode === "multiple-choice" && session.cursor >= session.queue.length) {
      session.completed = true;
      return { state, advanced: false, completed: true };
    }
    let newCycle = false;
    if (session.cursor >= session.queue.length) {
      const ids = uniqueWords(words).map(word => word.id);
      if (!ids.length) return { state, advanced: false };
      session.cycle += 1; session.queue = prioritizeCycle(state, ids, random, scheduleFor);
      session.cursor = 0; session.retryCounts = {}; newCycle = true;
    }
    session.answered = false; session.lastResult = null; session.questionId = makeQuestionId(session);
    return { state, advanced: true, newCycle };
  }
  function setPaused(rawState, paused) {
    const state = normalizeState(rawState);
    if (state.session) state.session.paused = Boolean(paused);
    return state;
  }
  function endSession(rawState) {
    const state = normalizeState(rawState); state.session = null; return state;
  }
  function getAnalytics(rawState, words, sessions = []) {
    const state = normalizeState(rawState);
    const pool = uniqueWords(words);
    const directions = DIRECTIONS.map(direction => {
      const key = direction === "he-ar" ? "heToAr" : "arToHe";
      let attempts = 0, correct = 0, incorrect = 0, practiced = 0;
      const priorityWords = [];
      for (const word of pool) {
        const card = normalizeCard(state.progress[word.id]?.[key]);
        attempts += card.attempts;
        correct += card.correct;
        incorrect += card.incorrect;
        if (card.attempts > 0) practiced += 1;
        if (card.attempts > 0 && (card.priority > 0 || card.failures > 0 || card.incorrect > 0)) {
          priorityWords.push({
            wordId: word.id, he: word.he, ar: word.ar,
            attempts: card.attempts, correct: card.correct, incorrect: card.incorrect,
            accuracy: card.attempts ? Math.round(card.correct / card.attempts * 100) : 0,
            priority: card.priority, failures: card.failures,
            consecutiveCorrect: card.consecutiveCorrect, lastSeenAt: card.lastSeenAt
          });
        }
      }
      priorityWords.sort((a, b) =>
        (b.priority + Math.min(b.failures, 10) * 0.15 - Math.min(b.consecutiveCorrect, 5) * 0.2) -
        (a.priority + Math.min(a.failures, 10) * 0.15 - Math.min(a.consecutiveCorrect, 5) * 0.2) ||
        a.accuracy - b.accuracy || b.attempts - a.attempts
      );
      return {
        direction, attempts, correct, incorrect, practiced,
        accuracy: attempts ? Math.round(correct / attempts * 100) : 0,
        priorityWords
      };
    });
    const adaptiveSessions = (Array.isArray(sessions) ? sessions : []).filter(session =>
      session && (session.settings?.source === "adaptive" || String(session.id || "").startsWith("adaptive-"))
    ).map(session => {
      const mode = String(session.settings?.mode || "");
      const direction = mode === "adaptive-he-ar" ? "he-ar" :
        mode === "adaptive-ar-he" ? "ar-he" : null;
      const total = Math.max(0, Number(session.total) || 0);
      const correct = Math.max(0, Number(session.correct) || 0);
      return {
        id: String(session.id || ""),
        title: String(session.title || "التدريب التكيفي"),
        direction,
        startedAt: Math.max(0, Number(session.startedAt) || 0),
        finishedAt: Math.max(0, Number(session.finishedAt) || 0),
        total, correct,
        incorrect: Math.max(0, Number(session.incorrect) || total - correct),
        accuracy: total ? Math.round(correct / total * 100) : Math.max(0, Math.min(100, Number(session.accuracy) || 0))
      };
    }).sort((a, b) => a.finishedAt - b.finishedAt);
    return { directions, sessions: adaptiveSessions };
  }

  function getCard(rawState, wordId, direction) {
    const state = normalizeState(rawState), record = state.progress[wordId];
    return normalizeCard(record?.[direction === "he-ar" ? "heToAr" : "arToHe"]);
  }
  return { VERSION, DIRECTIONS, RETENTION_BANDS, DEFAULT_POLICY, normalizeText, aliases, uniqueWords, gradeAnswer,
    createState, normalizeState, migrateWordIds, startSession, currentQuestion, submitAnswer, submitChoiceAnswer,
    setRetentionBand, applySelfRating, applyMultipleChoiceRating, advance,
    setPaused, endSession, getCard, getAnalytics };
});
