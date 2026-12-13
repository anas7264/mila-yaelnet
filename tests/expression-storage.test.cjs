"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createExpressionStorage } = require("../static/expression-storage.js");

const NOW = "2026-12-10T12:00:00.000Z";
const EXPRESSION_ID = "51000000-0000-4000-8000-000000000001";
const PARAGRAPH_IDS = [
  "51000000-0000-4000-8000-000000000002",
  "51000000-0000-4000-8000-000000000003",
  "51000000-0000-4000-8000-000000000004",
  "51000000-0000-4000-8000-000000000005"
];

class MemoryStorage {
  constructor() { this.values = new Map(); this.failKeys = new Set(); }
  getItem(key) { return this.values.has(key) ? this.values.get(key) : null; }
  setItem(key, value) {
    if (this.failKeys.has(key)) {
      const error = new Error("Storage quota exceeded");
      error.name = "QuotaExceededError";
      error.code = 22;
      throw error;
    }
    this.values.set(key, String(value));
  }
}

function idSequence(ids = PARAGRAPH_IDS) {
  let index = 0;
  return () => ids[index++];
}

async function makeExpression(text = "פתיחה\nגוף") {
  const [{ createExpression }, { parsePastedText }] = await Promise.all([
    import("../static/expression-model.mjs"),
    import("../static/expression-parser.mjs")
  ]);
  const parsed = parsePastedText(text, { createId: idSequence(), now: NOW });
  assert.equal(parsed.ok, true);
  return createExpression({ id: EXPRESSION_ID, title: "Sample", paragraphs: parsed.paragraphs, now: NOW });
}

function makeStorage(memory = new MemoryStorage(), scope = "guest") {
  return {
    memory,
    service: createExpressionStorage({ storage: memory, scope, now: () => NOW, createId: idSequence([
      "52000000-0000-4000-8000-000000000001",
      "52000000-0000-4000-8000-000000000002",
      "52000000-0000-4000-8000-000000000003",
      "52000000-0000-4000-8000-000000000004"
    ]) })
  };
}

test("initialization creates scoped library and outbox documents independently of learning data", async () => {
  const { memory, service } = makeStorage();
  const initialized = await service.initialize();
  assert.equal(initialized.ok, true);
  assert.equal(initialized.revision, 0);
  assert.deepEqual(initialized.library.expressions, []);
  assert.deepEqual(initialized.outbox.pending, []);
  assert.equal(memory.getItem("mila-expression-library-v1:guest") !== null, true);
  assert.equal(memory.getItem("mila-expression-outbox-v1:guest") !== null, true);
  assert.equal([...memory.values.keys()].some(key => /vocabulary|adaptive|learning/i.test(key)), false);
});

test("create, retrieve, list, update, and delete use validated local documents and an ordered outbox", async () => {
  const { service } = makeStorage();
  await service.initialize();
  const expression = await makeExpression();
  const created = await service.createExpression(expression, { expectedRevision: 0 });
  assert.equal(created.ok, true);
  assert.equal(created.revision, 1);
  assert.equal((await service.getExpression(EXPRESSION_ID)).expression.title, "Sample");
  assert.equal((await service.listExpressions()).expressions.length, 1);

  const updated = { ...expression, title: "Updated", updatedAt: "2026-12-10T12:01:00.000Z" };
  const saved = await service.updateExpression(updated, { expectedRevision: 1 });
  assert.equal(saved.ok, true);
  assert.equal(saved.revision, 2);

  const deleted = await service.deleteExpression(EXPRESSION_ID, { expectedRevision: 2 });
  assert.equal(deleted.ok, true);
  assert.equal(deleted.revision, 3);
  assert.equal((await service.getExpression(EXPRESSION_ID)).expression, null);
  const state = await service.getState();
  assert.deepEqual(state.library.deletedExpressions.map(item => item.id), [EXPRESSION_ID]);
  assert.deepEqual(state.outbox.pending.map(item => item.operation), ["upsert", "upsert", "delete"]);
  assert.equal(state.outbox.pending[2].expression.id, EXPRESSION_ID);
});

test("delete keeps a recoverable local archive and restore preserves expression identity and progress", async () => {
  const { service } = makeStorage();
  await service.initialize();
  const { completeParagraph } = await import("../static/expression-model.mjs");
  const expression = await makeExpression();
  const completed = completeParagraph(expression, expression.paragraphOrder[0], NOW);
  await service.createExpression(completed, { expectedRevision: 0 });
  await service.deleteExpression(EXPRESSION_ID, { expectedRevision: 1 });

  const deleted = await service.listDeleted();
  assert.equal(deleted.ok, true);
  assert.equal(deleted.expressions[0].expression.id, EXPRESSION_ID);
  const restored = await service.restoreExpression(EXPRESSION_ID, { expectedRevision: 2 });
  assert.equal(restored.ok, true);
  assert.equal(restored.revision, 3);
  const current = await service.getExpression(EXPRESSION_ID);
  assert.equal(current.expression.progressByParagraphId[expression.paragraphOrder[0]].status, "memorized");
  assert.deepEqual((await service.listDeleted()).expressions, []);
});

test("guest and account scopes use distinct keys and never see each other's expressions", async () => {
  const memory = new MemoryStorage();
  const guest = makeStorage(memory, "guest").service;
  const account = makeStorage(memory, "account:user-7").service;
  await guest.initialize();
  await account.initialize();
  await guest.createExpression(await makeExpression(), { expectedRevision: 0 });
  assert.equal((await guest.listExpressions()).expressions.length, 1);
  assert.equal((await account.listExpressions()).expressions.length, 0);
  assert.ok(memory.getItem("mila-expression-library-v1:guest"));
  assert.ok(memory.getItem("mila-expression-library-v1:account:user-7"));
});

test("corrupted or unsupported local data is reported without overwriting the raw value", async () => {
  const { memory, service } = makeStorage();
  const key = "mila-expression-library-v1:guest";
  memory.setItem(key, "{broken json");
  const result = await service.initialize();
  assert.equal(result.ok, false);
  assert.equal(result.error.code, "corrupt-library");
  assert.equal(memory.getItem(key), "{broken json");

  const otherMemory = new MemoryStorage();
  const other = makeStorage(otherMemory).service;
  await other.initialize();
  const outboxKey = "mila-expression-outbox-v1:guest";
  otherMemory.setItem(outboxKey, "{broken json");
  const corruptOutbox = await other.initialize();
  assert.equal(corruptOutbox.ok, false);
  assert.equal(corruptOutbox.error.code, "corrupt-outbox");
  assert.equal(otherMemory.getItem(outboxKey), "{broken json");

  const versionedMemory = new MemoryStorage();
  versionedMemory.setItem(key, JSON.stringify({ schemaVersion: 1, scope: "guest", revision: 0, library: { schemaVersion: 99 } }));
  const versioned = makeStorage(versionedMemory).service;
  const unsupported = await versioned.initialize();
  assert.equal(unsupported.ok, false);
  assert.equal(unsupported.error.code, "corrupt-library");
  assert.equal(JSON.parse(versionedMemory.getItem(key)).library.schemaVersion, 99);
});

test("unavailable storage and quota failures return recoverable errors without throwing", async () => {
  const unavailable = createExpressionStorage({ storage: null, scope: "guest" });
  const unavailableResult = await unavailable.initialize();
  assert.equal(unavailableResult.ok, false);
  assert.equal(unavailableResult.error.code, "storage-unavailable");

  const { memory, service } = makeStorage();
  await service.initialize();
  const key = "mila-expression-outbox-v1:guest";
  memory.failKeys.add(key);
  const result = await service.createExpression(await makeExpression(), { expectedRevision: 0 });
  assert.equal(result.ok, false);
  assert.equal(result.error.code, "quota-exceeded");
  assert.equal((await service.getState()).revision, 0);
});

test("an interrupted two-key commit is replayed on initialization instead of losing the write", async () => {
  const { memory, service } = makeStorage();
  await service.initialize();
  memory.failKeys.add("mila-expression-library-v1:guest");
  const interrupted = await service.createExpression(await makeExpression(), { expectedRevision: 0 });
  assert.equal(interrupted.ok, false);
  assert.equal(interrupted.recoveryPending, true);
  memory.failKeys.clear();

  const recovered = await service.initialize();
  assert.equal(recovered.ok, true);
  assert.equal(recovered.revision, 1);
  assert.equal(recovered.library.expressions[0].id, EXPRESSION_ID);
  assert.equal(recovered.outbox.pending.length, 1);
  assert.equal(recovered.outbox.transaction, null);
});

test("recovery refuses to overwrite a different library revision", async () => {
  const { memory, service } = makeStorage();
  await service.initialize();
  memory.failKeys.add("mila-expression-library-v1:guest");
  await service.createExpression(await makeExpression(), { expectedRevision: 0 });
  memory.failKeys.clear();

  const { createLibrary } = await import("../static/expression-model.mjs");
  const conflictingDocument = {
    schemaVersion: 1,
    scope: "guest",
    revision: 0,
    library: createLibrary({ updatedAt: "2026-12-10T12:30:00.000Z" })
  };
  const rawConflict = JSON.stringify(conflictingDocument);
  memory.setItem("mila-expression-library-v1:guest", rawConflict);
  const rawOutbox = memory.getItem("mila-expression-outbox-v1:guest");
  const result = await service.initialize();
  assert.equal(result.ok, false);
  assert.equal(result.error.code, "revision-conflict");
  assert.equal(memory.getItem("mila-expression-library-v1:guest"), rawConflict);
  assert.equal(memory.getItem("mila-expression-outbox-v1:guest"), rawOutbox);
});

test("backup restore validates schema and scope and refuses an unconfirmed overwrite", async () => {
  const first = makeStorage().service;
  await first.initialize();
  await first.createExpression(await makeExpression(), { expectedRevision: 0 });
  const backup = await first.createBackup();
  assert.equal(backup.ok, true);

  const sameScope = makeStorage().service;
  await sameScope.initialize();
  const restored = await sameScope.restoreBackup(backup.backup, { expectedRevision: 0 });
  assert.equal(restored.ok, true);
  assert.equal((await sameScope.getExpression(EXPRESSION_ID)).expression.id, EXPRESSION_ID);

  const conflictingBackup = structuredClone(backup.backup);
  conflictingBackup.library.expressions[0].title = "Different local copy";
  const conflict = await sameScope.restoreBackup(conflictingBackup);
  assert.equal(conflict.ok, false);
  assert.equal(conflict.error.code, "revision-conflict");
  const wrongScope = makeStorage(new MemoryStorage(), "account:user-7").service;
  await wrongScope.initialize();
  const scopeError = await wrongScope.restoreBackup(backup.backup, { expectedRevision: 0 });
  assert.equal(scopeError.error.code, "scope-mismatch");

  const malformed = { ...backup.backup, schemaVersion: 999 };
  const invalid = await sameScope.restoreBackup(malformed, { expectedRevision: 1 });
  assert.equal(invalid.ok, false);
  assert.equal(invalid.error.code, "invalid-backup");
});

test("prototype-sensitive backup and outbox data fail closed", async () => {
  const { memory, service } = makeStorage();
  await service.initialize();
  const outboxKey = "mila-expression-outbox-v1:guest";
  memory.setItem(outboxKey, '{"schemaVersion":1,"scope":"guest","revision":0,"pending":[],"archive":[],"transaction":null,"__proto__":{"polluted":true}}');
  const invalidOutbox = await service.getState();
  assert.equal(invalidOutbox.ok, false);
  assert.equal(invalidOutbox.error.code, "corrupt-outbox");
  assert.equal(Object.prototype.polluted, undefined);
});


test("cloud outbox acknowledgement removes only the first matching mutation", async () => {
  const { service } = makeStorage();
  await service.initialize();
  const expression = await makeExpression();
  await service.createExpression(expression, { expectedRevision: 0 });
  const before = await service.getPendingMutations();
  assert.equal(before.ok, true);
  assert.equal(before.mutations.length, 1);
  const id = before.mutations[0].id;

  const wrongAck = await service.acknowledgeMutation("52000000-0000-4000-8000-000000000099");
  assert.equal(wrongAck.ok, false);
  assert.equal(wrongAck.error.code, "outbox-order-conflict");
  assert.equal((await service.getPendingMutations()).mutations.length, 1);

  const ack = await service.acknowledgeMutation(id);
  assert.equal(ack.ok, true);
  assert.equal(ack.remaining, 0);
  assert.equal((await service.getPendingMutations()).mutations.length, 0);
  assert.equal((await service.getExpression(EXPRESSION_ID)).expression.id, EXPRESSION_ID);
});


test("cloud snapshot application is validated, advances local revision, and refuses pending local writes", async () => {
  const { service } = makeStorage();
  await service.initialize();
  const expression = await makeExpression();
  const { createLibrary } = await import("../static/expression-model.mjs");
  const library = createLibrary({ updatedAt: NOW });
  library.expressions.push(expression);

  const applied = await service.applyRemoteState({ library, archive: [] }, { expectedRevision: 0 });
  assert.equal(applied.ok, true);
  assert.equal(applied.revision, 1);
  const state = await service.getState();
  assert.equal(state.library.expressions[0].id, EXPRESSION_ID);
  assert.equal(state.outbox.pending.length, 0);
  assert.equal(state.outbox.revision, state.revision);

  const changed = { ...expression, title: "Local pending edit", updatedAt: "2026-12-10T12:01:00.000Z" };
  await service.updateExpression(changed, { expectedRevision: 1 });
  const rejected = await service.applyRemoteState({ library, archive: [] }, { expectedRevision: 2 });
  assert.equal(rejected.ok, false);
  assert.equal(rejected.error.code, "pending-local-mutations");
  assert.equal((await service.getExpression(EXPRESSION_ID)).expression.title, "Local pending edit");
});
