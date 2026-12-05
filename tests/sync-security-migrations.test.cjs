"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const readMigration = name => fs.readFileSync(
  path.join(__dirname, "..", "supabase", "migrations", name),
  "utf8"
);

test("learning-state sync migration keeps the public RPC invoker-secured", () => {
  const sql = readMigration("20261205093133_secure_learning_state_sync_entrypoint.sql");

  assert.match(sql, /create or replace function private\.sync_learning_state_internal\(/i);
  assert.match(sql, /security definer\s+set search_path\s*=\s*''/i);
  assert.match(sql, /auth\.uid\(\)/i);
  assert.match(sql, /Authentication required/i);
  assert.match(sql, /2 MiB limit/i);
  assert.match(sql, /pg_advisory_xact_lock/i);
  assert.match(sql, /Mutation ID was reused with a different payload/i);
  assert.match(sql, /'status', 'duplicate'/i);
  assert.match(sql, /'status', 'conflict'/i);
  assert.match(sql, /'status', 'saved'/i);

  assert.match(sql, /create or replace function public\.sync_learning_state\(/i);
  assert.match(sql, /language sql\s+security invoker\s+set search_path\s*=\s*''/i);
  assert.match(sql, /revoke all on function private\.sync_learning_state_internal[\s\S]*?from public, anon/i);
  assert.match(sql, /grant execute on function private\.sync_learning_state_internal[\s\S]*?to authenticated, service_role/i);
  assert.match(sql, /revoke all on table private\.learning_mutations[\s\S]*?from public, anon, authenticated, service_role/i);
  assert.match(sql, /revoke insert, update, delete on table public\.learning_state from anon, authenticated/i);
  assert.match(sql, /grant select on table public\.learning_state to authenticated/i);
});

test("private-schema default privileges stay closed to public API roles", () => {
  const sql = readMigration("20261205113601_harden_private_schema_default_privileges.sql");

  assert.match(sql, /alter default privileges for role postgres in schema private\s+revoke all on tables from public, anon, authenticated/i);
  assert.match(sql, /alter default privileges for role postgres in schema private\s+revoke execute on functions from public, anon, authenticated/i);
});


test("private functions do not inherit PostgreSQL PUBLIC EXECUTE by default", () => {
  const sql = readMigration("20261205120500_close_public_default_function_execute.sql");
  assert.match(sql, /alter default privileges for role postgres\\s+revoke execute on functions from public/i);
  assert.match(sql, /alter default privileges for role postgres in schema private\\s+revoke execute on functions from anon, authenticated/i);
});
