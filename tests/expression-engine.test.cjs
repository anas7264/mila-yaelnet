"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const engine = import("../static/expression-engine.mjs");
const IDS = [
  "30000000-0000-4000-8000-000000000001",
  "30000000-0000-4000-8000-000000000002",
  "30000000-0000-4000-8000-000000000003"
];

const word = value => ({ index: 0, value, surface: value, start: 0, end: value.length });
const state = (used = 0, revealedTokenIndices = []) => ({ used, revealedTokenIndices });

test("tokenize preserves original surface and ignores Unicode punctuation", async () => {
  const { tokenize } = await engine;
  const input = "  שלום، עוֹלָם!\tסוף.  ";
  const tokens = tokenize(input);
  assert.deepEqual(tokens.map(item => item.value), ["שלום", "עוֹלָם", "סוף"]);
  assert.deepEqual(tokens.map(item => item.surface), ["שלום،", "עוֹלָם!", "סוף."]);
  assert.equal(input, "  שלום، עוֹלָם!\tסוף.  ");
});

test("NFC equivalence is accepted without lowercasing or removing Hebrew marks", async () => {
  const { compareParagraph, tokenize } = await engine;
  assert.equal(compareParagraph("café", "cafe\u0301").complete, true);
  assert.equal(compareParagraph("שלום", "שלומ").complete, false);
  assert.equal(compareParagraph("שָׁ", "ש").complete, false);
  assert.equal(compareParagraph("ש\u05B4\u05B0", "ש\u05B0\u05B4").complete, true);
  assert.equal(tokenize("שָׁ")[0].value, "שָׁ");
  assert.equal(compareParagraph("ABC", "abc").complete, false);
});

test("Hebrew final letters remain distinct at their exact positions", async () => {
  const { compareParagraph } = await engine;
  const result = compareParagraph("א ב ג מ ן", "א ב ג ם נ");
  assert.deepEqual(result.results.map(item => item.status), ["correct", "correct", "correct", "incorrect", "incorrect"]);
});

test("whitespace and punctuation variations do not prevent a positional match", async () => {
  const { compareParagraph } = await engine;
  assert.equal(compareParagraph("שלום, עולם!", "שלום   עולם").complete, true);
  assert.equal(compareParagraph("צה״ל", "צה\"ל").complete, true);
});

test("incorrect first, middle, and last words are all evaluated independently", async () => {
  const { compareParagraph } = await engine;
  const result = compareParagraph("אחד שני שלישי רביעי", "טעות שני שונה טעות");
  assert.deepEqual(result.results.map(item => item.status), ["incorrect", "correct", "incorrect", "incorrect"]);
  assert.equal(result.results.length, 4);
});

test("missing and extra words are reported and prevent paragraph completion", async () => {
  const { compareParagraph, isParagraphComplete } = await engine;
  const missing = compareParagraph("אחד שני שלישי", "אחד שלישי");
  assert.deepEqual(missing.results.map(item => item.status), ["correct", "incorrect", "missing"]);
  assert.equal(isParagraphComplete(missing), false);

  const extra = compareParagraph("אחד שני", "אחד שני נוסף");
  assert.deepEqual(extra.results.map(item => item.status), ["correct", "correct", "extra"]);
  assert.equal(extra.complete, false);
});

test("incorrect comparison results do not disclose the expected target word", async () => {
  const { compareParagraph } = await engine;
  const result = compareParagraph("secret שלום", "wrong שלום");
  const incorrect = result.results[0];
  for (const key of ["target", "targetToken", "expected", "value", "surface"]) {
    assert.equal(Object.hasOwn(incorrect, key), false);
  }
  assert.equal(JSON.stringify(incorrect).includes("secret"), false);
});

test("hints select the next incorrect target position once without mutating answer state", async () => {
  const { tokenize, selectHint } = await engine;
  const targets = tokenize("אחד שני שלישי");
  const answers = tokenize("אחד טעות");
  const before = state(0, []);
  const first = selectHint(targets, answers, before);
  assert.equal(first.available, true);
  assert.equal(first.tokenIndex, 1);
  assert.equal(first.revealedToken, "שני");
  assert.equal(before.used, 0);
  assert.equal(first.state.used, 1);
  assert.equal(Object.hasOwn(answers[1], "hint"), false);

  const second = selectHint(targets, answers, first.state);
  assert.equal(second.tokenIndex, 2);
  assert.notEqual(second.tokenIndex, first.tokenIndex);
});

test("five successful hints are allowed and a sixth unavailable request consumes nothing", async () => {
  const { tokenize, selectHint } = await engine;
  const targets = tokenize("א ב ג ד ה ו");
  let hintState = state();
  for (let i = 0; i < 5; i++) {
    const result = selectHint(targets, [], hintState);
    assert.equal(result.available, true);
    assert.equal(result.tokenIndex, i);
    assert.equal(result.state.used, i + 1);
    hintState = result.state;
  }
  const sixth = selectHint(targets, [], hintState);
  assert.equal(sixth.available, false);
  assert.equal(sixth.state.used, 5);
  assert.deepEqual(sixth.state.revealedTokenIndices, [0, 1, 2, 3, 4]);
});

test("unavailable hints do not consume allowance and counters remain independent per paragraph", async () => {
  const { tokenize, selectHint } = await engine;
  const completed = selectHint(tokenize("אחד שני"), tokenize("אחד שני"), state());
  assert.equal(completed.available, false);
  assert.equal(completed.state.used, 0);

  const firstParagraph = selectHint(tokenize("אחד שני"), [], state());
  const secondParagraph = selectHint(tokenize("שלישי רביעי"), [], state());
  assert.equal(firstParagraph.state.used, 1);
  assert.equal(secondParagraph.state.used, 1);
  assert.deepEqual(firstParagraph.state.revealedTokenIndices, [0]);
  assert.deepEqual(secondParagraph.state.revealedTokenIndices, [0]);
});

test("whole-expression comparison maps every positional result to ordered paragraph IDs", async () => {
  const { compareWholeExpression, flattenParagraphTokens, isWholeExpressionComplete } = await engine;
  const expression = {
    paragraphsById: {
      [IDS[0]]: { id: IDS[0], sourceText: "אחד שני" },
      [IDS[1]]: { id: IDS[1], sourceText: "שלישי רביעי" }
    },
    paragraphOrder: [IDS[1], IDS[0]]
  };
  const flat = flattenParagraphTokens(expression);
  assert.deepEqual(flat.map(item => item.paragraphId), [IDS[1], IDS[1], IDS[0], IDS[0]]);
  assert.deepEqual(flat.map(item => item.paragraphTokenIndex), [0, 1, 0, 1]);

  const result = compareWholeExpression(expression, "שלישי טעות אחד שני");
  assert.deepEqual(result.results.map(item => [item.paragraphId, item.paragraphTokenIndex, item.status]), [
    [IDS[1], 0, "correct"], [IDS[1], 1, "incorrect"],
    [IDS[0], 0, "correct"], [IDS[0], 1, "correct"]
  ]);
  assert.equal(result.paragraphResults[IDS[1]].complete, false);
  assert.equal(result.paragraphResults[IDS[0]].complete, true);
  assert.equal(result.complete, false);
  assert.equal(isWholeExpressionComplete(result), false);
});

test("whole-expression completion requires every paragraph and no extra words", async () => {
  const { compareWholeExpression, isWholeExpressionComplete } = await engine;
  const expression = {
    paragraphsById: {
      [IDS[0]]: { id: IDS[0], sourceText: "אחד שני" },
      [IDS[1]]: { id: IDS[1], sourceText: "שלישי" }
    },
    paragraphOrder: [IDS[0], IDS[1]]
  };
  const exact = compareWholeExpression(expression, "אחד שני שלישי");
  assert.equal(isWholeExpressionComplete(exact), true);
  assert.equal(exact.paragraphResults[IDS[0]].complete, true);
  assert.equal(exact.paragraphResults[IDS[1]].complete, true);

  const extra = compareWholeExpression(expression, "אחד שני שלישי נוסף");
  assert.equal(isWholeExpressionComplete(extra), false);
  assert.equal(extra.results.at(-1).status, "extra");
});
