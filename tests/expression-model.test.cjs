"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const model = import("../static/expression-model.mjs");
const NOW = "2026-12-10T12:00:00.000Z";
const IDS = [
  "10000000-0000-4000-8000-000000000001",
  "10000000-0000-4000-8000-000000000002",
  "10000000-0000-4000-8000-000000000003",
  "10000000-0000-4000-8000-000000000004"
];

function paragraph(id, sourceText, contentRevision = 1) {
  return { schemaVersion: 1, id, sourceText, contentRevision, createdAt: NOW, updatedAt: NOW };
}

function expressionFixture() {
  const [expressionId, introId, bodyId] = IDS;
  return {
    schemaVersion: 1,
    id: expressionId,
    title: null,
    createdAt: NOW,
    updatedAt: NOW,
    paragraphsById: {
      [introId]: paragraph(introId, "שלום עולם"),
      [bodyId]: paragraph(bodyId, "עוד משפט")
    },
    paragraphOrder: [introId, bodyId],
    progressByParagraphId: {
      [introId]: { paragraphId: introId, contentRevision: 1, status: "memorized", completedAt: NOW },
      [bodyId]: { paragraphId: bodyId, contentRevision: 1, status: "memorized", completedAt: NOW }
    }
  };
}

test("UUID generation produces valid unique UUIDs and validation rejects malformed IDs", async () => {
  const { createId, isUuid } = await model;
  const first = createId(), second = createId();
  assert.ok(isUuid(first));
  assert.ok(isUuid(second));
  assert.notEqual(first, second);
  for (const invalid of ["", "not-a-uuid", "10000000-0000-4000-0000-000000000001", "__proto__"]) {
    assert.equal(isUuid(invalid), false);
  }
});

test("constructors create versioned expressions with stable IDs and explicit order", async () => {
  const { createExpression, createParagraph } = await model;
  const first = createParagraph({ id: IDS[1], sourceText: "intro", createdAt: NOW, updatedAt: NOW });
  const second = createParagraph({ id: IDS[2], sourceText: "body", createdAt: NOW, updatedAt: NOW });
  const value = createExpression({ id: IDS[0], paragraphs: [first, second], paragraphOrder: [IDS[2], IDS[1]], createdAt: NOW, updatedAt: NOW });
  assert.equal(value.schemaVersion, 1);
  assert.equal(value.paragraphsById[IDS[1]].schemaVersion, 1);
  assert.deepEqual(value.paragraphOrder, [IDS[2], IDS[1]]);
  assert.deepEqual(Object.keys(value.paragraphsById).sort(), [IDS[1], IDS[2]].sort());
  assert.deepEqual(value.progressByParagraphId[IDS[1]], {
    paragraphId: IDS[1], contentRevision: 1, status: "not_memorized", completedAt: null
  });
});

test("valid expressions are cloned and validated without changing source text", async () => {
  const { validateExpression } = await model;
  const original = expressionFixture();
  const result = validateExpression(original);
  assert.equal(result.ok, true);
  assert.notEqual(result.value, original);
  assert.equal(result.value.paragraphsById[IDS[1]].sourceText, "שלום עולם");
  assert.equal(original.paragraphsById[IDS[1]].sourceText, "שלום עולם");
});

test("unknown schemas, malformed records, inherited fields, and prototype-sensitive keys are rejected", async () => {
  const { validateExpression } = await model;
  const unknown = expressionFixture();
  unknown.schemaVersion = 99;
  assert.equal(validateExpression(unknown).ok, false);

  const inherited = Object.create({ schemaVersion: 1 });
  assert.equal(validateExpression(inherited).ok, false);

  const dangerous = expressionFixture();
  dangerous.paragraphsById = JSON.parse('{"__proto__":{"schemaVersion":1,"id":"__proto__","sourceText":"x","contentRevision":1,"createdAt":"2026-12-10T12:00:00.000Z","updatedAt":"2026-12-10T12:00:00.000Z"}}');
  dangerous.paragraphOrder = ["__proto__"];
  dangerous.progressByParagraphId = {};
  assert.equal(validateExpression(dangerous).ok, false);

  const malformed = expressionFixture();
  malformed.paragraphsById[IDS[1]].updatedAt = "yesterday";
  assert.equal(validateExpression(malformed).ok, false);
});

test("paragraph order must be a unique complete permutation with valid references", async () => {
  const { validateExpression } = await model;
  const duplicate = expressionFixture();
  duplicate.paragraphOrder = [IDS[1], IDS[1]];
  assert.equal(validateExpression(duplicate).ok, false);

  const missing = expressionFixture();
  missing.paragraphOrder = [IDS[1]];
  assert.equal(validateExpression(missing).ok, false);

  const extra = expressionFixture();
  extra.paragraphOrder = [IDS[1], IDS[2], IDS[3]];
  assert.equal(validateExpression(extra).ok, false);
});

test("configured size limits reject oversized paragraph and library documents", async () => {
  const { DEFAULT_LIMITS, validateExpression, validateLibrary } = await model;
  const expression = expressionFixture();
  expression.paragraphsById[IDS[1]].sourceText = "x".repeat(DEFAULT_LIMITS.maxParagraphCodeUnits + 1);
  assert.equal(validateExpression(expression).ok, false);

  const library = { schemaVersion: 1, updatedAt: NOW, expressions: [expressionFixture()], deletedExpressions: [] };
  assert.equal(validateLibrary(library, { limits: { ...DEFAULT_LIMITS, maxLibraryBytes: 1 } }).ok, false);
});

test("stale progress is explicitly invalidated when content revisions differ", async () => {
  const { validateExpression } = await model;
  const expression = expressionFixture();
  expression.paragraphsById[IDS[1]].contentRevision = 2;
  const result = validateExpression(expression);
  assert.equal(result.ok, true);
  assert.deepEqual(result.value.progressByParagraphId[IDS[1]], {
    paragraphId: IDS[1], contentRevision: 2, status: "not_memorized", completedAt: null
  });
  assert.ok(result.warnings.some(item => item.code === "stale-progress-invalidated"));
  assert.equal(result.value.progressByParagraphId[IDS[2]].status, "memorized");
});

test("editing one paragraph resets only its progress while reordering preserves IDs and progress", async () => {
  const { reconcileExpressionParagraphs } = await model;
  const original = expressionFixture();
  const edited = paragraph(IDS[1], "שלום חדש", 1);
  const unchanged = original.paragraphsById[IDS[2]];
  const result = reconcileExpressionParagraphs(original, [unchanged, edited], { updatedAt: "2026-12-10T12:30:00.000Z" });

  assert.deepEqual(result.paragraphOrder, [IDS[2], IDS[1]]);
  assert.equal(result.paragraphsById[IDS[1]].contentRevision, 2);
  assert.equal(result.progressByParagraphId[IDS[1]].status, "not_memorized");
  assert.equal(result.progressByParagraphId[IDS[2]].status, "memorized");
  assert.deepEqual(Object.keys(result.progressByParagraphId).sort(), [IDS[1], IDS[2]].sort());
});

test("completion records only the current paragraph content revision", async () => {
  const { completeParagraph, validateExpression } = await model;
  const completed = completeParagraph(expressionFixture(), IDS[1], "2026-12-10T12:40:00.000Z");
  assert.equal(completed.progressByParagraphId[IDS[1]].status, "memorized");
  assert.equal(completed.progressByParagraphId[IDS[1]].contentRevision, 1);
  assert.equal(validateExpression(completed).ok, true);
});
