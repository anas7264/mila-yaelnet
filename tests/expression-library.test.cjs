"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createExpressionStorage } = require("../static/expression-storage.js");
const { createExpressionLibrary } = require("../static/expression-library.js");

const NOW = "2026-12-10T12:00:00.000Z";
const EXPRESSION_ID = "53000000-0000-4000-8000-000000000001";
const IDS = [
  "53000000-0000-4000-8000-000000000002",
  "53000000-0000-4000-8000-000000000003",
  "53000000-0000-4000-8000-000000000004",
  "53000000-0000-4000-8000-000000000005",
  "53000000-0000-4000-8000-000000000006",
  "53000000-0000-4000-8000-000000000007",
  "53000000-0000-4000-8000-000000000008",
  "53000000-0000-4000-8000-000000000009"
];

class MemoryStorage {
  constructor() { this.values = new Map(); }
  getItem(key) { return this.values.has(key) ? this.values.get(key) : null; }
  setItem(key, value) { this.values.set(key, String(value)); }
}

function ids(values = IDS) {
  let index = 0;
  return () => values[index++];
}

function clock() {
  let index = 0;
  return () => new Date(Date.parse(NOW) + index++ * 1000).toISOString();
}

async function makeExpression(texts = ["פתיחה", "גוף", "סיום"], title = "Template") {
  const [{ createExpression }, { parsePastedText }] = await Promise.all([
    import("../static/expression-model.mjs"),
    import("../static/expression-parser.mjs")
  ]);
  const parsed = parsePastedText(texts.join("\n"), { createId: ids(), now: NOW });
  assert.equal(parsed.ok, true);
  return createExpression({ id: EXPRESSION_ID, title, paragraphs: parsed.paragraphs, now: NOW });
}

function makeLibrary() {
  const storage = createExpressionStorage({ storage: new MemoryStorage(), scope: "guest", now: clock(), createId: ids() });
  return createExpressionLibrary({ storage, now: clock(), createId: ids() });
}

test("library creates, lists, opens, and rejects duplicate expression IDs", async () => {
  const library = makeLibrary();
  assert.equal((await library.initialize()).ok, true);
  const expression = await makeExpression();
  const created = await library.create(expression);
  assert.equal(created.ok, true);
  assert.equal(created.expression.id, EXPRESSION_ID);
  assert.equal((await library.get(EXPRESSION_ID)).expression.title, "Template");
  assert.equal((await library.list()).expressions.length, 1);

  const duplicate = await library.create(expression);
  assert.equal(duplicate.ok, false);
  assert.equal(duplicate.error.code, "expression-exists");
});

test("concurrent creates append to the latest library revision without a stale-read conflict", async () => {
  const library = makeLibrary();
  assert.equal((await library.initialize()).ok, true);
  const first = await makeExpression(["מقدمة أولى", "متن أول", "خاتمة أولى"], "First");
  const baseSecond = await makeExpression(["مقدمة ثانية", "متن ثان", "خاتمة ثانية"], "Second");
  const second = {
    ...baseSecond,
    id: "53000000-0000-4000-8000-000000000010"
  };

  const [firstResult, secondResult] = await Promise.all([
    library.create(first),
    library.create(second)
  ]);

  assert.equal(firstResult.ok, true, JSON.stringify(firstResult.error));
  assert.equal(secondResult.ok, true, JSON.stringify(secondResult.error));
  const listed = await library.list();
  assert.equal(listed.ok, true);
  assert.equal(listed.revision, 2);
  assert.deepEqual(new Set(listed.expressions.map(item => item.id)), new Set([first.id, second.id]));
});

test("concurrent creates from independent tabs sharing localStorage both commit", async () => {
  const sharedStorage = new MemoryStorage();
  // Keep mutation-ID generators independent, just as separate browser tabs
  // have independent crypto.randomUUID() calls.
  const firstStorage = createExpressionStorage({
    storage: sharedStorage, scope: "guest", now: clock()
  });
  const secondStorage = createExpressionStorage({
    storage: sharedStorage, scope: "guest", now: clock()
  });
  const firstLibrary = createExpressionLibrary({ storage: firstStorage, now: clock() });
  const secondLibrary = createExpressionLibrary({ storage: secondStorage, now: clock() });

  assert.equal((await firstLibrary.initialize()).ok, true);
  assert.equal((await secondLibrary.initialize()).ok, true);

  const firstExpression = await makeExpression(["مقدمة أولى", "متن أول", "خاتمة أولى"], "First tab");
  const secondBase = await makeExpression(["مقدمة ثانية", "متن ثان", "خاتمة ثانية"], "Second tab");
  const secondExpression = {
    ...secondBase,
    id: "53000000-0000-4000-8000-000000000011"
  };

  const [firstResult, secondResult] = await Promise.all([
    firstLibrary.create(firstExpression),
    secondLibrary.create(secondExpression)
  ]);

  assert.equal(firstResult.ok, true, JSON.stringify(firstResult.error));
  assert.equal(secondResult.ok, true, JSON.stringify(secondResult.error));
  const snapshot = await firstLibrary.getState();
  assert.equal(snapshot.ok, true);
  assert.equal(snapshot.revision, 2);
  assert.deepEqual(
    new Set(snapshot.library.expressions.map(item => item.id)),
    new Set([firstExpression.id, secondExpression.id])
  );
});

test("editing preserves unchanged paragraph IDs and progress and resets only changed content", async () => {
  const library = makeLibrary();
  const { completeParagraph, createParagraph } = await import("../static/expression-model.mjs");
  let expression = await makeExpression();
  for (const paragraphId of expression.paragraphOrder) expression = completeParagraph(expression, paragraphId, NOW);
  await library.create(expression);

  const oldIds = expression.paragraphOrder;
  const changed = createParagraph({ id: oldIds[1], sourceText: "גוף חדש", createdAt: NOW, updatedAt: NOW });
  const saved = await library.update(EXPRESSION_ID, {
    paragraphs: [expression.paragraphsById[oldIds[0]], changed, expression.paragraphsById[oldIds[2]]]
  }, { expectedRevision: 1 });

  assert.equal(saved.ok, true);
  assert.deepEqual(saved.expression.paragraphOrder, oldIds);
  assert.equal(saved.expression.paragraphsById[oldIds[1]].contentRevision, 2);
  assert.equal(saved.expression.progressByParagraphId[oldIds[1]].status, "not_memorized");
  assert.equal(saved.expression.progressByParagraphId[oldIds[0]].status, "memorized");
  assert.equal(saved.expression.progressByParagraphId[oldIds[2]].status, "memorized");
});

test("reordering paragraphs preserves identities and progress", async () => {
  const library = makeLibrary();
  const { completeParagraph } = await import("../static/expression-model.mjs");
  let expression = await makeExpression();
  for (const paragraphId of expression.paragraphOrder) expression = completeParagraph(expression, paragraphId, NOW);
  await library.create(expression);

  const [introId, bodyId, conclusionId] = expression.paragraphOrder;
  const reordered = await library.update(EXPRESSION_ID, {
    paragraphs: [
      { ...expression.paragraphsById[conclusionId], id: IDS[3] },
      { ...expression.paragraphsById[introId], id: IDS[4] },
      { ...expression.paragraphsById[bodyId], id: IDS[5] }
    ]
  }, { expectedRevision: 1 });

  assert.equal(reordered.ok, true);
  assert.deepEqual(reordered.expression.paragraphOrder, [conclusionId, introId, bodyId]);
  for (const paragraphId of expression.paragraphOrder) {
    assert.equal(reordered.expression.progressByParagraphId[paragraphId].status, "memorized");
  }
});

test("deleting a paragraph removes its progress and newly added paragraphs start unmemorized", async () => {
  const library = makeLibrary();
  const { completeParagraph, createParagraph } = await import("../static/expression-model.mjs");
  let expression = await makeExpression();
  for (const paragraphId of expression.paragraphOrder) expression = completeParagraph(expression, paragraphId, NOW);
  await library.create(expression);

  const [introId, bodyId, conclusionId] = expression.paragraphOrder;
  const added = createParagraph({ id: IDS[6], sourceText: "תוספת", createdAt: NOW, updatedAt: NOW });
  const edited = await library.update(EXPRESSION_ID, {
    paragraphs: [expression.paragraphsById[introId], expression.paragraphsById[conclusionId], added]
  }, { expectedRevision: 1 });

  assert.equal(edited.ok, true);
  assert.equal(Object.hasOwn(edited.expression.paragraphsById, bodyId), false);
  assert.equal(Object.hasOwn(edited.expression.progressByParagraphId, bodyId), false);
  assert.equal(edited.expression.progressByParagraphId[IDS[6]].status, "not_memorized");
  assert.equal(edited.expression.progressByParagraphId[introId].status, "memorized");
  assert.equal(edited.expression.progressByParagraphId[conclusionId].status, "memorized");
});

test("library exposes recoverable deletion, restore, and scoped backups", async () => {
  const library = makeLibrary();
  const { completeParagraph } = await import("../static/expression-model.mjs");
  let expression = await makeExpression();
  expression = completeParagraph(expression, expression.paragraphOrder[0], NOW);
  await library.create(expression);
  const deleted = await library.delete(EXPRESSION_ID, { expectedRevision: 1 });
  assert.equal(deleted.ok, true);
  assert.equal((await library.get(EXPRESSION_ID)).expression, null);
  assert.equal((await library.listDeleted()).expressions.length, 1);

  const restored = await library.restore(EXPRESSION_ID, { expectedRevision: 2 });
  assert.equal(restored.ok, true);
  assert.equal(restored.expression.progressByParagraphId[expression.paragraphOrder[0]].status, "memorized");
  const backup = await library.createBackup();
  assert.equal(backup.ok, true);
  const restoredFromBackup = await library.restoreBackup(backup.backup, { expectedRevision: 3 });
  assert.equal(restoredFromBackup.ok, true);
  assert.equal((await library.get(EXPRESSION_ID)).expression.id, EXPRESSION_ID);
});

test("stale revisions and malformed edits fail without overwriting the current expression", async () => {
  const library = makeLibrary();
  const expression = await makeExpression();
  await library.create(expression);
  const stale = await library.getState();
  const missingRevision = await library.update(EXPRESSION_ID, { title: "unversioned write" });
  assert.equal(missingRevision.ok, false);
  assert.equal(missingRevision.error.code, "expected-revision-required");
  const another = { ...(await makeExpression(["חדש"], "Another")), id: "53000000-0000-4000-8000-000000000010" };
  await library.create(another);

  const conflict = await library.update(EXPRESSION_ID, { title: "stale write" }, { expectedRevision: stale.revision });
  assert.equal(conflict.ok, false);
  assert.equal(conflict.error.code, "revision-conflict");

  const malformed = await library.update(EXPRESSION_ID, { unexpected: true }, { expectedRevision: 2 });
  assert.equal(malformed.ok, false);
  assert.equal((await library.get(EXPRESSION_ID)).expression.title, "Template");
});

test("persisted library and outbox do not contain memorization attempts or hint counters", async () => {
  const library = makeLibrary();
  await library.initialize();
  await library.create(await makeExpression());
  const state = await library.getState();
  const serialized = JSON.stringify({ library: state.library, outbox: state.outbox });
  assert.doesNotMatch(serialized, /attempt|hintCounter|revealedTokenIndices/i);
});

test("expression memory hints and review ratings persist through the library API", async () => {
  const library = makeLibrary();
  const expression = await makeExpression(["جملة افتتاحية"], "Memory template");
  const created = await library.create(expression);
  assert.equal(created.ok, true);
  const hinted = await library.updateMemory(EXPRESSION_ID, { personalHint: "استخدمها عند تقديم رأي" }, { expectedRevision: created.revision });
  assert.equal(hinted.ok, true);
  assert.equal(hinted.expression.memory.personalHint, "استخدمها عند تقديم رأي");
  assert.equal(hinted.expression.memory.status, "new");

  const reviewed = await library.updateMemory(EXPRESSION_ID, { rating: "good" }, { expectedRevision: hinted.revision });
  assert.equal(reviewed.ok, true);
  assert.equal(reviewed.expression.memory.status, "learning");
  assert.equal(reviewed.expression.memory.repetitions, 1);
  assert.equal(reviewed.expression.memory.personalHint, "استخدمها عند تقديم رأي");

  const reloaded = await library.get(EXPRESSION_ID);
  assert.equal(reloaded.expression.memory.repetitions, 1);
  assert.equal(reloaded.expression.memory.personalHint, "استخدمها عند تقديم رأي");
});

test("invalid expression review ratings and manual statuses never mutate stored state", async () => {
  const library = makeLibrary();
  await library.create(await makeExpression(["جملة"]));
  const invalid = await library.updateMemory(EXPRESSION_ID, { rating: "impossible" }, { expectedRevision: 1 });
  assert.equal(invalid.ok, false);
  const current = await library.get(EXPRESSION_ID);
  assert.equal(current.expression.memory.status, "new");
  assert.equal(current.revision, 1);
});

test("expression memory metadata survives export and restore of a legacy-compatible backup", async () => {
  const source = makeLibrary();
  const expression = await makeExpression(["مقدمة التعبير"]);
  await source.create(expression);
  const current = await source.get(EXPRESSION_ID);
  await source.updateMemory(EXPRESSION_ID, { personalHint: "عند مناقشة موضوع اجتماعي" }, { expectedRevision: current.revision });
  const afterHint = await source.get(EXPRESSION_ID);
  await source.updateMemory(EXPRESSION_ID, { rating: "easy" }, { expectedRevision: afterHint.revision });
  const exported = await source.createBackup();
  assert.equal(exported.ok, true);
  assert.equal(exported.backup.library.expressions[0].memory.personalHint, "عند مناقشة موضوع اجتماعي");
  assert.equal(exported.backup.library.expressions[0].memory.repetitions, 1);

  const target = makeLibrary();
  const restored = await target.restoreBackup(exported.backup);
  assert.equal(restored.ok, true);
  const reloaded = await target.get(EXPRESSION_ID);
  assert.equal(reloaded.expression.memory.personalHint, "عند مناقشة موضوع اجتماعي");
  assert.equal(reloaded.expression.memory.repetitions, 1);
  assert.equal(reloaded.expression.memory.status, "learning");
});
