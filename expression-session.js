"use strict";

const MODES = Object.freeze(["paragraph", "whole"]);

async function createExpressionSession(options = {}) {
  const [model, engine] = await Promise.all([
    options.model ? Promise.resolve(options.model) : import("./expression-model.mjs"),
    options.engine ? Promise.resolve(options.engine) : import("./expression-engine.mjs")
  ]);
  const validated = model.validateExpression(options.expression);
  if (!validated.ok) throw new TypeError("Expression session requires a valid expression.");
  const expression = validated.value;
  const initialMode = options.mode ?? "paragraph";
  if (!MODES.includes(initialMode)) throw new TypeError("Mode must be 'paragraph' or 'whole'.");

  let mode = initialMode;
  let selectedParagraphId = expression.paragraphOrder[0];
  let answers = Object.create(null);
  let hintStates = Object.create(null);
  let hintsByParagraph = Object.create(null);
  const persistedCompletionIds = new Set(Object.keys(expression.progressByParagraphId)
    .filter(id => expression.progressByParagraphId[id].status === "memorized" &&
      expression.progressByParagraphId[id].contentRevision === expression.paragraphsById[id].contentRevision));

  function resetTemporaryState(nextMode) {
    if (!MODES.includes(nextMode)) throw new TypeError("Mode must be 'paragraph' or 'whole'.");
    mode = nextMode;
    selectedParagraphId = expression.paragraphOrder[0];
    answers = Object.create(null);
    hintStates = Object.create(null);
    hintsByParagraph = Object.create(null);
  }

  for (const paragraphId of expression.paragraphOrder) {
    answers[paragraphId] = "";
    hintStates[paragraphId] = { used: 0, revealedTokenIndices: [] };
    hintsByParagraph[paragraphId] = Object.create(null);
  }
  answers.whole = "";

  function answerForCurrentMode(paragraphId = selectedParagraphId) {
    return mode === "whole" ? answers.whole : (answers[paragraphId] ?? "");
  }

  function compareCurrent() {
    if (mode === "whole") return engine.compareWholeExpression(expression, answers.whole);
    const paragraph = expression.paragraphsById[selectedParagraphId];
    return engine.compareParagraph(paragraph.sourceText, answers[selectedParagraphId] ?? "");
  }

  function findPendingCompletions(comparison = compareCurrent()) {
    if (mode === "paragraph") {
      return comparison.complete && !persistedCompletionIds.has(selectedParagraphId) ? [selectedParagraphId] : [];
    }
    if (!comparison.complete) return [];
    return expression.paragraphOrder.filter(id => !persistedCompletionIds.has(id));
  }

  function snapshot() {
    const comparison = compareCurrent();
    const copiedHints = {};
    const copiedStates = {};
    for (const id of expression.paragraphOrder) {
      copiedHints[id] = { ...hintsByParagraph[id] };
      copiedStates[id] = { used: hintStates[id].used, revealedTokenIndices: [...hintStates[id].revealedTokenIndices] };
    }
    return {
      mode,
      expressionId: expression.id,
      paragraphOrder: [...expression.paragraphOrder],
      selectedParagraphId,
      answer: answerForCurrentMode(),
      comparison,
      hintsByParagraph: copiedHints,
      hintStates: copiedStates,
      pendingCompletions: findPendingCompletions(comparison),
      complete: comparison.complete === true
    };
  }

  function updateAnswer(value) {
    if (typeof value !== "string") throw new TypeError("Answer must be a string.");
    if (mode === "whole") answers.whole = value;
    else answers[selectedParagraphId] = value;
    const comparison = compareCurrent();
    return { comparison, pendingCompletions: findPendingCompletions(comparison), snapshot: snapshot() };
  }

  function selectParagraph(paragraphId) {
    if (mode !== "paragraph") return { ok: false, reason: "wrong-mode", snapshot: snapshot() };
    if (!Object.hasOwn(expression.paragraphsById, paragraphId)) return { ok: false, reason: "unknown-paragraph", snapshot: snapshot() };
    selectedParagraphId = paragraphId;
    return { ok: true, snapshot: snapshot() };
  }

  function navigateParagraph(offset) {
    if (mode !== "paragraph" || !Number.isInteger(offset)) return { ok: false, reason: "wrong-mode", snapshot: snapshot() };
    const index = expression.paragraphOrder.indexOf(selectedParagraphId);
    const next = Math.max(0, Math.min(expression.paragraphOrder.length - 1, index + offset));
    return selectParagraph(expression.paragraphOrder[next]);
  }

  function requestHint(paragraphId = selectedParagraphId) {
    if (!Object.hasOwn(expression.paragraphsById, paragraphId)) {
      return { available: false, reason: "unknown-paragraph", state: null };
    }
    const paragraph = expression.paragraphsById[paragraphId];
    const targetTokens = engine.tokenize(paragraph.sourceText);
    let answerTokens;
    if (mode === "paragraph") {
      if (paragraphId !== selectedParagraphId) return { available: false, reason: "paragraph-not-selected", state: { ...hintStates[paragraphId] } };
      answerTokens = engine.tokenize(answers[paragraphId] ?? "");
    } else {
      const globalOffset = expression.paragraphOrder.slice(0, expression.paragraphOrder.indexOf(paragraphId))
        .reduce((count, id) => count + engine.tokenize(expression.paragraphsById[id].sourceText).length, 0);
      answerTokens = engine.tokenize(answers.whole).slice(globalOffset, globalOffset + targetTokens.length);
    }
    const selected = engine.selectHint(targetTokens, answerTokens, hintStates[paragraphId]);
    if (selected.available) {
      hintStates[paragraphId] = selected.state;
      hintsByParagraph[paragraphId][selected.tokenIndex] = selected.revealedToken;
    }
    return { ...selected, hintsByParagraph: { ...hintsByParagraph[paragraphId] } };
  }

  function markCompletionsPersisted(paragraphIds) {
    if (!Array.isArray(paragraphIds)) throw new TypeError("paragraphIds must be an array.");
    for (const id of paragraphIds) {
      if (expression.paragraphOrder.includes(id)) persistedCompletionIds.add(id);
    }
    return snapshot();
  }

  function startAttempt(nextMode = mode) {
    resetTemporaryState(nextMode);
    for (const paragraphId of expression.paragraphOrder) {
      answers[paragraphId] = "";
      hintStates[paragraphId] = { used: 0, revealedTokenIndices: [] };
      hintsByParagraph[paragraphId] = Object.create(null);
    }
    answers.whole = "";
    return snapshot();
  }

  return {
    updateAnswer,
    selectParagraph,
    navigateParagraph,
    requestHint,
    markCompletionsPersisted,
    startAttempt,
    getSnapshot: snapshot
  };
}

const api = { createExpressionSession, MODES };
if (typeof module !== "undefined" && module.exports) module.exports = api;
if (typeof globalThis !== "undefined") globalThis.MilaExpressionSession = api;
