import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { Client } from "pg";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error("DATABASE_URL is required for the isolated PostgreSQL sync test.");

const USER_A = "10000000-0000-4000-8000-000000000001";
const USER_B = "10000000-0000-4000-8000-000000000002";
const DEVICE_A = "20000000-0000-4000-8000-000000000001";
const DEVICE_B = "20000000-0000-4000-8000-000000000002";
const MUTATION_A = "30000000-0000-4000-8000-000000000001";
const MUTATION_B = "30000000-0000-4000-8000-000000000002";
const MUTATION_C = "30000000-0000-4000-8000-000000000003";

const client = new Client({ connectionString, connectionTimeoutMillis: 10000 });

async function setSubject(subject) {
  await client.query("select set_config('request.jwt.claim.sub', $1, true)", [subject]);
}

async function callSync(state, expectedRevision, mutationId, deviceId, connection = client, schemaVersion = 1) {
  const { rows } = await connection.query(
    "select public.sync_learning_state($1::jsonb, $2::bigint, $3::uuid, $4::uuid, $5::integer) as result",
    [JSON.stringify(state), expectedRevision, mutationId, deviceId, schemaVersion]
  );
  return rows[0].result;
}

async function expectSqlState(promise, code, message) {
  await assert.rejects(promise, error => {
    assert.equal(error.code, code, message || error.message);
    return true;
  });
}

async function callQuota(connection = client) {
  const { rows } = await connection.query("select public.consume_gemini_ai_quota() as result");
  return rows[0].result;
}

try {
  await client.connect();

  // Minimal Supabase-compatible schema fixture. This database is ephemeral CI
  // PostgreSQL, not the connected production Supabase project.
  await client.query(`
    create role anon nologin;
    create role authenticated nologin;
    create role service_role nologin bypassrls;

    create schema auth;
    create schema private authorization postgres;

    alter default privileges for role postgres in schema public
      grant execute on functions to anon, authenticated, service_role;

    create table auth.users (id uuid primary key);

    create or replace function auth.uid()
    returns uuid
    language sql
    stable
    as $$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
    $$;

    grant usage on schema auth to public;
    grant execute on function auth.uid() to public;
    grant usage on schema public to anon, authenticated, service_role;

    create table public.learning_state (
      user_id uuid primary key references auth.users(id) on delete cascade,
      state jsonb not null default '{}'::jsonb check (jsonb_typeof(state) = 'object'),
      schema_version integer not null default 1 check (schema_version > 0),
      revision bigint not null default 0 check (revision >= 0),
      updated_at timestamptz not null default now(),
      updated_by_device_id uuid,
      last_mutation_id uuid
    );
    alter table public.learning_state enable row level security;
    create policy "Users can read their own learning state"
      on public.learning_state for select to authenticated
      using ((select auth.uid()) = user_id);

    create table private.learning_mutations (
      user_id uuid not null references auth.users(id) on delete cascade,
      mutation_id uuid not null,
      revision bigint not null check (revision > 0),
      device_id uuid,
      payload_hash text not null check (payload_hash ~ '^[0-9a-f]{32}$'),
      created_at timestamptz not null default now(),
      primary key (user_id, mutation_id)
    );
    alter table private.learning_mutations enable row level security;

    insert into auth.users(id) values
      ('10000000-0000-4000-8000-000000000001'::uuid),
      ('10000000-0000-4000-8000-000000000002'::uuid);
  `);

  const syncMigration = await readFile(
    new URL("../supabase/migrations/20261205093133_secure_learning_state_sync_entrypoint.sql", import.meta.url),
    "utf8"
  );
  const defaultPrivilegesMigration = await readFile(
    new URL("../supabase/migrations/20261205113601_harden_private_schema_default_privileges.sql", import.meta.url),
    "utf8"
  );
  const closePublicExecuteMigration = await readFile(
    new URL("../supabase/migrations/20261205120516_close_public_default_function_execute.sql", import.meta.url),
    "utf8"
  );
  await client.query(syncMigration);
  await client.query(defaultPrivilegesMigration);
  await client.query(closePublicExecuteMigration);

  const geminiQuotaMigration = await readFile(
    new URL("../supabase/migrations/20261215170000_create_gemini_ai_quota.sql", import.meta.url),
    "utf8"
  );
  await client.query(geminiQuotaMigration);

  const { rows: aclRows } = await client.query(`
    select
      has_function_privilege('authenticated', 'public.sync_learning_state(jsonb,bigint,uuid,uuid,integer)', 'EXECUTE') as authenticated_public_rpc,
      has_function_privilege('anon', 'public.sync_learning_state(jsonb,bigint,uuid,uuid,integer)', 'EXECUTE') as anon_public_rpc,
      has_function_privilege('authenticated', 'private.sync_learning_state_internal(jsonb,bigint,uuid,uuid,integer)', 'EXECUTE') as authenticated_internal_rpc,
      has_function_privilege('anon', 'private.sync_learning_state_internal(jsonb,bigint,uuid,uuid,integer)', 'EXECUTE') as anon_internal_rpc,
      has_table_privilege('authenticated', 'public.learning_state', 'INSERT') as authenticated_direct_insert,
      has_table_privilege('authenticated', 'public.learning_state', 'UPDATE') as authenticated_direct_update,
      has_table_privilege('authenticated', 'private.learning_mutations', 'SELECT') as authenticated_ledger_read,
      has_table_privilege('authenticated', 'private.learning_mutations', 'INSERT') as authenticated_ledger_insert,
      (select prosecdef from pg_proc where oid = 'public.sync_learning_state(jsonb,bigint,uuid,uuid,integer)'::regprocedure) as public_security_definer,
      (select prosecdef from pg_proc where oid = 'private.sync_learning_state_internal(jsonb,bigint,uuid,uuid,integer)'::regprocedure) as internal_security_definer,
      (select proconfig @> array['search_path=""'] from pg_proc where oid = 'private.sync_learning_state_internal(jsonb,bigint,uuid,uuid,integer)'::regprocedure) as internal_empty_search_path
  `);
  const acl = aclRows[0];
  assert.equal(acl.authenticated_public_rpc, true);
  assert.equal(acl.anon_public_rpc, false);
  assert.equal(acl.authenticated_internal_rpc, true);
  assert.equal(acl.anon_internal_rpc, false);
  assert.equal(acl.authenticated_direct_insert, false);
  assert.equal(acl.authenticated_direct_update, false);
  assert.equal(acl.authenticated_ledger_read, false);
  assert.equal(acl.authenticated_ledger_insert, false);
  assert.equal(acl.public_security_definer, false);
  assert.equal(acl.internal_security_definer, true);
  assert.equal(acl.internal_empty_search_path, true);

  // Gemini quota security and metering are tested against this disposable
  // PostgreSQL database, never against the connected production Supabase DB.
  const { rows: quotaAclRows } = await client.query(`
    select
      has_function_privilege('authenticated', 'public.consume_gemini_ai_quota()', 'EXECUTE') as auth_public_execute,
      has_function_privilege('anon', 'public.consume_gemini_ai_quota()', 'EXECUTE') as anon_public_execute,
      has_function_privilege('authenticated', 'private.consume_gemini_ai_quota_internal()', 'EXECUTE') as auth_internal_execute,
      has_table_privilege('authenticated', 'private.gemini_ai_usage', 'SELECT') as auth_user_table_read,
      has_table_privilege('authenticated', 'private.gemini_ai_global_usage', 'SELECT') as auth_global_table_read,
      has_table_privilege('service_role', 'private.gemini_ai_global_usage', 'SELECT') as service_global_table_read,
      (select relrowsecurity from pg_class where oid = 'private.gemini_ai_usage'::regclass) as user_table_rls,
      (select relrowsecurity from pg_class where oid = 'private.gemini_ai_global_usage'::regclass) as global_table_rls,
      (select prosecdef from pg_proc where oid = 'public.consume_gemini_ai_quota()'::regprocedure) as public_security_definer,
      (select prosecdef from pg_proc where oid = 'private.consume_gemini_ai_quota_internal()'::regprocedure) as internal_security_definer,
      (select proconfig @> array['search_path=""'] from pg_proc where oid = 'private.consume_gemini_ai_quota_internal()'::regprocedure) as internal_empty_search_path
  `);
  assert.deepEqual(quotaAclRows[0], {
    auth_public_execute: true,
    anon_public_execute: false,
    auth_internal_execute: true,
    auth_user_table_read: false,
    auth_global_table_read: false,
    service_global_table_read: false,
    user_table_rls: true,
    global_table_rls: true,
    public_security_definer: false,
    internal_security_definer: true,
    internal_empty_search_path: true
  });

  await client.query("begin");
  await client.query("set local role authenticated");
  await setSubject("");
  const unauthenticatedQuota = await callQuota();
  assert.equal(unauthenticatedQuota.allowed, false);
  assert.equal(unauthenticatedQuota.reason, "unauthenticated");
  await client.query("rollback");

  // One request is reserved; an immediate second request is blocked by the
  // per-user cooldown without incrementing either counter.
  await client.query("begin");
  await client.query("set local role authenticated");
  await setSubject(USER_A);
  const firstQuota = await callQuota();
  const cooldownQuota = await callQuota();
  assert.equal(firstQuota.allowed, true);
  assert.equal(firstQuota.remaining, 19);
  assert.equal(cooldownQuota.allowed, false);
  assert.equal(cooldownQuota.reason, "cooldown");
  await client.query("rollback");

  // A user's 20th reservation is allowed; the next request is denied even
  // after the cooldown window has elapsed.
  await client.query(`
    insert into private.gemini_ai_usage (user_id, usage_date, request_count, last_request_at)
    values ($1, (pg_catalog.timezone('UTC', pg_catalog.now()))::date, 19, pg_catalog.now() - interval '2 seconds')
    on conflict (user_id, usage_date) do update
      set request_count = 19, last_request_at = pg_catalog.now() - interval '2 seconds'
  `, [USER_A]);
  await client.query("begin");
  await client.query("set local role authenticated");
  await setSubject(USER_A);
  const twentiethQuota = await callQuota();
  assert.equal(twentiethQuota.allowed, true);
  assert.equal(twentiethQuota.remaining, 0);
  await client.query("commit");
  await client.query(`
    update private.gemini_ai_usage
       set last_request_at = pg_catalog.now() - interval '2 seconds'
     where user_id = $1 and usage_date = (pg_catalog.timezone('UTC', pg_catalog.now()))::date
  `, [USER_A]);
  await client.query("begin");
  await client.query("set local role authenticated");
  await setSubject(USER_A);
  const userLimitQuota = await callQuota();
  assert.equal(userLimitQuota.allowed, false);
  assert.equal(userLimitQuota.reason, "daily_limit");
  await client.query("commit");

  // The project ceiling is global across accounts. Race two authenticated
  // users against the final slot: exactly one may reserve it.
  await client.query(`
    insert into private.gemini_ai_global_usage (usage_date, request_count)
    values ((pg_catalog.timezone('UTC', pg_catalog.now()))::date, 99)
    on conflict (usage_date) do update set request_count = 99, updated_at = pg_catalog.now()
  `);
  await client.query(`
    insert into private.gemini_ai_usage (user_id, usage_date, request_count, last_request_at)
    values
      ($1, (pg_catalog.timezone('UTC', pg_catalog.now()))::date, 0, null),
      ($2, (pg_catalog.timezone('UTC', pg_catalog.now()))::date, 0, null)
    on conflict (user_id, usage_date) do update set request_count = 0, last_request_at = null
  `, [USER_A, USER_B]);

  async function reserveQuotaConcurrently(userId) {
    const connection = new Client({ connectionString, connectionTimeoutMillis: 10000 });
    await connection.connect();
    try {
      await connection.query("begin");
      await connection.query("set local role authenticated");
      await connection.query("select set_config('request.jwt.claim.sub', $1, true)", [userId]);
      const result = await callQuota(connection);
      await connection.query("commit");
      return result;
    } catch (error) {
      await connection.query("rollback");
      throw error;
    } finally {
      await connection.end();
    }
  }
  const globalRace = await Promise.all([
    reserveQuotaConcurrently(USER_A),
    reserveQuotaConcurrently(USER_B)
  ]);
  assert.deepEqual(
    globalRace.map(result => result.allowed ? "allowed" : result.reason).sort(),
    ["allowed", "global_daily_limit"],
    "the project-wide ceiling must be atomic across different users"
  );
  const { rows: globalUsageRows } = await client.query(`
    select request_count from private.gemini_ai_global_usage
     where usage_date = (pg_catalog.timezone('UTC', pg_catalog.now()))::date
  `);
  assert.equal(globalUsageRows[0].request_count, 100);

  await client.query("begin");
  await client.query("set local role authenticated");
  await setSubject(USER_A);

  const payloadA = { version: 3, progress: { wordA: { attempts: 1, correct: 1 } } };
  const saved = await callSync(payloadA, 0, MUTATION_A, DEVICE_A);
  assert.equal(saved.status, "saved");
  assert.equal(Number(saved.revision), 1);
  assert.deepEqual(saved.state, payloadA);

  const duplicate = await callSync(payloadA, 0, MUTATION_A, DEVICE_A);
  assert.equal(duplicate.status, "duplicate");
  assert.equal(Number(duplicate.revision), 1);

  await client.query("savepoint reused_mutation");
  await expectSqlState(
    callSync({ version: 3, changed: true }, 1, MUTATION_A, DEVICE_A),
    "22023",
    "reusing a mutation ID with a different payload must fail"
  );
  await client.query("rollback to savepoint reused_mutation");

  const stale = await callSync({ version: 3, stale: true }, 0, MUTATION_B, DEVICE_A);
  assert.equal(stale.status, "conflict");
  assert.equal(Number(stale.revision), 1);
  assert.deepEqual(stale.state, payloadA);

  // Reject malformed or abusive RPC arguments before changing the learner row.
  async function assertInvalidSyncInput(state, expectedRevision, mutationId, schemaVersion = 1) {
    await client.query("savepoint invalid_sync_input");
    await expectSqlState(
      callSync(state, expectedRevision, mutationId, DEVICE_A, client, schemaVersion),
      "22023",
      "invalid sync input must be rejected"
    );
    await client.query("rollback to savepoint invalid_sync_input");
  }

  await assertInvalidSyncInput(null, 1, MUTATION_B);
  await assertInvalidSyncInput([], 1, MUTATION_B);
  await assertInvalidSyncInput({ version: 3 }, -1, MUTATION_B);
  await assertInvalidSyncInput({ version: 3 }, null, MUTATION_B);
  await assertInvalidSyncInput({ version: 3 }, 1, null);
  await assertInvalidSyncInput({ version: 3 }, 1, MUTATION_B, 0);
  await assertInvalidSyncInput({ version: 3, oversized: "x".repeat(2_100_000) }, 1, MUTATION_B);

  const { rows: unchangedAfterInvalidInputs } = await client.query(
    "select revision, state from public.learning_state where user_id = $1",
    [USER_A]
  );
  assert.equal(Number(unchangedAfterInvalidInputs[0].revision), 1);
  assert.deepEqual(unchangedAfterInvalidInputs[0].state, payloadA);

  await client.query("savepoint direct_write_denial");
  await expectSqlState(
    client.query("update public.learning_state set state = '{}'::jsonb where user_id = $1", [USER_A]),
    "42501",
    "authenticated clients must not write directly to learning_state"
  );
  await client.query("rollback to savepoint direct_write_denial");

  await setSubject(USER_B);
  const savedB = await callSync({ version: 3, progress: { wordB: { attempts: 1 } } }, 0, MUTATION_C, DEVICE_B);
  assert.equal(savedB.status, "saved");
  const ownRowsB = await client.query("select user_id from public.learning_state order by user_id");
  assert.equal(ownRowsB.rowCount, 1);
  assert.equal(ownRowsB.rows[0].user_id, USER_B);

  await setSubject(USER_A);
  const ownRowsA = await client.query("select user_id from public.learning_state");
  assert.equal(ownRowsA.rowCount, 1);
  assert.equal(ownRowsA.rows[0].user_id, USER_A);

  await client.query("savepoint missing_subject");
  await setSubject("");
  await expectSqlState(
    callSync({ version: 3 }, 0, "30000000-0000-4000-8000-000000000004", DEVICE_A),
    "42501",
    "the internal function must reject a missing authenticated subject"
  );
  await client.query("rollback to savepoint missing_subject");
  await client.query("rollback");

  await client.query("begin");
  await client.query("set local role anon");
  await setSubject(USER_A);
  await expectSqlState(
    callSync({ version: 3 }, 0, "30000000-0000-4000-8000-000000000005", DEVICE_A),
    "42501",
    "anon must not have EXECUTE on the public sync RPC"
  );
  await client.query("rollback");

  // Two independent authenticated device connections race the same revision.
  // Advisory locking plus optimistic revision checks must allow exactly one
  // write and return a conflict for the other.
  const concurrentPayloads = [
    { version: 3, device: "A", progress: { wordA: { attempts: 2 } } },
    { version: 3, device: "B", progress: { wordA: { attempts: 3 } } }
  ];
  const raceIds = [
    "30000000-0000-4000-8000-000000000006",
    "30000000-0000-4000-8000-000000000007"
  ];
  const raceDevices = [DEVICE_A, DEVICE_B];

  async function sendFromDevice(index) {
    const connection = new Client({ connectionString, connectionTimeoutMillis: 10000 });
    await connection.connect();
    try {
      await connection.query("begin");
      await connection.query("set local role authenticated");
      await connection.query("select set_config('request.jwt.claim.sub', $1, true)", [USER_A]);
      const result = await callSync(
        concurrentPayloads[index], 0, raceIds[index], raceDevices[index], connection
      );
      await connection.query("commit");
      return result;
    } catch (error) {
      await connection.query("rollback");
      throw error;
    } finally {
      await connection.end();
    }
  }

  const raceResults = await Promise.all([sendFromDevice(0), sendFromDevice(1)]);
  assert.deepEqual(
    raceResults.map(result => result.status).sort(),
    ["conflict", "saved"],
    "only one concurrent mutation can consume a given revision"
  );
  const { rows: raceStateRows } = await client.query(
    "select revision, state from public.learning_state where user_id = $1",
    [USER_A]
  );
  assert.equal(raceStateRows.length, 1);
  assert.equal(Number(raceStateRows[0].revision), 1);
  assert.equal(raceStateRows[0].state.version, 3);
  assert.ok(["A", "B"].includes(raceStateRows[0].state.device));
  assert.ok([2, 3].includes(raceStateRows[0].state.progress.wordA.attempts));

  // The isolated database is disposable; remove only the synthetic test rows.
  await client.query("delete from private.learning_mutations where user_id in ($1, $2)", [USER_A, USER_B]);
  await client.query("delete from public.learning_state where user_id in ($1, $2)", [USER_A, USER_B]);

  await client.query(`
    create table private.qa_default_privilege_probe(id integer);
    create function private.qa_default_function_probe()
    returns integer language sql as $body$ select 1 $body$;
    create function public.qa_default_function_probe()
    returns integer language sql as $body$ select 1 $body$;
  `);
  const { rows: defaultRows } = await client.query(`
    select
      has_table_privilege('anon', 'private.qa_default_privilege_probe', 'SELECT') as anon_table_read,
      has_table_privilege('authenticated', 'private.qa_default_privilege_probe', 'SELECT') as auth_table_read,
      has_function_privilege('anon', 'private.qa_default_function_probe()', 'EXECUTE') as anon_function_execute,
      has_function_privilege('authenticated', 'private.qa_default_function_probe()', 'EXECUTE') as auth_function_execute,
      has_function_privilege('service_role', 'private.qa_default_function_probe()', 'EXECUTE') as service_function_execute,
      has_function_privilege('anon', 'public.qa_default_function_probe()', 'EXECUTE') as anon_public_function_execute,
      has_function_privilege('authenticated', 'public.qa_default_function_probe()', 'EXECUTE') as auth_public_function_execute
  `);
  assert.deepEqual(defaultRows[0], {
    anon_table_read: false,
    auth_table_read: false,
    anon_function_execute: false,
    auth_function_execute: false,
    service_function_execute: false,
    anon_public_function_execute: true,
    auth_public_function_execute: true
  });
  await client.query("drop function private.qa_default_function_probe()");
  await client.query("drop function public.qa_default_function_probe()");
  await client.query("drop table private.qa_default_privilege_probe");

  // Apply the production quota migration to this disposable PostgreSQL 17
  // database. The migration is additive and all synthetic usage rows are
  // deleted after exercising actual roles and auth.uid().
  const geminiQuotaMigration = await readFile(
    new URL("../supabase/migrations/20261215170000_create_gemini_ai_quota.sql", import.meta.url),
    "utf8"
  );
  await client.query(geminiQuotaMigration);

  const { rows: quotaAclRows } = await client.query(
    "select has_function_privilege('anon', 'public.consume_gemini_ai_quota()', 'EXECUTE') as anon_public_execute, " +
    "has_function_privilege('authenticated', 'public.consume_gemini_ai_quota()', 'EXECUTE') as auth_public_execute, " +
    "has_table_privilege('authenticated', 'private.gemini_ai_usage', 'SELECT') as auth_table_read, " +
    "(select prosecdef from pg_proc where oid = 'private.consume_gemini_ai_quota_internal()'::regprocedure) as internal_is_definer, " +
    "(select prosecdef from pg_proc where oid = 'public.consume_gemini_ai_quota()'::regprocedure) as public_is_definer, " +
    "(select proconfig from pg_proc where oid = 'private.consume_gemini_ai_quota_internal()'::regprocedure) as internal_config"
  );
  assert.deepEqual({
    anon_public_execute: quotaAclRows[0].anon_public_execute,
    auth_public_execute: quotaAclRows[0].auth_public_execute,
    auth_table_read: quotaAclRows[0].auth_table_read,
    internal_is_definer: quotaAclRows[0].internal_is_definer,
    public_is_definer: quotaAclRows[0].public_is_definer,
    internal_config: quotaAclRows[0].internal_config
  }, {
    anon_public_execute: false,
    auth_public_execute: true,
    auth_table_read: false,
    internal_is_definer: true,
    public_is_definer: false,
    internal_config: ["search_path=\"\""]
  });

  async function consumeGeminiQuota(subject) {
    await client.query("begin");
    try {
      await client.query("set local role authenticated");
      await setSubject(subject);
      const { rows } = await client.query("select public.consume_gemini_ai_quota() as result");
      await client.query("commit");
      return rows[0].result;
    } catch (error) {
      await client.query("rollback");
      throw error;
    }
  }

  const firstGeminiReservation = await consumeGeminiQuota(USER_A);
  assert.equal(firstGeminiReservation.allowed, true, "first authenticated Gemini reservation is allowed");
  assert.equal(firstGeminiReservation.remaining, 19);
  const cooldownReservation = await consumeGeminiQuota(USER_A);
  assert.equal(cooldownReservation.allowed, false, "rapid Gemini calls are throttled");
  assert.equal(cooldownReservation.reason, "cooldown");

  for (let index = 1; index < 20; index += 1) {
    await client.query(
      "update private.gemini_ai_usage set last_request_at = pg_catalog.now() - interval '2 seconds' where user_id = $1 and usage_date = pg_catalog.timezone('UTC', pg_catalog.now())::date",
      [USER_A]
    );
    const reservation = await consumeGeminiQuota(USER_A);
    assert.equal(reservation.allowed, true, "daily quota allows reservation " + (index + 1));
  }
  await client.query(
    "update private.gemini_ai_usage set last_request_at = pg_catalog.now() - interval '2 seconds' where user_id = $1 and usage_date = pg_catalog.timezone('UTC', pg_catalog.now())::date",
    [USER_A]
  );
  const overQuota = await consumeGeminiQuota(USER_A);
  assert.equal(overQuota.allowed, false);
  assert.equal(overQuota.reason, "daily_limit");
  assert.equal(overQuota.remaining, 0);

  // A different auth.uid() receives an independent allowance.
  const secondUserReservation = await consumeGeminiQuota(USER_B);
  assert.equal(secondUserReservation.allowed, true);
  await client.query("begin");
  await client.query("set local role authenticated");
  await setSubject(USER_A);
  await expectSqlState(
    client.query("select * from private.gemini_ai_usage"),
    "42501",
    "authenticated users cannot read the private quota table"
  );
  await client.query("rollback");

  await client.query("begin");
  await client.query("set local role anon");
  await setSubject(USER_A);
  await expectSqlState(
    client.query("select public.consume_gemini_ai_quota()"),
    "42501",
    "anonymous users cannot execute the Gemini quota RPC"
  );
  await client.query("rollback");

  await client.query("delete from private.gemini_ai_usage where user_id in ($1, $2)", [USER_A, USER_B]);

  console.log("Supabase PostgreSQL integration passed: sync RPC/RLS/idempotency plus Gemini quota auth.uid ownership, private-table isolation, one-second cooldown, independent user counters, and 20-request UTC daily cap.");
} finally {
  await client.end();
}
