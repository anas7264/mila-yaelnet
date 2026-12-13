import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { Client } from "pg";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error("DATABASE_URL is required.");

const USER_A = "10000000-0000-4000-8000-000000000001";
const USER_B = "10000000-0000-4000-8000-000000000002";
const EXP_A = "20000000-0000-4000-8000-000000000001";
const EXP_B = "20000000-0000-4000-8000-000000000002";
const DEVICE = "30000000-0000-4000-8000-000000000001";
const MUT_A = "40000000-0000-4000-8000-000000000001";
const MUT_B = "40000000-0000-4000-8000-000000000002";
const MUT_C = "40000000-0000-4000-8000-000000000003";
const PARAGRAPH = "50000000-0000-4000-8000-000000000001";
const db = new Client({ connectionString });

function expression(id, title = "Initial") {
  return {
    schemaVersion: 1, id, title,
    createdAt: "2026-12-13T10:00:00.000Z",
    updatedAt: "2026-12-13T10:00:00.000Z",
    paragraphsById: {
      [PARAGRAPH]: {
        schemaVersion: 1, id: PARAGRAPH, sourceText: "Intro paragraph.",
        contentRevision: 1,
        createdAt: "2026-12-13T10:00:00.000Z",
        updatedAt: "2026-12-13T10:00:00.000Z"
      }
    },
    paragraphOrder: [PARAGRAPH],
    progressByParagraphId: {
      [PARAGRAPH]: {
        paragraphId: PARAGRAPH, contentRevision: 1,
        status: "not_memorized", completedAt: null
      }
    }
  };
}
async function setUser(id) {
  await db.query("select set_config('request.jwt.claim.sub',$1,true)", [id]);
}
async function mutate(document, mutationId, revision) {
  const result = await db.query(
    "select public.mutate_expression_template($1::jsonb,$2::uuid,$3::uuid,1,$4::bigint,false) as result",
    [JSON.stringify(document), mutationId, DEVICE, revision]
  );
  return result.rows[0].result;
}
async function expectSqlState(promise, sqlState) {
  await assert.rejects(promise, error => {
    assert.equal(error.code, sqlState);
    return true;
  });
}

try {
  await db.connect();

  // Disposable CI database only. This schema is never linked to the production Supabase project.
  await db.query(`
    create role anon nologin;
    create role authenticated nologin;
    create role service_role nologin bypassrls;

    create schema auth;
    create publication supabase_realtime;
    create schema extensions;
    create schema private authorization postgres;
    -- Match the linked production project's pre-existing learning-sync ACL.
    grant usage on schema private to authenticated;

    create table auth.users (id uuid primary key);
    create function auth.uid() returns uuid language sql stable
      as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;

    grant usage on schema auth to public;
    grant execute on function auth.uid() to public;
    grant usage on schema extensions to public;
    grant usage on schema public to anon, authenticated, service_role;

    create table public.learning_state (
      user_id uuid primary key references auth.users(id),
      state jsonb not null
    );
    insert into auth.users(id) values
      ('10000000-0000-4000-8000-000000000001'),
      ('10000000-0000-4000-8000-000000000002');
    insert into public.learning_state values
      ('10000000-0000-4000-8000-000000000001', '{"mustRemain":"unchanged"}'::jsonb);
  `);

  // Match the production project's pgcrypto placement.
  await db.query("create extension if not exists pgcrypto with schema extensions");

  const defaultPrivileges = await readFile(
    new URL("../supabase/migrations/20261205113601_harden_private_schema_default_privileges.sql", import.meta.url),
    "utf8"
  );
  const closePublicExecute = await readFile(
    new URL("../supabase/migrations/20261205120516_close_public_default_function_execute.sql", import.meta.url),
    "utf8"
  );
  const expressionMigration = await readFile(
    new URL("../supabase/migrations/20261210160000_expression_templates_sync_schema.sql", import.meta.url),
    "utf8"
  );
  await db.query(defaultPrivileges);
  await db.query(closePublicExecute);
  await db.query(expressionMigration);

  const { rows: publication } = await db.query(`
    select exists (
      select 1 from pg_catalog.pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = 'expression_templates'
    ) as expression_table_published
  `);
  assert.equal(publication[0].expression_table_published, true, "expression table must be added to Supabase Realtime publication");

  const { rows: acl } = await db.query(`
    select
      has_function_privilege('authenticated',
        'public.mutate_expression_template(jsonb,uuid,uuid,integer,bigint,boolean)', 'EXECUTE') as public_rpc_authenticated,
      has_function_privilege('anon',
        'public.mutate_expression_template(jsonb,uuid,uuid,integer,bigint,boolean)', 'EXECUTE') as public_rpc_anon,
      has_function_privilege('authenticated',
        'private.mutate_expression_template_internal(jsonb,uuid,uuid,integer,bigint,boolean)', 'EXECUTE') as internal_rpc_authenticated,
      has_table_privilege('authenticated','public.expression_templates','SELECT') as table_select,
      has_table_privilege('authenticated','public.expression_templates','INSERT') as table_insert,
      has_table_privilege('authenticated','public.expression_templates','UPDATE') as table_update,
      has_table_privilege('authenticated','private.expression_template_mutations','SELECT') as ledger_select,
      has_schema_privilege('authenticated','private','USAGE') as private_schema_usage
  `);
  assert.deepEqual(acl[0], {
    public_rpc_authenticated: true,
    public_rpc_anon: false,
    internal_rpc_authenticated: false,
    table_select: true,
    table_insert: false,
    table_update: false,
    ledger_select: false,
    private_schema_usage: true
  });

  await db.query("begin");
  await db.query("set local role authenticated");
  await setUser(USER_A);

  const firstDocument = expression(EXP_A);
  const first = await mutate(firstDocument, MUT_A, 0);
  assert.equal(first.status, "saved");
  assert.equal(Number(first.revision), 1);

  const duplicate = await mutate(firstDocument, MUT_A, 0);
  assert.equal(duplicate.status, "duplicate");
  assert.equal(Number(duplicate.revision), 1);

  await db.query("savepoint mutation_id_reuse");
  await expectSqlState(
    mutate(expression(EXP_A, "Mutation payload changed"), MUT_A, 1),
    "22023"
  );
  await db.query("rollback to savepoint mutation_id_reuse");

  const updated = await mutate(expression(EXP_A, "Updated"), MUT_B, 1);
  assert.equal(updated.status, "saved");
  assert.equal(Number(updated.revision), 2);

  const stale = await mutate(expression(EXP_A, "Stale"), MUT_C, 1);
  assert.equal(stale.status, "conflict");
  assert.equal(Number(stale.revision), 2);

  const stored = await db.query(
    "select document->>'title' as title, revision from public.expression_templates where expression_id=$1",
    [EXP_A]
  );
  assert.equal(stored.rows[0].title, "Updated");
  assert.equal(Number(stored.rows[0].revision), 2);

  await db.query("savepoint direct_write_denied");
  await expectSqlState(
    db.query("update public.expression_templates set document='{}'::jsonb where expression_id=$1", [EXP_A]),
    "42501"
  );
  await db.query("rollback to savepoint direct_write_denied");

  await db.query("savepoint invalid_document");
  await expectSqlState(
    mutate({ ...firstDocument, paragraphOrder: [] }, "40000000-0000-4000-8000-000000000004", 2),
    "22023"
  );
  await db.query("rollback to savepoint invalid_document");

  await db.query("savepoint missing_auth");
  await setUser("");
  await expectSqlState(
    mutate(expression(EXP_B), "40000000-0000-4000-8000-000000000005", 0),
    "42501"
  );
  await db.query("rollback to savepoint missing_auth");
  await db.query("commit");

  await db.query("begin");
  await db.query("set local role authenticated");
  await setUser(USER_B);
  const invisible = await db.query("select expression_id from public.expression_templates");
  assert.equal(invisible.rowCount, 0, "RLS must hide the first account's rows");

  const secondUser = await mutate(
    expression(EXP_B, "User B"),
    "40000000-0000-4000-8000-000000000006",
    0
  );
  assert.equal(secondUser.status, "saved");
  await db.query("commit");

  const learningState = await db.query(
    "select state from public.learning_state where user_id=$1",
    [USER_A]
  );
  assert.deepEqual(learningState.rows[0].state, { mustRemain: "unchanged" });

  console.log("Expression PostgreSQL integration passed: isolated RPC, RLS, idempotency, revisions, direct-write denial, invalid document rejection, and learning_state isolation.");
} finally {
  await db.end();
}
