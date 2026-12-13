"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createExpressionSession } = require("../static/expression-session.js");

const NOW = "2026-12-10T12:00:00.000Z";
const EXPRESSION_ID = "54000000-0000-4000-8000-000000000001";
const PARAGRAPH_IDS = [
  "54000000-0000-4000-8000-000000000002",
  "54000000-0000-4000-8000-000000000003",
  "54000000-0000-4000-8000-000000000004"
];

async function makeExpression(texts = ["INTRO_ONLY ראשית", "MIDDLE_ONLY שתי מילים", "FINAL_ONLY סוף"]) {
  const [{ createExpression }, { parsePastedText }] = await Promise.all([
    import("../static/expression-model.mjs"),
    import("../static/expression-parser.mjs")
  ]);
  let index = 0;
  const parsed = parsePastedText(texts.join("\n"), { createId: () => PARAGRAPH_IDS[index++], now: NOW });
  assert.equal(parsed.ok, true);
  return createExpression({ id: EXPRESSION_ID, paragraphs: parsed.paragraphs, now: NOW });
}

test("paragraph mode evaluates every word independently and keeps temporary answers in memory", async () => {
  const expression = await makeExpression();
  const session = await createExpressionSession({ expression, mode: "paragraph" });
  const result = session.updateAnswer("wrong ראשית");
  assert.deepEqual(result.comparison.results.map(item => item.status), ["incorrect", "correct"]);
  assert.equal(session.getSnapshot().answer, "wrong ראשית");
  assert.equal(result.pendingCompletions.length, 0);
  assert.equal(session.getSnapshot().paragraphOrder.includes(PARAGRAPH_IDS[0]), true);
});

test("paragraph navigation retains answers only during the current attempt", async () => {
  const expression = await makeExpression();
  const session = await createExpressionSession({ expression, mode: "paragraph" });
  session.updateAnswer("draft answer");
  assert.equal(session.selectParagraph(PARAGRAPH_IDS[1]).ok, true);
  session.updateAnswer("middle draft");
  assert.equal(session.selectParagraph(PARAGRAPH_IDS[0]).snapshot.answer, "draft answer");
  session.startAttempt("paragraph");
  assert.equal(session.getSnapshot().answer, "");
});

test("whole-expression mode uses ordered paragraph mapping and requires every word", async () => {
  const expression = await makeExpression();
  const session = await createExpressionSession({ expression, mode: "whole" });
  const partial = session.updateAnswer("wrong ראשית MIDDLE_ONLY שתי מילים FINAL_ONLY סוף");
  assert.equal(partial.comparison.complete, false);
  assert.deepEqual(partial.comparison.results.map(item => item.status), ["incorrect", "correct", "correct", "correct", "correct", "correct", "correct"]);
  assert.equal(partial.comparison.paragraphResults[PARAGRAPH_IDS[0]].complete, false);
  assert.equal(partial.pendingCompletions.length, 0);

  const complete = session.updateAnswer("INTRO_ONLY ראשית MIDDLE_ONLY שתי מילים FINAL_ONLY סוף");
  assert.equal(complete.comparison.complete, true);
  assert.deepEqual(complete.pendingCompletions, PARAGRAPH_IDS);
  session.markCompletionsPersisted(PARAGRAPH_IDS);
  assert.deepEqual(session.updateAnswer("INTRO_ONLY ראשית MIDDLE_ONLY שתי מילים FINAL_ONLY סוף").pendingCompletions, []);
});

test("missing and extra words never complete and incorrect result objects omit target text", async () => {
  const expression = await makeExpression(["SECRET_ONLY א ב ג"]);
  const session = await createExpressionSession({ expression, mode: "paragraph" });
  let result = session.updateAnswer("wrong א");
  assert.deepEqual(result.comparison.results.map(item => item.status), ["incorrect", "correct", "missing", "missing"]);
  assert.equal(result.pendingCompletions.length, 0);
  const incorrect = result.comparison.results[0];
  assert.equal(JSON.stringify(incorrect).includes("SECRET_ONLY"), false);

  result = session.updateAnswer("wrong א ב ג extra");
  assert.equal(result.comparison.complete, false);
  assert.equal(result.comparison.results.at(-1).status, "extra");
  assert.equal(result.pendingCompletions.length, 0);
});

test("Hebrew final letters, NFC, punctuation, and whitespace use the existing engine rules", async () => {
  const expression = await makeExpression(["קָם, café ן"]);
  const session = await createExpressionSession({ expression, mode: "paragraph" });
  assert.equal(session.updateAnswer("קָם cafe\u0301 נ").comparison.results.map(item => item.status).join(","), "correct,correct,incorrect");
  assert.equal(session.updateAnswer("קָם, cafe\u0301 ן").comparison.complete, true);
});

test("hints reveal one next target token, stop after five, remain paragraph-local, and reset per attempt", async () => {
  const expression = await makeExpression(["א ב ג ד ה ו", "ז ח ט וי", "כ ל"]);
  const session = await createExpressionSession({ expression, mode: "whole" });
  session.updateAnswer("");
  const first = session.requestHint(PARAGRAPH_IDS[0]);
  assert.equal(first.available, true);
  assert.equal(first.tokenIndex, 0);
  assert.equal(first.revealedToken, "א");
  for (let index = 1; index < 5; index++) assert.equal(session.requestHint(PARAGRAPH_IDS[0]).available, true);
  const sixth = session.requestHint(PARAGRAPH_IDS[0]);
  assert.equal(sixth.available, false);
  assert.equal(sixth.state.used, 5);
  assert.equal(session.requestHint(PARAGRAPH_IDS[1]).available, true);
  assert.equal(session.getSnapshot().answer, "");
  session.startAttempt("whole");
  assert.equal(session.requestHint(PARAGRAPH_IDS[0]).state.used, 1);
});

test("a hint is unavailable without consuming allowance when no target position remains", async () => {
  const expression = await makeExpression(["א ב"]);
  const session = await createExpressionSession({ expression, mode: "paragraph" });
  session.updateAnswer("א ב");
  const result = session.requestHint(PARAGRAPH_IDS[0]);
  assert.equal(result.available, false);
  assert.equal(result.state.used, 0);
});

test("invalid modes and missing paragraph identities are rejected", async () => {
  const expression = await makeExpression();
  await assert.rejects(createExpressionSession({ expression, mode: "quiz" }), /mode/i);
  const session = await createExpressionSession({ expression, mode: "paragraph" });
  assert.equal(session.selectParagraph("not-a-uuid").ok, false);
});
