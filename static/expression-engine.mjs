export const MAX_HINTS_PER_ATTEMPT = 5;

function sourceValue(token) {
  if (typeof token === "string") return token;
  if (!token || typeof token !== "object") return "";
  if (typeof token.value === "string") return token.value;
  if (typeof token.surface === "string") return token.surface;
  return "";
}

function canonicalToken(value) {
  return value.normalize("NFC").replace(/\p{P}/gu, "");
}

export function tokenize(text) {
  if (typeof text !== "string") throw new TypeError("Text to tokenize must be a string.");
  const tokens = [];
  const matcher = /\S+/gu;
  let match;
  while ((match = matcher.exec(text)) !== null) {
    const surface = match[0];
    const value = canonicalToken(surface);
    if (value.length === 0) continue;
    tokens.push({ index: tokens.length, value, surface, start: match.index, end: match.index + surface.length });
  }
  return tokens;
}

export function compareTokens(targetTokens, answerTokens) {
  if (!Array.isArray(targetTokens) || !Array.isArray(answerTokens)) throw new TypeError("Target and answer tokens must be arrays.");
  const target = targetTokens.map(sourceValue).map(canonicalToken);
  const answer = answerTokens.map(sourceValue).map(canonicalToken);
  const results = [];
  const positionalCount = Math.max(target.length, answer.length);
  for (let index = 0; index < positionalCount; index++) {
    if (index >= target.length) {
      results.push({ index, targetIndex: null, answerIndex: index, status: "extra", answer: answer[index] });
    } else if (index >= answer.length) {
      results.push({ index, targetIndex: index, answerIndex: null, status: "missing" });
    } else {
      results.push({ index, targetIndex: index, answerIndex: index, status: target[index] === answer[index] ? "correct" : "incorrect", answer: answer[index] });
    }
  }
  return {
    complete: target.length > 0 && target.length === answer.length && results.every(item => item.status === "correct"),
    results,
    targetTokenCount: target.length,
    answerTokenCount: answer.length
  };
}

export function isParagraphComplete(comparison) {
  return Boolean(comparison && comparison.targetTokenCount > 0 &&
    comparison.targetTokenCount === comparison.answerTokenCount &&
    Array.isArray(comparison.results) && comparison.results.length === comparison.targetTokenCount &&
    comparison.results.every(item => item.status === "correct"));
}

export function compareParagraph(targetText, answerText) {
  const comparison = compareTokens(tokenize(targetText), tokenize(answerText));
  return { ...comparison, complete: isParagraphComplete(comparison) };
}

function normalizedHintState(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const used = input.used;
  const indices = input.revealedTokenIndices;
  if (!Number.isInteger(used) || used < 0 || used > MAX_HINTS_PER_ATTEMPT || !Array.isArray(indices)) return null;
  if (indices.some(index => !Number.isInteger(index) || index < 0) || new Set(indices).size !== indices.length) return null;
  if (used !== indices.length) return null;
  return { used, revealedTokenIndices: [...indices] };
}

function unavailableHint(reason, state) {
  return { available: false, reason, state: state ? { used: state.used, revealedTokenIndices: [...state.revealedTokenIndices] } : null };
}

export function selectHint(targetTokens, answerTokens, hintState = { used: 0, revealedTokenIndices: [] }) {
  if (!Array.isArray(targetTokens) || !Array.isArray(answerTokens)) return unavailableHint("invalid-tokens", normalizedHintState(hintState));
  const state = normalizedHintState(hintState);
  if (!state) return unavailableHint("invalid-state", null);
  if (state.used >= MAX_HINTS_PER_ATTEMPT) return unavailableHint("hint-limit-reached", state);
  const comparison = compareTokens(targetTokens, answerTokens);
  const revealed = new Set(state.revealedTokenIndices);
  const candidate = comparison.results.find(item => item.targetIndex !== null && item.status !== "correct" && !revealed.has(item.targetIndex));
  if (!candidate) return unavailableHint("no-unrevealed-target", state);
  const tokenIndex = candidate.targetIndex;
  const revealedToken = sourceValue(targetTokens[tokenIndex]);
  const nextState = { used: state.used + 1, revealedTokenIndices: [...state.revealedTokenIndices, tokenIndex] };
  return { available: true, tokenIndex, revealedToken, state: nextState };
}

export function flattenParagraphTokens(expression) {
  if (!expression || !expression.paragraphsById || !Array.isArray(expression.paragraphOrder)) {
    throw new TypeError("Expression requires paragraphsById and paragraphOrder.");
  }
  const flattened = [];
  for (const paragraphId of expression.paragraphOrder) {
    const paragraph = expression.paragraphsById[paragraphId];
    if (!paragraph || typeof paragraph.sourceText !== "string") throw new TypeError(`Missing paragraph: ${String(paragraphId)}`);
    const tokens = tokenize(paragraph.sourceText);
    for (const token of tokens) {
      flattened.push({ ...token, globalTokenIndex: flattened.length, paragraphId, paragraphTokenIndex: token.index });
    }
  }
  return flattened;
}

export function compareWholeExpression(expression, answerText) {
  const targets = flattenParagraphTokens(expression);
  const answers = tokenize(answerText);
  const positional = compareTokens(targets, answers);
  const lastParagraphId = expression.paragraphOrder.at(-1) ?? null;
  const lastParagraphTokenCount = lastParagraphId === null ? 0 : tokenize(expression.paragraphsById[lastParagraphId].sourceText).length;
  const results = positional.results.map(item => {
    if (item.targetIndex !== null) {
      const target = targets[item.targetIndex];
      return { ...item, paragraphId: target.paragraphId, paragraphTokenIndex: target.paragraphTokenIndex };
    }
    const trailingIndex = lastParagraphId === null ? null : lastParagraphTokenCount + item.answerIndex - targets.length;
    return { ...item, paragraphId: lastParagraphId, paragraphTokenIndex: trailingIndex };
  });
  const paragraphResults = {};
  for (const paragraphId of expression.paragraphOrder) {
    paragraphResults[paragraphId] = {
      complete: false,
      results: [],
      targetTokenCount: 0,
      answerTokenCount: 0
    };
  }
  for (const token of targets) paragraphResults[token.paragraphId].targetTokenCount++;
  for (const item of results) {
    if (item.paragraphId !== null && paragraphResults[item.paragraphId]) paragraphResults[item.paragraphId].results.push(item);
  }
  for (const paragraphId of expression.paragraphOrder) {
    const local = paragraphResults[paragraphId];
    local.answerTokenCount = local.results.filter(item => item.answerIndex !== null).length;
    local.complete = local.targetTokenCount > 0 && local.answerTokenCount === local.targetTokenCount &&
      local.results.length === local.targetTokenCount && local.results.every(item => item.status === "correct");
  }
  const complete = expression.paragraphOrder.length > 0 &&
    expression.paragraphOrder.every(id => paragraphResults[id]?.complete === true) &&
    results.length === targets.length && results.every(item => item.status === "correct");
  return {
    complete,
    results,
    paragraphResults,
    targetTokenCount: targets.length,
    answerTokenCount: answers.length
  };
}

export function isWholeExpressionComplete(comparison) {
  return Boolean(comparison?.complete === true && comparison.paragraphResults &&
    Object.keys(comparison.paragraphResults).length > 0 &&
    Object.values(comparison.paragraphResults).every(item => item.complete === true));
}
