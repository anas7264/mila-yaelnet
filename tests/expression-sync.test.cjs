"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createExpressionStorage } = require("../static/expression-storage.js");

const USER_ID = "61000000-0000-4000-8000-000000000001";
const EXPRESSION_ID = "61000000-0000-4000-8000-000000000002";
const NOW = "2026-12-13T12:00:00.000Z";

class MemoryStorage {
  constructor() { this.values = new Map(); }
  getItem(key) { return this.values.has(key) ? this.values.get(key) : null; }
  setItem(key, value) { this.values.set(key, String(value)); }
  removeItem(key) { this.values.delete(key); }
}
class FakeSupabase {
  constructor(rows = []) {
    this.rows = new Map(rows.map(row => [row.expression_id, structuredClone(row)]));
    this.ledger = new Map();
  }
  from(table) {
    assert.equal(table, "expression_templates");
    const query = {
      select() { return this; },
      order() { return this; },
      range: async (from, to) => ({
        data: [...this.rows.values()].slice(from, to + 1).map(row => structuredClone(row)),
        error: null
      })
    };
    return query;
  }
  async rpc(name, args) {
    assert.equal(name, "mutate_expression_template");
    const previous = this.ledger.get(args.p_mutation_id);
    if (previous) return { data: structuredClone(previous), error: null };
    const current = this.rows.get(args.p_document.id);
    const revision = current?.revision || 0;
    if (revision !== args.p_expected_revision) {
      return { data: { status: "conflict", revision, expression_id: args.p_document.id }, error: null };
    }
    const next = {
      expression_id: args.p_document.id,
      document_schema_version: 1,
      document: structuredClone(args.p_document),
      revision: revision + 1,
      updated_at: NOW,
      updated_by_device_id: args.p_device_id,
      last_mutation_id: args.p_mutation_id,
      deleted_at: args.p_deleted ? NOW : null
    };
    this.rows.set(next.expression_id, next);
    const result = { status: "saved", revision: next.revision, expression_id: next.expression_id, deleted_at: next.deleted_at };
    this.ledger.set(args.p_mutation_id, result);
    return { data: result, error: null };
  }
}

async function makeExpression(title = "Cloud test", id = EXPRESSION_ID) {
  const { createExpression } = await import("../static/expression-model.mjs");
  const { parsePastedText } = await import("../static/expression-parser.mjs");
  let index = 10;
  const parsed = parsePastedText("פתיחה\nגוף\nסיום", {
    now: NOW,
    createId: () => "61000000-0000-4000-8000-" + String(index++).padStart(12, "0")
  });
  assert.equal(parsed.ok, true);
  return createExpression({ id, title, paragraphs: parsed.paragraphs, now: NOW });
}
function makeStorage(memory = new MemoryStorage()) {
  const service = createExpressionStorage({
    storage: memory,
    scope: "account:" + USER_ID,
    now: () => NOW
  });
  service.memory = memory;
  return { memory, service };
}
async function makeSync(storage, client, onStatus = () => {}) {
  const { createExpressionSync } = await import("../static/expression-sync.js");
  return createExpressionSync({
    storage,
    client,
    userId: USER_ID,
    storageRef: storage.memory,
    getUserId: () => USER_ID,
    onStatus
  });
}

test("account sync uploads the ordered local outbox through the expression RPC", async () => {
  const { memory, service } = makeStorage();
  await service.initialize();
  const expression = await makeExpression();
  const created = await service.createExpression(expression, { expectedRevision: 0 });
  assert.equal(created.ok, true);
  const cloud = new FakeSupabase();
  const sync = await makeSync(service, cloud);
  const result = await sync.syncNow();

  assert.equal(result.ok, true);
  assert.equal(result.code, "synced");
  assert.equal(cloud.rows.get(EXPRESSION_ID).document.title, "Cloud test");
  assert.equal(cloud.rows.get(EXPRESSION_ID).revision, 1);
  assert.equal((await service.getPendingMutations()).mutations.length, 0);
  assert.ok(memory.getItem("mila-expression-sync-meta-v1:" + encodeURIComponent(USER_ID)));
  sync.stop();
});

test("account sync downloads cloud expressions without creating upload mutations", async () => {
  const { service } = makeStorage();
  await service.initialize();
  const expression = await makeExpression();
  const cloud = new FakeSupabase([{
    expression_id: EXPRESSION_ID,
    document_schema_version: 1,
    document: expression,
    revision: 3,
    updated_at: NOW,
    updated_by_device_id: "61000000-0000-4000-8000-000000000099",
    last_mutation_id: "61000000-0000-4000-8000-000000000098",
    deleted_at: null
  }]);
  const sync = await makeSync(service, cloud);
  const result = await sync.syncNow();

  assert.equal(result.ok, true);
  assert.equal((await service.getExpression(EXPRESSION_ID)).expression.title, "Cloud test");
  assert.equal((await service.getPendingMutations()).mutations.length, 0);
  sync.stop();
});

test("account sync stops on a concurrent cloud edit and preserves local pending data", async () => {
  const { service } = makeStorage();
  await service.initialize();
  const baseExpression = await makeExpression();
  const cloud = new FakeSupabase([{
    expression_id: EXPRESSION_ID,
    document_schema_version: 1,
    document: baseExpression,
    revision: 1,
    updated_at: NOW,
    updated_by_device_id: "61000000-0000-4000-8000-000000000099",
    last_mutation_id: "61000000-0000-4000-8000-000000000098",
    deleted_at: null
  }]);
  let sync = await makeSync(service, cloud);
  assert.equal((await sync.syncNow()).ok, true);
  sync.stop();

  const current = await service.getExpression(EXPRESSION_ID);
  const localEdit = { ...current.expression, title: "Local edit", updatedAt: "2026-12-13T12:01:00.000Z" };
  assert.equal((await service.updateExpression(localEdit, { expectedRevision: current.revision })).ok, true);
  const remoteEdit = { ...baseExpression, title: "Remote edit", updatedAt: "2026-12-13T12:02:00.000Z" };
  const remoteRow = cloud.rows.get(EXPRESSION_ID);
  remoteRow.document = remoteEdit;
  remoteRow.revision += 1;
  remoteRow.updated_at = remoteEdit.updatedAt;

  sync = await makeSync(service, cloud);
  const result = await sync.syncNow();
  assert.equal(result.ok, false);
  assert.equal(result.code, "expression-conflict");
  assert.equal((await service.getExpression(EXPRESSION_ID)).expression.title, "Local edit");
  assert.equal((await service.getPendingMutations()).mutations.length, 1);
  sync.stop();
});


test("account sync preserves soft-delete and restore semantics across devices", async () => {
  const { service } = makeStorage();
  await service.initialize();
  const expression = await makeExpression();
  await service.createExpression(expression, { expectedRevision: 0 });
  const cloud = new FakeSupabase();
  let sync = await makeSync(service, cloud);
  assert.equal((await sync.syncNow()).ok, true);
  sync.stop();

  await service.deleteExpression(EXPRESSION_ID, { expectedRevision: 1 });
  sync = await makeSync(service, cloud);
  assert.equal((await sync.syncNow()).ok, true);
  assert.ok(cloud.rows.get(EXPRESSION_ID).deleted_at);
  sync.stop();

  await service.restoreExpression(EXPRESSION_ID, { expectedRevision: 2 });
  sync = await makeSync(service, cloud);
  assert.equal((await sync.syncNow()).ok, true);
  assert.equal(cloud.rows.get(EXPRESSION_ID).deleted_at, null);
  assert.equal(cloud.rows.get(EXPRESSION_ID).document.id, EXPRESSION_ID);
  sync.stop();
});

test("account sync expands backup replacement into idempotent per-expression RPC mutations", async () => {
  const source = makeStorage().service;
  await source.initialize();
  await source.createExpression(await makeExpression("Backup expression"), { expectedRevision: 0 });
  const backup = await source.createBackup();
  assert.equal(backup.ok, true);

  const { service } = makeStorage();
  await service.initialize();
  const restored = await service.restoreBackup(backup.backup, { expectedRevision: 0 });
  assert.equal(restored.ok, true);
  const cloud = new FakeSupabase();
  const sync = await makeSync(service, cloud);
  const result = await sync.syncNow();

  assert.equal(result.ok, true);
  assert.equal(cloud.rows.get(EXPRESSION_ID).document.title, "Backup expression");
  assert.equal((await service.getPendingMutations()).mutations.length, 0);
  sync.stop();
});


test("sync merges independent edits to different expressions without masking the remote baseline", async () => {
  const secondId = "61000000-0000-4000-8000-000000000003";
  const expressionA = await makeExpression("A baseline");
  const expressionB = await makeExpression("B baseline", secondId);
  const cloud = new FakeSupabase([expressionA, expressionB].map(document => ({
    expression_id: document.id,
    document_schema_version: 1,
    document,
    revision: 1,
    updated_at: NOW,
    updated_by_device_id: "61000000-0000-4000-8000-000000000099",
    last_mutation_id: "61000000-0000-4000-8000-000000000098",
    deleted_at: null
  })));
  const { service } = makeStorage();
  await service.initialize();
  let sync = await makeSync(service, cloud);
  assert.equal((await sync.syncNow()).ok, true);
  sync.stop();

  const localA = await service.getExpression(EXPRESSION_ID);
  assert.equal((await service.updateExpression({
    ...localA.expression,
    title: "A local edit",
    updatedAt: "2026-12-13T12:01:00.000Z"
  }, { expectedRevision: localA.revision })).ok, true);

  const remoteB = cloud.rows.get(secondId);
  remoteB.document = { ...remoteB.document, title: "B remote edit", updatedAt: "2026-12-13T12:02:00.000Z" };
  remoteB.revision += 1;
  remoteB.updated_at = remoteB.document.updatedAt;

  sync = await makeSync(service, cloud);
  const result = await sync.syncNow();
  assert.equal(result.ok, true);
  assert.equal((await service.getExpression(EXPRESSION_ID)).expression.title, "A local edit");
  assert.equal((await service.getExpression(secondId)).expression.title, "B remote edit");
  assert.equal(cloud.rows.get(EXPRESSION_ID).document.title, "A local edit");
  assert.equal((await service.getPendingMutations()).mutations.length, 0);
  sync.stop();
});
