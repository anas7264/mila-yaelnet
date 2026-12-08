(function attachQuizEngine(root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.VocabularyQuizEngine = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function createQuizEngine() {
  "use strict";

  const clamp = (n, min, max) => Math.max(min, Math.min(max, n));

  function normalizeText(value) {
    return String(value ?? "")
      .normalize("NFC")
      .toLocaleLowerCase()
      .replace(/[\u0591-\u05C7]/g, "")
      .replace(/[\u064B-\u065F\u0670\u0640]/g, "")
      .replace(/[.,،؛:!?؟()[\]{}"'«»/|\\_–—-]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function aliases(word, field = "ar") {
    return String(word?.[field] ?? "")
      .split(/[\/|،;؛]+/g)
      .map(normalizeText)
      .filter(Boolean);
  }

  function haveMeaningConflict(a, b) {
    if (!a || !b || a.id === b.id) return false;
    if (a.conceptGroup && b.conceptGroup && a.conceptGroup === b.conceptGroup) return true;
    const aa = aliases(a);
    const bb = aliases(b);
    return aa.some((item) => bb.includes(item));
  }

  function shuffle(items, random = Math.random) {
    const result = [...items];
    for (let i = result.length - 1; i > 0; i -= 1) {
      const sample = Number(random());
      const j = Math.floor(clamp(Number.isFinite(sample) ? sample : 0, 0, 0.999999999) * (i + 1));
      [result[i], result[j]] = [result[j], result[i]];
    }
    return result;
  }

  function uniqueWords(words) {
    const seen = new Set();
    return (Array.isArray(words) ? words : []).filter((word) => {
      if (!word || typeof word.id !== "string" || !word.id || seen.has(word.id)) return false;
      if (!String(word.he ?? "").trim() || !String(word.ar ?? "").trim()) return false;
      seen.add(word.id);
      return true;
    });
  }

  function answerWordCount(value) {
    const normalized = normalizeText(value);
    return normalized ? normalized.split(/\\s+/u).filter(Boolean).length : 0;
  }

  function buildQuestion(target, pool, options = {}) {
    if (!target?.id || !String(target.he ?? "").trim() || !String(target.ar ?? "").trim()) return null;
    const random = typeof options.random === "function" ? options.random : Math.random;
    const mode = options.mode === "ar-he" ? "ar-he" : "he-ar";
    const words = uniqueWords(pool);
    const scopedWords = Array.isArray(options.scopeWords) ? uniqueWords(options.scopeWords) : words;
    const choiceField = mode === "ar-he" ? "he" : "ar";
    const promptField = mode === "ar-he" ? "ar" : "he";
    const correctText = String(target[choiceField] ?? "").trim();
    const correctKey = normalizeText(correctText);
    const expectedWordCount = answerWordCount(correctText);
    if (!correctKey || !expectedWordCount) return null;

    const usedTexts = new Set([correctKey]);
    const selected = [];
    const isValidDistractor = candidate => {
      const text = String(candidate?.[choiceField] ?? "").trim();
      const key = normalizeText(text);
      return candidate?.id !== target.id &&
        Boolean(key) &&
        answerWordCount(text) === expectedWordCount &&
        !usedTexts.has(key) &&
        !haveMeaningConflict(target, candidate) &&
        selected.every(item => !haveMeaningConflict(item, candidate));
    };
    const addFrom = candidates => {
      for (const candidate of shuffle(candidates, random)) {
        if (!isValidDistractor(candidate)) continue;
        selected.push(candidate);
        usedTexts.add(normalizeText(candidate[choiceField]));
        if (selected.length === 3) break;
      }
    };

    // The active stage/deck is always preferred. Broader vocabulary is used
    // only when that scoped pool cannot supply three distinct valid distractors.
    addFrom(scopedWords);
    const usedBroaderFallback = selected.length < 3;
    if (usedBroaderFallback) addFrom(words);
    if (selected.length !== 3) return null;

    const choices = shuffle(
      [target, ...selected].map(word => ({ wordId: word.id, text: String(word[choiceField]).trim() })),
      random
    );
    return {
      id: `q-${target.id}-${Math.floor(random() * 0x7fffffff).toString(36)}`,
      targetWordId: target.id,
      correctWordId: target.id,
      mode,
      prompt: String(target[promptField]).trim(),
      choices,
      warnings: usedBroaderFallback
        ? ["كان نطاق المرحلة أصغر من أن يوفر ثلاثة مشتتات صالحة؛ أُكملت الخيارات من بنك المفردات الأوسع."]
        : []
    };
  }

  function buildSession(sourceWords, config = {}) {
    const source = uniqueWords(sourceWords);
    const targets = uniqueWords(config.targetWords || source);
    const pool = uniqueWords(config.distractorPool || source);
    const scopeSource = Array.isArray(config.scopeWords) ? config.scopeWords : (config.targetWords || source);
    const scopeWords = uniqueWords(scopeSource);
    const random = typeof config.random === "function" ? config.random : Math.random;
    const count = config.count === "all" ? targets.length : clamp(Number(config.count) || 10, 1, 200);
    const ordered = config.shuffle === false ? [...targets] : shuffle(targets, random);
    const selected = config.noRepeat === false
      ? Array.from({ length: count }, (_, i) => ordered[i % Math.max(1, ordered.length)]).filter(Boolean)
      : ordered.slice(0, count);
    const questions = [];
    const warnings = [];
    const optionCount = 4;
    for (const target of selected) {
      const question = buildQuestion(target, pool, { ...config, scopeWords, optionCount, random });
      if (question) {
        questions.push(question);
        warnings.push(...question.warnings);
      } else {
        warnings.push(`تعذر إنشاء سؤال بأربعة خيارات غير ملتبسة للكلمة: ${target.he}`);
      }
    }
    return {
      id: `session-${Date.now().toString(36)}-${Math.floor(random() * 1e9).toString(36)}`,
      questions,
      sourceCount: targets.length,
      poolCount: pool.length,
      scopeCount: scopeWords?.length ?? pool.length,
      skippedCount: selected.length - questions.length,
      warnings: [...new Set(warnings)],
      settings: {
        mode: config.mode === "ar-he" ? "ar-he" : "he-ar",
        count: config.count ?? 10,
        optionCount,
        difficulty: config.difficulty || "medium",
        shuffle: config.shuffle !== false,
        noRepeat: config.noRepeat !== false
      }
    };
  }

  function filterWords(words, progress = {}, filters = {}) {
    const now = Number.isFinite(filters.now) ? filters.now : Date.now();
    const stageIds = Array.isArray(filters.stageIds) ? new Set(filters.stageIds) : null;
    const query = normalizeText(filters.search || "");
    const mistakes = Array.isArray(progress.mistakes) ? progress.mistakes : [];
    const mistakeIds = new Set(mistakes.map((m) => m?.termId || m?.targetWordId || m?.wordId).filter(Boolean));
    return uniqueWords(words).filter((word) => {
      const p = progress[word.id] || {};
      if (filters.stageId && word.stageId !== filters.stageId) return false;
      if (stageIds && !stageIds.has(word.stageId) && !(filters.includeExtras && word.source === "extra")) return false;
      if (filters.source === "extra" && word.source !== "extra") return false;
      if (filters.source === "stage" && word.source === "extra") return false;
      if (filters.favoritesOnly && !p.favorite) return false;
      if (filters.learnedOnly && !p.mastered) return false;
      if (filters.newOnly && (Number(p.attempts) || 0) > 0) return false;
      if (filters.dueOnly) {
        const directionalCards = p.fsrs && typeof p.fsrs === "object" ? Object.values(p.fsrs) : [];
        const hasDueCard = directionalCards.some((entry) => {
          const dueTimestamp = Date.parse(entry?.card?.dueAt);
          return Number.isFinite(dueTimestamp) && dueTimestamp <= now;
        });
        if (!hasDueCard) return false;
      }
      if (filters.weakOnly) {
        const attempts = Number(p.attempts) || 0;
        const rate = attempts ? (Number(p.correct) || 0) / attempts : 1;
        if (!attempts || rate >= 0.7) return false;
      }
      if (filters.mistakesOnly && !(Number(p.mistakes) > 0 || mistakeIds.has(word.id))) return false;
      if (query && !normalizeText(word.he).includes(query) && !normalizeText(word.ar).includes(query)) return false;
      return true;
    });
  }

  function checkTypedAnswer(word, input, mode = "he-ar") {
    const expectedRaw = mode === "ar-he" ? word?.he : word?.ar;
    const alternatives = String(expectedRaw ?? "").split(/[\/|،;؛]+/g).map(normalizeText).filter(Boolean);
    const actual = normalizeText(input);
    return {
      correct: Boolean(actual) && alternatives.includes(actual),
      expected: String(expectedRaw ?? ""),
      normalized: actual
    };
  }

  function gradeAnswer(question, selectedWordId) {
    const valid = question?.choices?.some((choice) => choice.wordId === selectedWordId);
    return {
      correct: Boolean(valid && selectedWordId === question.correctWordId),
      targetWordId: question?.targetWordId ?? null,
      correctWordId: question?.correctWordId ?? null,
      selectedWordId: valid ? selectedWordId : null
    };
  }

  function summarizeSession(results = []) {
    const list = Array.isArray(results) ? results : [];
    const correct = list.filter((item) => item?.correct).length;
    const incorrect = list.length - correct;
    return {
      total: list.length,
      correct,
      incorrect,
      accuracy: list.length ? Math.round((correct / list.length) * 100) : 0,
      wrongWordIds: [...new Set(list.filter((item) => !item?.correct).map((item) => item.targetWordId).filter(Boolean))]
    };
  }

  return {
    normalizeText,
    haveMeaningConflict,
    shuffle,
    buildQuestion,
    buildSession,
    filterWords,
    checkTypedAnswer,
    gradeAnswer,
    summarizeSession
  };
});
