"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const migrationPath = path.join(
  __dirname,
  "..",
  "supabase",
  "migrations",
  "20261210160000_expression_templates_sync_schema.sql"
);
const pgtapPath = path.join(__dirname, "..", "supabase", "tests", "expression_templates.test.sql");

function readOrEmpty(file) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

const migration = readOrEmpty(migrationPath);
const pgtap = readOrEmpty(pgtapPath);

test("expression synchronization migration has an independent per-expression row contract", () => {
  assert.ok(migration, "expression synchronization migration must exist");
  assert.match(migration, /create table public\.expression_templates/i);
  assert.match(migration, /primary key\s*\(\s*user_id\s*,\s*expression_id\s*\)/i);
  for (const column of [
    "user_id",
    "expression_id",
    "document_schema_version",
    "document",
    "revision",
    "updated_at",
    "updated_by_device_id",
    "last_mutation_id",
    "last_payload_hash",
    "deleted_at"
  ]) {
    assert.match(migration, new RegExp("\\b" + column + "\\b", "i"), "missing " + column);
  }
  assert.match(migration, /create index[^;]+expression_templates[^;]*user_id[^;]*updated_at/is);
});

test("expression records are owner-readable only and direct client writes are revoked", () => {
  assert.ok(migration, "expression synchronization migration must exist");
  assert.match(migration, /alter table public\.expression_templates enable row level security/i);
  assert.match(migration, /for select\s+to authenticated\s+using\s*\(\s*\(select auth\.uid\(\)\)\s*=\s*user_id\s*\)/i);
  assert.match(migration, /revoke all on table public\.expression_templates from public,\s*anon,\s*authenticated/i);
  assert.match(migration, /grant select on table public\.expression_templates to authenticated/i);
  assert.doesNotMatch(migration, /grant\s+(?:insert|update|delete|all)[^;]*expression_templates[^;]*authenticated/i);
});

test("the public mutation RPC is definer-secured and delegates to an owner-derived private function", () => {
  assert.ok(migration, "expression synchronization migration must exist");
  assert.match(migration, /create or replace function private\.mutate_expression_template_internal\(/i);
  assert.match(migration, /security definer\s+set search_path\s*=\s*''/i);
  assert.match(migration, /auth\.uid\(\)/i);
  assert.match(migration, /create or replace function public\.mutate_expression_template\(/i);
  assert.match(migration, /language sql\s+security definer\s+set search_path\s*=\s*''/i);
  assert.match(migration, /revoke all on function public\.mutate_expression_template\([^;]+from public,\s*anon/i);
  assert.match(migration, /grant execute on function public\.mutate_expression_template\([^;]+to authenticated/i);
  assert.match(migration, /revoke all on function private\.mutate_expression_template_internal\([^;]+from public,\s*anon,\s*authenticated/i);
});

test("mutations record durable idempotency and use locks plus expected revisions", () => {
  assert.ok(migration, "expression synchronization migration must exist");
  assert.match(migration, /create table private\.expression_template_mutations/i);
  assert.match(migration, /primary key\s*\(\s*user_id\s*,\s*mutation_id\s*\)/i);
  assert.match(migration, /pg_advisory_xact_lock/i);
  assert.match(migration, /expected_revision/i);
  assert.match(migration, /'status',\s*'saved'/i);
  assert.match(migration, /'status',\s*'conflict'/i);
  assert.match(migration, /duplicate/i);
  assert.match(migration, /mutation_id_reused/i);
  assert.match(migration, /original_status/i);
  assert.match(migration, /original_revision/i);
  assert.match(migration, /original_deleted_at/i);
});

test("document validation matches schema v1, size limits, identifiers, and SHA-256 hashing", () => {
  assert.ok(migration, "expression synchronization migration must exist");
  assert.match(migration, /schemaVersion/);
  assert.match(migration, /paragraphsById/);
  assert.match(migration, /paragraphOrder/);
  assert.match(migration, /progressByParagraphId/);
  assert.match(migration, /131072/);
  assert.match(migration, /262144/);
  assert.match(migration, /sha256/i);
  assert.match(migration, /last_payload_hash/i);
  assert.match(migration, /uuid/i);
});

test("migration reuses the existing extensions.pgcrypto installation and avoids private schema-wide ACL changes", () => {
  assert.match(migration, /create extension if not exists pgcrypto with schema extensions/i);
  assert.match(migration, /extensions\\.digest\\(/i);
  assert.doesNotMatch(migration, /public\\.digest\\(/i);
  assert.match(migration, /revoke all on table private\\.expression_template_mutations/i);
  assert.match(migration, /revoke all on function private\\.mutate_expression_template_internal/i);
  assert.doesNotMatch(migration, /revoke all on schema private/i);
  assert.doesNotMatch(migration, /grant usage on schema private to authenticated/i);
});

test("migration stays isolated from learning-state and vocabulary synchronization", () => {
  assert.ok(migration, "expression synchronization migration must exist");
  assert.doesNotMatch(migration, /learning_state|sync_learning_state|learning_mutations/i);
});

test("pgTAP contract covers create, update, duplicate, conflict, validation, delete, and owner isolation", () => {
  assert.ok(pgtap, "focused expression pgTAP file must exist");
  for (const expected of [
    "saved",
    "duplicate",
    "conflict",
    "schemaVersion",
    "deleted_at",
    "request.jwt.claim.sub",
    "authenticated",
    "expression_template_mutations"
  ]) {
    assert.ok(pgtap.toLowerCase().includes(expected.toLowerCase()), "pgTAP file must cover " + expected);
  }
});
