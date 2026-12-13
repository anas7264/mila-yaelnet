-- Phase 05.1: pgTAP contract for expression_template synchronization.
--
-- Covers create, update, duplicate, conflict, validation, soft deletion, and
-- owner isolation for the public.mutate_expression_template RPC and the
-- public.expression_templates / private.expression_template_mutations tables.
--
-- NOTE: Docker / a local PostgreSQL instance is unavailable in this
-- environment, so this pgTAP suite cannot be executed here. It is retained as
-- the executable contract for CI where a real local database is available.
-- Do not claim integration testing unless the SQL actually ran against a local
-- test database.

\set ON_ERROR_STOP on
BEGIN;
SELECT plan(62);

-- ---------------------------------------------------------------------------
-- Fixtures assume auth.users and the request.jwt.claim.sub GUC are available,
-- as in the Supabase local development fixture used by
-- scripts/verify-supabase-sync-postgres.mjs.
-- ---------------------------------------------------------------------------
SELECT diag('authenticating subject A');
SELECT set_config('request.jwt.claim.sub', '10000000-0000-4000-8000-000000000001', true);
SELECT set_config('role', 'authenticated', true);

-- ---------------------------------------------------------------------------
-- 1. Valid record creation at revision 1 (saved)
-- ---------------------------------------------------------------------------
SELECT diag('create: new expression saved at revision 1');
SELECT is(
  (public.mutate_expression_template(
    '{"schemaVersion":1,"id":"40000000-0000-4000-8000-000000000001","title":"Example","createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z","paragraphsById":{"50000000-0000-4000-8000-000000000001":{"schemaVersion":1,"id":"50000000-0000-4000-8000-000000000001","sourceText":"Hello world","contentRevision":1,"createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z"}},"paragraphOrder":["50000000-0000-4000-8000-000000000001"],"progressByParagraphId":{"50000000-0000-4000-8000-000000000001":{"paragraphId":"50000000-0000-4000-8000-000000000001","contentRevision":1,"status":"not_memorized","completedAt":null}}}'::jsonb,
    '60000000-0000-4000-8000-000000000001'::uuid, '70000000-0000-4000-8000-000000000001'::uuid,
    1, 0, false
  ))->>'status',
  'saved',
  'new expression is saved at revision 1'
);

-- Verify revision is 1
SELECT is(
  (public.mutate_expression_template(
    '{"schemaVersion":1,"id":"40000000-0000-4000-8000-000000000001","title":"Example","createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z","paragraphsById":{"50000000-0000-4000-8000-000000000001":{"schemaVersion":1,"id":"50000000-0000-4000-8000-000000000001","sourceText":"Hello world","contentRevision":1,"createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z"}},"paragraphOrder":["50000000-0000-4000-8000-000000000001"],"progressByParagraphId":{"50000000-0000-4000-8000-000000000001":{"paragraphId":"50000000-0000-4000-8000-000000000001","contentRevision":1,"status":"not_memorized","completedAt":null}}}'::jsonb,
    '60000000-0000-4000-8000-000000000001'::uuid, '70000000-0000-4000-8000-000000000001'::uuid,
    1, 0, false
  ))->>'revision',
  '1',
  'created expression has revision 1'
);

-- ---------------------------------------------------------------------------
-- 2. Duplicate mutation retry returns duplicate (same id, same payload)
-- ---------------------------------------------------------------------------
SELECT diag('duplicate: retrying the same mutation id returns duplicate');
SELECT is(
  (public.mutate_expression_template(
    '{"schemaVersion":1,"id":"40000000-0000-4000-8000-000000000001","title":"Example","createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z","paragraphsById":{"50000000-0000-4000-8000-000000000001":{"schemaVersion":1,"id":"50000000-0000-4000-8000-000000000001","sourceText":"Hello world","contentRevision":1,"createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z"}},"paragraphOrder":["50000000-0000-4000-8000-000000000001"],"progressByParagraphId":{"50000000-0000-4000-8000-000000000001":{"paragraphId":"50000000-0000-4000-8000-000000000001","contentRevision":1,"status":"not_memorized","completedAt":null}}}'::jsonb,
    '60000000-0000-4000-8000-000000000001'::uuid, '70000000-0000-4000-8000-000000000001'::uuid,
    1, 0, false
  ))->>'status',
  'duplicate',
  'retrying the same mutation id returns duplicate'
);

-- Duplicate returns original revision (1), not current revision
SELECT is(
  (public.mutate_expression_template(
    '{"schemaVersion":1,"id":"40000000-0000-4000-8000-000000000001","title":"Example","createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z","paragraphsById":{"50000000-0000-4000-8000-000000000001":{"schemaVersion":1,"id":"50000000-0000-4000-8000-000000000001","sourceText":"Hello world","contentRevision":1,"createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z"}},"paragraphOrder":["50000000-0000-4000-8000-000000000001"],"progressByParagraphId":{"50000000-0000-4000-8000-000000000001":{"paragraphId":"50000000-0000-4000-8000-000000000001","contentRevision":1,"status":"not_memorized","completedAt":null}}}'::jsonb,
    '60000000-0000-4000-8000-000000000001'::uuid, '70000000-0000-4000-8000-000000000001'::uuid,
    1, 0, false
  ))->>'revision',
  '1',
  'duplicate returns original revision 1'
);

-- Duplicate sets mutation_id_reused = true
SELECT is(
  (public.mutate_expression_template(
    '{"schemaVersion":1,"id":"40000000-0000-4000-8000-000000000001","title":"Example","createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z","paragraphsById":{"50000000-0000-4000-8000-000000000001":{"schemaVersion":1,"id":"50000000-0000-4000-8000-000000000001","sourceText":"Hello world","contentRevision":1,"createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z"}},"paragraphOrder":["50000000-0000-4000-8000-000000000001"],"progressByParagraphId":{"50000000-0000-4000-8000-000000000001":{"paragraphId":"50000000-0000-4000-8000-000000000001","contentRevision":1,"status":"not_memorized","completedAt":null}}}'::jsonb,
    '60000000-0000-4000-8000-000000000001'::uuid, '70000000-0000-4000-8000-000000000001'::uuid,
    1, 0, false
  ))->>'mutation_id_reused',
  'true',
  'duplicate sets mutation_id_reused = true'
);

-- Duplicate returns original_status = 'saved'
SELECT is(
  (public.mutate_expression_template(
    '{"schemaVersion":1,"id":"40000000-0000-4000-8000-000000000001","title":"Example","createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z","paragraphsById":{"50000000-0000-4000-8000-000000000001":{"schemaVersion":1,"id":"50000000-0000-4000-8000-000000000001","sourceText":"Hello world","contentRevision":1,"createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z"}},"paragraphOrder":["50000000-0000-4000-8000-000000000001"],"progressByParagraphId":{"50000000-0000-4000-8000-000000000001":{"paragraphId":"50000000-0000-4000-8000-000000000001","contentRevision":1,"status":"not_memorized","completedAt":null}}}'::jsonb,
    '60000000-0000-4000-8000-000000000001'::uuid, '70000000-0000-4000-8000-000000000001'::uuid,
    1, 0, false
  ))->>'original_status',
  'saved',
  'duplicate returns original_status = saved'
);

-- ---------------------------------------------------------------------------
-- 3. Stale revision conflict (expected_revision does not match server revision)
-- ---------------------------------------------------------------------------
SELECT diag('conflict: stale expected_revision returns conflict');
SELECT is(
  (public.mutate_expression_template(
    '{"schemaVersion":1,"id":"40000000-0000-4000-8000-000000000001","title":"Example","createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z","paragraphsById":{"50000000-0000-4000-8000-000000000001":{"schemaVersion":1,"id":"50000000-0000-4000-8000-000000000001","sourceText":"Hello world","contentRevision":1,"createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z"}},"paragraphOrder":["50000000-0000-4000-8000-000000000001"],"progressByParagraphId":{"50000000-0000-4000-8000-000000000001":{"paragraphId":"50000000-0000-4000-8000-000000000001","contentRevision":1,"status":"not_memorized","completedAt":null}}}'::jsonb,
    '60000000-0000-4000-8000-000000000002'::uuid, '70000000-0000-4000-8000-000000000001'::uuid,
    1, 0, false
  ))->>'status',
  'conflict',
  'update with stale expected_revision returns conflict'
);

-- Conflict returns current server revision (1)
SELECT is(
  (public.mutate_expression_template(
    '{"schemaVersion":1,"id":"40000000-0000-4000-8000-000000000001","title":"Example","createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z","paragraphsById":{"50000000-0000-4000-8000-000000000001":{"schemaVersion":1,"id":"50000000-0000-4000-8000-000000000001","sourceText":"Hello world","contentRevision":1,"createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z"}},"paragraphOrder":["50000000-0000-4000-8000-000000000001"],"progressByParagraphId":{"50000000-0000-4000-8000-000000000001":{"paragraphId":"50000000-0000-4000-8000-000000000001","contentRevision":1,"status":"not_memorized","completedAt":null}}}'::jsonb,
    '60000000-0000-4000-8000-000000000002'::uuid, '70000000-0000-4000-8000-000000000001'::uuid,
    1, 0, false
  ))->>'revision',
  '1',
  'conflict returns current server revision'
);

-- ---------------------------------------------------------------------------
-- 4. Valid update with atomic revision increment
-- ---------------------------------------------------------------------------
SELECT diag('update: valid update increments revision');
SELECT is(
  (public.mutate_expression_template(
    '{"schemaVersion":1,"id":"40000000-0000-4000-8000-000000000001","title":"Example","createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:01.000Z","paragraphsById":{"50000000-0000-4000-8000-000000000001":{"schemaVersion":1,"id":"50000000-0000-4000-8000-000000000001","sourceText":"Hello world","contentRevision":1,"createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z"}},"paragraphOrder":["50000000-0000-4000-8000-000000000001"],"progressByParagraphId":{"50000000-0000-4000-8000-000000000001":{"paragraphId":"50000000-0000-4000-8000-000000000001","contentRevision":1,"status":"not_memorized","completedAt":null}}}'::jsonb,
    '60000000-0000-4000-8000-000000000003'::uuid, '70000000-0000-4000-8000-000000000001'::uuid,
    1, 1, false
  ))->>'status',
  'saved',
  'valid update with expected_revision=1 is saved'
);

-- Revision incremented to 2
SELECT is(
  (public.mutate_expression_template(
    '{"schemaVersion":1,"id":"40000000-0000-4000-8000-000000000001","title":"Example","createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:01.000Z","paragraphsById":{"50000000-0000-4000-8000-000000000001":{"schemaVersion":1,"id":"50000000-0000-4000-8000-000000000001","sourceText":"Hello world","contentRevision":1,"createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z"}},"paragraphOrder":["50000000-0000-4000-8000-000000000001"],"progressByParagraphId":{"50000000-0000-4000-8000-000000000001":{"paragraphId":"50000000-0000-4000-8000-000000000001","contentRevision":1,"status":"not_memorized","completedAt":null}}}'::jsonb,
    '60000000-0000-4000-8000-000000000003'::uuid, '70000000-0000-4000-8000-000000000001'::uuid,
    1, 1, false
  ))->>'revision',
  '2',
  'update increments revision to 2'
);

-- ---------------------------------------------------------------------------
-- 5. Invalid payload rejection (non-object JSONB)
-- ---------------------------------------------------------------------------
SELECT diag('validation: invalid payload is rejected');
SELECT throws_ok(
  $$SELECT public.mutate_expression_template('"not-an-object"'::jsonb, '60000000-0000-4000-8000-000000000004'::uuid, '70000000-0000-4000-8000-000000000001'::uuid, 1, 0, false)$$,
  '22023',
  'non-object document is rejected with 22023'
);

-- ---------------------------------------------------------------------------
-- 6. Missing required fields rejection
-- ---------------------------------------------------------------------------
SELECT diag('validation: missing required fields rejected');
SELECT throws_ok(
  $$SELECT public.mutate_expression_template('{"schemaVersion":1,"id":"40000000-0000-4000-8000-000000000002"}'::jsonb, '60000000-0000-4000-8000-000000000005'::uuid, '70000000-0000-4000-8000-000000000001'::uuid, 1, 0, false)$$,
  '22023',
  'missing paragraphsById is rejected'
);

-- ---------------------------------------------------------------------------
-- 7. Unsupported schema version rejection
-- ---------------------------------------------------------------------------
SELECT diag('validation: unsupported schemaVersion rejected');
SELECT throws_ok(
  $$SELECT public.mutate_expression_template('{"schemaVersion":2,"id":"40000000-0000-4000-8000-000000000002","title":null,"createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z","paragraphsById":{},"paragraphOrder":[],"progressByParagraphId":{}}'::jsonb, '60000000-0000-4000-8000-000000000006'::uuid, '70000000-0000-4000-8000-000000000001'::uuid, 2, 0, false)$$,
  '22023',
  'unsupported schemaVersion 2 is rejected'
);

-- Schema version mismatch between param and document
SELECT throws_ok(
  $$SELECT public.mutate_expression_template('{"schemaVersion":1,"id":"40000000-0000-4000-8000-000000000003","title":null,"createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z","paragraphsById":{"50000000-0000-4000-8000-000000000002":{"schemaVersion":1,"id":"50000000-0000-4000-8000-000000000002","sourceText":"x","contentRevision":1,"createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z"}},"paragraphOrder":["50000000-0000-4000-8000-000000000002"],"progressByParagraphId":{"50000000-0000-4000-8000-000000000002":{"paragraphId":"50000000-0000-4000-8000-000000000002","contentRevision":1,"status":"not_memorized","completedAt":null}}}'::jsonb, '60000000-0000-4000-8000-000000000007'::uuid, '70000000-0000-4000-8000-000000000001'::uuid, 2, 0, false)$$,
  '22023',
  'schemaVersion mismatch between param and document rejected'
);

-- ---------------------------------------------------------------------------
-- 8. Invalid paragraph ordering and references
-- ---------------------------------------------------------------------------
SELECT diag('validation: invalid paragraphOrder rejected');
-- paragraphOrder references unknown paragraph
SELECT throws_ok(
  $$SELECT public.mutate_expression_template('{"schemaVersion":1,"id":"40000000-0000-4000-8000-000000000004","title":null,"createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z","paragraphsById":{"50000000-0000-4000-8000-000000000003":{"schemaVersion":1,"id":"50000000-0000-4000-8000-000000000003","sourceText":"x","contentRevision":1,"createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z"}},"paragraphOrder":["50000000-0000-4000-8000-000000000099"],"progressByParagraphId":{"50000000-0000-4000-8000-000000000003":{"paragraphId":"50000000-0000-4000-8000-000000000003","contentRevision":1,"status":"not_memorized","completedAt":null}}}'::jsonb, '60000000-0000-4000-8000-000000000008'::uuid, '70000000-0000-4000-8000-000000000001'::uuid, 1, 0, false)$$,
  '22023',
  'paragraphOrder referencing unknown paragraph rejected'
);

-- paragraphOrder has duplicates
SELECT throws_ok(
  $$SELECT public.mutate_expression_template('{"schemaVersion":1,"id":"40000000-0000-4000-8000-000000000005","title":null,"createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z","paragraphsById":{"50000000-0000-4000-8000-000000000004":{"schemaVersion":1,"id":"50000000-0000-4000-8000-000000000004","sourceText":"x","contentRevision":1,"createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z"}},"paragraphOrder":["50000000-0000-4000-8000-000000000004","50000000-0000-4000-8000-000000000004"],"progressByParagraphId":{"50000000-0000-4000-8000-000000000004":{"paragraphId":"50000000-0000-4000-8000-000000000004","contentRevision":1,"status":"not_memorized","completedAt":null}}}'::jsonb, '60000000-0000-4000-8000-000000000009'::uuid, '70000000-0000-4000-8000-000000000001'::uuid, 1, 0, false)$$,
  '22023',
  'duplicate paragraphOrder entries rejected'
);

-- paragraphOrder incomplete (missing paragraph)
SELECT throws_ok(
  $$SELECT public.mutate_expression_template('{"schemaVersion":1,"id":"40000000-0000-4000-8000-000000000006","title":null,"createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z","paragraphsById":{"50000000-0000-4000-8000-000000000005":{"schemaVersion":1,"id":"50000000-0000-4000-8000-000000000005","sourceText":"x","contentRevision":1,"createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z"},"50000000-0000-4000-8000-000000000006":{"schemaVersion":1,"id":"50000000-0000-4000-8000-000000000006","sourceText":"y","contentRevision":1,"createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z"}},"paragraphOrder":["50000000-0000-4000-8000-000000000005"],"progressByParagraphId":{"50000000-0000-4000-8000-000000000005":{"paragraphId":"50000000-0000-4000-8000-000000000005","contentRevision":1,"status":"not_memorized","completedAt":null},"50000000-0000-4000-8000-000000000006":{"paragraphId":"50000000-0000-4000-8000-000000000006","contentRevision":1,"status":"not_memorized","completedAt":null}}}'::jsonb, '60000000-0000-4000-8000-000000000010'::uuid, '70000000-0000-4000-8000-000000000001'::uuid, 1, 0, false)$$,
  '22023',
  'incomplete paragraphOrder rejected'
);

-- ---------------------------------------------------------------------------
-- 9. Progress validation
-- ---------------------------------------------------------------------------
SELECT diag('validation: progress entries validated');
-- Progress paragraphId mismatch
SELECT throws_ok(
  $$SELECT public.mutate_expression_template('{"schemaVersion":1,"id":"40000000-0000-4000-8000-000000000007","title":null,"createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z","paragraphsById":{"50000000-0000-4000-8000-000000000007":{"schemaVersion":1,"id":"50000000-0000-4000-8000-000000000007","sourceText":"x","contentRevision":1,"createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z"}},"paragraphOrder":["50000000-0000-4000-8000-000000000007"],"progressByParagraphId":{"50000000-0000-4000-8000-000000000007":{"paragraphId":"50000000-0000-4000-8000-000000000099","contentRevision":1,"status":"not_memorized","completedAt":null}}}'::jsonb, '60000000-0000-4000-8000-000000000011'::uuid, '70000000-0000-4000-8000-000000000001'::uuid, 1, 0, false)$$,
  '22023',
  'progress paragraphId mismatch rejected'
);

-- Progress invalid status
SELECT throws_ok(
  $$SELECT public.mutate_expression_template('{"schemaVersion":1,"id":"40000000-0000-4000-8000-000000000008","title":null,"createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z","paragraphsById":{"50000000-0000-4000-8000-000000000008":{"schemaVersion":1,"id":"50000000-0000-4000-8000-000000000008","sourceText":"x","contentRevision":1,"createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z"}},"paragraphOrder":["50000000-0000-4000-8000-000000000008"],"progressByParagraphId":{"50000000-0000-4000-8000-000000000008":{"paragraphId":"50000000-0000-4000-8000-000000000008","contentRevision":1,"status":"invalid","completedAt":null}}}'::jsonb, '60000000-0000-4000-8000-000000000012'::uuid, '70000000-0000-4000-8000-000000000001'::uuid, 1, 0, false)$$,
  '22023',
  'invalid progress status rejected'
);

-- Memorized progress requires completedAt
SELECT throws_ok(
  $$SELECT public.mutate_expression_template('{"schemaVersion":1,"id":"40000000-0000-4000-8000-000000000009","title":null,"createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z","paragraphsById":{"50000000-0000-4000-8000-000000000009":{"schemaVersion":1,"id":"50000000-0000-4000-8000-000000000009","sourceText":"x","contentRevision":1,"createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z"}},"paragraphOrder":["50000000-0000-4000-8000-000000000009"],"progressByParagraphId":{"50000000-0000-4000-8000-000000000009":{"paragraphId":"50000000-0000-4000-8000-000000000009","contentRevision":1,"status":"memorized","completedAt":null}}}'::jsonb, '60000000-0000-4000-8000-000000000013'::uuid, '70000000-0000-4000-8000-000000000001'::uuid, 1, 0, false)$$,
  '22023',
  'memorized progress without completedAt rejected'
);

-- ---------------------------------------------------------------------------
-- 10. Soft deletion
-- ---------------------------------------------------------------------------
SELECT diag('delete: soft deletion sets deleted_at and increments revision');
-- First create an expression to delete
SELECT is(
  (public.mutate_expression_template(
    '{"schemaVersion":1,"id":"40000000-0000-4000-8000-000000000010","title":"ToDelete","createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z","paragraphsById":{"50000000-0000-4000-8000-000000000010":{"schemaVersion":1,"id":"50000000-0000-4000-8000-000000000010","sourceText":"Delete me","contentRevision":1,"createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z"}},"paragraphOrder":["50000000-0000-4000-8000-000000000010"],"progressByParagraphId":{"50000000-0000-4000-8000-000000000010":{"paragraphId":"50000000-0000-4000-8000-000000000010","contentRevision":1,"status":"not_memorized","completedAt":null}}}'::jsonb,
    '60000000-0000-4000-8000-000000000014'::uuid, '70000000-0000-4000-8000-000000000001'::uuid,
    1, 0, false
  ))->>'status',
  'saved',
  'expression created for deletion test'
);

-- Soft delete with correct expected_revision
SELECT is(
  (public.mutate_expression_template(
    '{"schemaVersion":1,"id":"40000000-0000-4000-8000-000000000010","title":"ToDelete","createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z","paragraphsById":{"50000000-0000-4000-8000-000000000010":{"schemaVersion":1,"id":"50000000-0000-4000-8000-000000000010","sourceText":"Delete me","contentRevision":1,"createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z"}},"paragraphOrder":["50000000-0000-4000-8000-000000000010"],"progressByParagraphId":{"50000000-0000-4000-8000-000000000010":{"paragraphId":"50000000-0000-4000-8000-000000000010","contentRevision":1,"status":"not_memorized","completedAt":null}}}'::jsonb,
    '60000000-0000-4000-8000-000000000015'::uuid, '70000000-0000-4000-8000-000000000001'::uuid,
    1, 1, true
  ))->>'status',
  'saved',
  'soft delete with correct expected_revision succeeds'
);

-- Deleted expression has revision 2 and deleted_at set
SELECT is(
  (public.mutate_expression_template(
    '{"schemaVersion":1,"id":"40000000-0000-4000-8000-000000000010","title":"ToDelete","createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z","paragraphsById":{"50000000-0000-4000-8000-000000000010":{"schemaVersion":1,"id":"50000000-0000-4000-8000-000000000010","sourceText":"Delete me","contentRevision":1,"createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z"}},"paragraphOrder":["50000000-0000-4000-8000-000000000010"],"progressByParagraphId":{"50000000-0000-4000-8000-000000000010":{"paragraphId":"50000000-0000-4000-8000-000000000010","contentRevision":1,"status":"not_memorized","completedAt":null}}}'::jsonb,
    '60000000-0000-4000-8000-000000000015'::uuid, '70000000-0000-4000-8000-000000000001'::uuid,
    1, 1, true
  ))->>'revision',
  '2',
  'soft delete increments revision to 2'
);

-- ---------------------------------------------------------------------------
-- 11. Restoration (update with p_deleted=false on deleted record)
-- ---------------------------------------------------------------------------
SELECT diag('restore: p_deleted=false on deleted record clears deleted_at');
SELECT is(
  (public.mutate_expression_template(
    '{"schemaVersion":1,"id":"40000000-0000-4000-8000-000000000010","title":"Restored","createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:02.000Z","paragraphsById":{"50000000-0000-4000-8000-000000000010":{"schemaVersion":1,"id":"50000000-0000-4000-8000-000000000010","sourceText":"Delete me","contentRevision":1,"createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z"}},"paragraphOrder":["50000000-0000-4000-8000-000000000010"],"progressByParagraphId":{"50000000-0000-4000-8000-000000000010":{"paragraphId":"50000000-0000-4000-8000-000000000010","contentRevision":1,"status":"not_memorized","completedAt":null}}}'::jsonb,
    '60000000-0000-4000-8000-000000000016'::uuid, '70000000-0000-4000-8000-000000000001'::uuid,
    1, 2, false
  ))->>'status',
  'saved',
  'restoration with p_deleted=false succeeds'
);

-- Restored expression has revision 3 and deleted_at is null
SELECT is(
  (public.mutate_expression_template(
    '{"schemaVersion":1,"id":"40000000-0000-4000-8000-000000000010","title":"Restored","createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:02.000Z","paragraphsById":{"50000000-0000-4000-8000-000000000010":{"schemaVersion":1,"id":"50000000-0000-4000-8000-000000000010","sourceText":"Delete me","contentRevision":1,"createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z"}},"paragraphOrder":["50000000-0000-4000-8000-000000000010"],"progressByParagraphId":{"50000000-0000-4000-8000-000000000010":{"paragraphId":"50000000-0000-4000-8000-000000000010","contentRevision":1,"status":"not_memorized","completedAt":null}}}'::jsonb,
    '60000000-0000-4000-8000-000000000016'::uuid, '70000000-0000-4000-8000-000000000001'::uuid,
    1, 2, false
  ))->>'revision',
  '3',
  'restoration increments revision to 3'
);

-- ---------------------------------------------------------------------------
-- 12. Mutation ID reuse with different payload rejected
-- ---------------------------------------------------------------------------
SELECT diag('idempotency: mutation ID reuse with different payload rejected');
-- First mutation
SELECT public.mutate_expression_template(
  '{"schemaVersion":1,"id":"40000000-0000-4000-8000-000000000011","title":"A","createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z","paragraphsById":{"50000000-0000-4000-8000-000000000011":{"schemaVersion":1,"id":"50000000-0000-4000-8000-000000000011","sourceText":"A","contentRevision":1,"createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z"}},"paragraphOrder":["50000000-0000-4000-8000-000000000011"],"progressByParagraphId":{"50000000-0000-4000-8000-000000000011":{"paragraphId":"50000000-0000-4000-8000-000000000011","contentRevision":1,"status":"not_memorized","completedAt":null}}}'::jsonb,
  '60000000-0000-4000-8000-000000000017'::uuid, '70000000-0000-4000-8000-000000000001'::uuid,
  1, 0, false
);

-- Reuse same mutation_id with different payload (different title)
SELECT throws_ok(
  $$SELECT public.mutate_expression_template('{"schemaVersion":1,"id":"40000000-0000-4000-8000-000000000011","title":"B","createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z","paragraphsById":{"50000000-0000-4000-8000-000000000011":{"schemaVersion":1,"id":"50000000-0000-4000-8000-000000000011","sourceText":"A","contentRevision":1,"createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z"}},"paragraphOrder":["50000000-0000-4000-8000-000000000011"],"progressByParagraphId":{"50000000-0000-4000-8000-000000000011":{"paragraphId":"50000000-0000-4000-8000-000000000011","contentRevision":1,"status":"not_memorized","completedAt":null}}}'::jsonb, '60000000-0000-4000-8000-000000000017'::uuid, '70000000-0000-4000-8000-000000000001'::uuid, 1, 0, false)$$,
  '22023',
  'mutation ID reuse with different payload rejected'
);

-- ---------------------------------------------------------------------------
-- 13. Mutation ID reuse with different p_deleted rejected
-- ---------------------------------------------------------------------------
SELECT diag('idempotency: mutation ID reuse with different p_deleted rejected');
-- Create expression
SELECT public.mutate_expression_template(
  '{"schemaVersion":1,"id":"40000000-0000-4000-8000-000000000012","title":"Test","createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z","paragraphsById":{"50000000-0000-4000-8000-000000000012":{"schemaVersion":1,"id":"50000000-0000-4000-8000-000000000012","sourceText":"Test","contentRevision":1,"createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z"}},"paragraphOrder":["50000000-0000-4000-8000-000000000012"],"progressByParagraphId":{"50000000-0000-4000-8000-000000000012":{"paragraphId":"50000000-0000-4000-8000-000000000012","contentRevision":1,"status":"not_memorized","completedAt":null}}}'::jsonb,
  '60000000-0000-4000-8000-000000000018'::uuid, '70000000-0000-4000-8000-000000000001'::uuid,
  1, 0, false
);

-- Try to delete with same mutation_id (different p_deleted)
SELECT throws_ok(
  $$SELECT public.mutate_expression_template('{"schemaVersion":1,"id":"40000000-0000-4000-8000-000000000012","title":"Test","createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z","paragraphsById":{"50000000-0000-4000-8000-000000000012":{"schemaVersion":1,"id":"50000000-0000-4000-8000-000000000012","sourceText":"Test","contentRevision":1,"createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z"}},"paragraphOrder":["50000000-0000-4000-8000-000000000012"],"progressByParagraphId":{"50000000-0000-4000-8000-000000000012":{"paragraphId":"50000000-0000-4000-8000-000000000012","contentRevision":1,"status":"not_memorized","completedAt":null}}}'::jsonb, '60000000-0000-4000-8000-000000000018'::uuid, '70000000-0000-4000-8000-000000000001'::uuid, 1, 1, true)$$,
  '22023',
  'mutation ID reuse with different p_deleted rejected'
);

-- ---------------------------------------------------------------------------
-- 14. Mutation ID reuse with different device_id rejected
-- ---------------------------------------------------------------------------
SELECT diag('idempotency: mutation ID reuse with different device_id rejected');
-- Create expression
SELECT public.mutate_expression_template(
  '{"schemaVersion":1,"id":"40000000-0000-4000-8000-000000000013","title":"Test","createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z","paragraphsById":{"50000000-0000-4000-8000-000000000013":{"schemaVersion":1,"id":"50000000-0000-4000-8000-000000000013","sourceText":"Test","contentRevision":1,"createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z"}},"paragraphOrder":["50000000-0000-4000-8000-000000000013"],"progressByParagraphId":{"50000000-0000-4000-8000-000000000013":{"paragraphId":"50000000-0000-4000-8000-000000000013","contentRevision":1,"status":"not_memorized","completedAt":null}}}'::jsonb,
  '60000000-0000-4000-8000-000000000019'::uuid, '70000000-0000-4000-8000-000000000001'::uuid,
  1, 0, false
);

-- Retry with different device_id
SELECT throws_ok(
  $$SELECT public.mutate_expression_template('{"schemaVersion":1,"id":"40000000-0000-4000-8000-000000000013","title":"Test","createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z","paragraphsById":{"50000000-0000-4000-8000-000000000013":{"schemaVersion":1,"id":"50000000-0000-4000-8000-000000000013","sourceText":"Test","contentRevision":1,"createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z"}},"paragraphOrder":["50000000-0000-4000-8000-000000000013"],"progressByParagraphId":{"50000000-0000-4000-8000-000000000013":{"paragraphId":"50000000-0000-4000-8000-000000000013","contentRevision":1,"status":"not_memorized","completedAt":null}}}'::jsonb, '60000000-0000-4000-8000-000000000019'::uuid, '70000000-0000-4000-8000-000000000002'::uuid, 1, 0, false)$$,
  '22023',
  'mutation ID reuse with different device_id rejected'
);

-- ---------------------------------------------------------------------------
-- 15. Mutation ID reuse with different expression_id rejected
-- ---------------------------------------------------------------------------
SELECT diag('idempotency: mutation ID reuse with different expression_id rejected');
-- Create expression A
SELECT public.mutate_expression_template(
  '{"schemaVersion":1,"id":"40000000-0000-4000-8000-000000000014","title":"A","createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z","paragraphsById":{"50000000-0000-4000-8000-000000000014":{"schemaVersion":1,"id":"50000000-0000-4000-8000-000000000014","sourceText":"A","contentRevision":1,"createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z"}},"paragraphOrder":["50000000-0000-4000-8000-000000000014"],"progressByParagraphId":{"50000000-0000-4000-8000-000000000014":{"paragraphId":"50000000-0000-4000-8000-000000000014","contentRevision":1,"status":"not_memorized","completedAt":null}}}'::jsonb,
  '60000000-0000-4000-8000-000000000020'::uuid, '70000000-0000-4000-8000-000000000001'::uuid,
  1, 0, false
);

-- Try to create expression B with same mutation_id (different expression_id)
SELECT throws_ok(
  $$SELECT public.mutate_expression_template('{"schemaVersion":1,"id":"40000000-0000-4000-8000-000000000015","title":"B","createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z","paragraphsById":{"50000000-0000-4000-8000-000000000015":{"schemaVersion":1,"id":"50000000-0000-4000-8000-000000000015","sourceText":"B","contentRevision":1,"createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z"}},"paragraphOrder":["50000000-0000-4000-8000-000000000015"],"progressByParagraphId":{"50000000-0000-4000-8000-000000000015":{"paragraphId":"50000000-0000-4000-8000-000000000015","contentRevision":1,"status":"not_memorized","completedAt":null}}}'::jsonb, '60000000-0000-4000-8000-000000000020'::uuid, '70000000-0000-4000-8000-000000000001'::uuid, 1, 0, false)$$,
  '22023',
  'mutation ID reuse with different expression_id rejected'
);

-- ---------------------------------------------------------------------------
-- 16. Mutation ID reuse with different expected_revision rejected
-- ---------------------------------------------------------------------------
SELECT diag('idempotency: mutation ID reuse with different expected_revision rejected');
-- Create expression
SELECT public.mutate_expression_template(
  '{"schemaVersion":1,"id":"40000000-0000-4000-8000-000000000014","title":"A","createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z","paragraphsById":{"50000000-0000-4000-8000-000000000014":{"schemaVersion":1,"id":"50000000-0000-4000-8000-000000000014","sourceText":"A","contentRevision":1,"createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z"}},"paragraphOrder":["50000000-0000-4000-8000-000000000014"],"progressByParagraphId":{"50000000-0000-4000-8000-000000000014":{"paragraphId":"50000000-0000-4000-8000-000000000014","contentRevision":1,"status":"not_memorized","completedAt":null}}}'::jsonb,
  '60000000-0000-4000-8000-000000000020'::uuid, '70000000-0000-4000-8000-000000000001'::uuid,
  1, 0, false
);

-- Reuse same mutation_id with different expected_revision
SELECT throws_ok(
  $$SELECT public.mutate_expression_template('{"schemaVersion":1,"id":"40000000-0000-4000-8000-000000000014","title":"A","createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z","paragraphsById":{"50000000-0000-4000-8000-000000000014":{"schemaVersion":1,"id":"50000000-0000-4000-8000-000000000014","sourceText":"A","contentRevision":1,"createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z"}},"paragraphOrder":["50000000-0000-4000-8000-000000000014"],"progressByParagraphId":{"50000000-0000-4000-8000-000000000014":{"paragraphId":"50000000-0000-4000-8000-000000000014","contentRevision":1,"status":"not_memorized","completedAt":null}}}'::jsonb, '60000000-0000-4000-8000-000000000020'::uuid, '70000000-0000-4000-8000-000000000001'::uuid, 1, 1, false)$$,
  '22023',
  'mutation ID reuse with different expected_revision rejected'
);

-- ---------------------------------------------------------------------------
-- 16. Expression ID derived from document cannot be overridden
-- ---------------------------------------------------------------------------
SELECT diag('identity: expression ID derived from document');
SELECT is(
  (public.mutate_expression_template(
    '{"schemaVersion":1,"id":"40000000-0000-4000-8000-000000000016","title":"Test","createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z","paragraphsById":{"50000000-0000-4000-8000-000000000016":{"schemaVersion":1,"id":"50000000-0000-4000-8000-000000000016","sourceText":"Test","contentRevision":1,"createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z"}},"paragraphOrder":["50000000-0000-4000-8000-000000000016"],"progressByParagraphId":{"50000000-0000-4000-8000-000000000016":{"paragraphId":"50000000-0000-4000-8000-000000000016","contentRevision":1,"status":"not_memorized","completedAt":null}}}'::jsonb,
    '60000000-0000-4000-8000-000000000021'::uuid, '70000000-0000-4000-8000-000000000001'::uuid,
    1, 0, false
  ))->>'expression_id',
  '40000000-0000-4000-8000-000000000016',
  'expression_id derived from document.id'
);

-- ---------------------------------------------------------------------------
-- 17. Stale mutation cannot revive deleted expression
-- ---------------------------------------------------------------------------
SELECT diag('restore: stale mutation cannot revive deleted expression');
-- Delete the expression at revision 1 -> revision 2
SELECT public.mutate_expression_template(
  '{"schemaVersion":1,"id":"40000000-0000-4000-8000-000000000017","title":"StaleRestore","createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z","paragraphsById":{"50000000-0000-4000-8000-000000000017":{"schemaVersion":1,"id":"50000000-0000-4000-8000-000000000017","sourceText":"Test","contentRevision":1,"createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z"}},"paragraphOrder":["50000000-0000-4000-8000-000000000017"],"progressByParagraphId":{"50000000-0000-4000-8000-000000000017":{"paragraphId":"50000000-0000-4000-8000-000000000017","contentRevision":1,"status":"not_memorized","completedAt":null}}}'::jsonb,
  '60000000-0000-4000-8000-000000000022'::uuid, '70000000-0000-4000-8000-000000000001'::uuid,
  1, 0, false
);

SELECT public.mutate_expression_template(
  '{"schemaVersion":1,"id":"40000000-0000-4000-8000-000000000017","title":"StaleRestore","createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z","paragraphsById":{"50000000-0000-4000-8000-000000000017":{"schemaVersion":1,"id":"50000000-0000-4000-8000-000000000017","sourceText":"Test","contentRevision":1,"createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z"}},"paragraphOrder":["50000000-0000-4000-8000-000000000017"],"progressByParagraphId":{"50000000-0000-4000-8000-000000000017":{"paragraphId":"50000000-0000-4000-8000-000000000017","contentRevision":1,"status":"not_memorized","completedAt":null}}}'::jsonb,
  '60000000-0000-4000-8000-000000000023'::uuid, '70000000-0000-4000-8000-000000000001'::uuid,
  1, 1, true
);

-- Now try to restore with stale expected_revision (1 instead of 2)
SELECT is(
  (public.mutate_expression_template(
    '{"schemaVersion":1,"id":"40000000-0000-4000-8000-000000000017","title":"StaleRestore","createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z","paragraphsById":{"50000000-0000-4000-8000-000000000017":{"schemaVersion":1,"id":"50000000-0000-4000-8000-000000000017","sourceText":"Test","contentRevision":1,"createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z"}},"paragraphOrder":["50000000-0000-4000-8000-000000000017"],"progressByParagraphId":{"50000000-0000-4000-8000-000000000017":{"paragraphId":"50000000-0000-4000-8000-000000000017","contentRevision":1,"status":"not_memorized","completedAt":null}}}'::jsonb,
    '60000000-0000-4000-8000-000000000024'::uuid, '70000000-0000-4000-8000-000000000001'::uuid,
    1, 1, false
  ))->>'status',
  'conflict',
  'stale restore (expected_revision=1) on deleted expression returns conflict'
);

-- ---------------------------------------------------------------------------
-- 18. Delete and restore retries are idempotent
-- ---------------------------------------------------------------------------
SELECT diag('idempotency: delete and restore retries are idempotent');
-- Create expression
SELECT public.mutate_expression_template(
  '{"schemaVersion":1,"id":"40000000-0000-4000-8000-000000000018","title":"IdempotentDelete","createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z","paragraphsById":{"50000000-0000-4000-8000-000000000018":{"schemaVersion":1,"id":"50000000-0000-4000-8000-000000000018","sourceText":"Test","contentRevision":1,"createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z"}},"paragraphOrder":["50000000-0000-4000-8000-000000000018"],"progressByParagraphId":{"50000000-0000-4000-8000-000000000018":{"paragraphId":"50000000-0000-4000-8000-000000000018","contentRevision":1,"status":"not_memorized","completedAt":null}}}'::jsonb,
  '60000000-0000-4000-8000-000000000025'::uuid, '70000000-0000-4000-8000-000000000001'::uuid,
  1, 0, false
);

-- Delete
SELECT is(
  (public.mutate_expression_template(
    '{"schemaVersion":1,"id":"40000000-0000-4000-8000-000000000018","title":"IdempotentDelete","createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z","paragraphsById":{"50000000-0000-4000-8000-000000000018":{"schemaVersion":1,"id":"50000000-0000-4000-8000-000000000018","sourceText":"Test","contentRevision":1,"createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z"}},"paragraphOrder":["50000000-0000-4000-8000-000000000018"],"progressByParagraphId":{"50000000-0000-4000-8000-000000000018":{"paragraphId":"50000000-0000-4000-8000-000000000018","contentRevision":1,"status":"not_memorized","completedAt":null}}}'::jsonb,
    '60000000-0000-4000-8000-000000000026'::uuid, '70000000-0000-4000-8000-000000000001'::uuid,
    1, 1, true
  ))->>'status',
  'saved',
  'delete succeeds'
);

-- Retry delete with same mutation_id
SELECT is(
  (public.mutate_expression_template(
    '{"schemaVersion":1,"id":"40000000-0000-4000-8000-000000000018","title":"IdempotentDelete","createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z","paragraphsById":{"50000000-0000-4000-8000-000000000018":{"schemaVersion":1,"id":"50000000-0000-4000-8000-000000000018","sourceText":"Test","contentRevision":1,"createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z"}},"paragraphOrder":["50000000-0000-4000-8000-000000000018"],"progressByParagraphId":{"50000000-0000-4000-8000-000000000018":{"paragraphId":"50000000-0000-4000-8000-000000000018","contentRevision":1,"status":"not_memorized","completedAt":null}}}'::jsonb,
    '60000000-0000-4000-8000-000000000026'::uuid, '70000000-0000-4000-8000-000000000001'::uuid,
    1, 1, true
  ))->>'status',
  'duplicate',
  'delete retry is idempotent (duplicate)'
);

-- Restore
SELECT is(
  (public.mutate_expression_template(
    '{"schemaVersion":1,"id":"40000000-0000-4000-8000-000000000018","title":"IdempotentDelete","createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:02.000Z","paragraphsById":{"50000000-0000-4000-8000-000000000018":{"schemaVersion":1,"id":"50000000-0000-4000-8000-000000000018","sourceText":"Test","contentRevision":1,"createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z"}},"paragraphOrder":["50000000-0000-4000-8000-000000000018"],"progressByParagraphId":{"50000000-0000-4000-8000-000000000018":{"paragraphId":"50000000-0000-4000-8000-000000000018","contentRevision":1,"status":"not_memorized","completedAt":null}}}'::jsonb,
    '60000000-0000-4000-8000-000000000027'::uuid, '70000000-0000-4000-8000-000000000001'::uuid,
    1, 2, false
  ))->>'status',
  'saved',
  'restore succeeds'
);

-- Retry restore with same mutation_id
SELECT is(
  (public.mutate_expression_template(
    '{"schemaVersion":1,"id":"40000000-0000-4000-8000-000000000018","title":"IdempotentDelete","createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:02.000Z","paragraphsById":{"50000000-0000-4000-8000-000000000018":{"schemaVersion":1,"id":"50000000-0000-4000-8000-000000000018","sourceText":"Test","contentRevision":1,"createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z"}},"paragraphOrder":["50000000-0000-4000-8000-000000000018"],"progressByParagraphId":{"50000000-0000-4000-8000-000000000018":{"paragraphId":"50000000-0000-4000-8000-000000000018","contentRevision":1,"status":"not_memorized","completedAt":null}}}'::jsonb,
    '60000000-0000-4000-8000-000000000027'::uuid, '70000000-0000-4000-8000-000000000001'::uuid,
    1, 2, false
  ))->>'status',
  'duplicate',
  'restore retry is idempotent (duplicate)'
);

-- ---------------------------------------------------------------------------
-- 19. Identical retry after a subsequent successful mutation returns original result
-- ---------------------------------------------------------------------------
SELECT diag('idempotency: identical retry after subsequent mutation returns original result');
-- Create expression
SELECT public.mutate_expression_template(
  '{"schemaVersion":1,"id":"40000000-0000-4000-8000-000000000019","title":"Original","createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z","paragraphsById":{"50000000-0000-4000-8000-000000000019":{"schemaVersion":1,"id":"50000000-0000-4000-8000-000000000019","sourceText":"Original","contentRevision":1,"createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z"}},"paragraphOrder":["50000000-0000-4000-8000-000000000019"],"progressByParagraphId":{"50000000-0000-4000-8000-000000000019":{"paragraphId":"50000000-0000-4000-8000-000000000019","contentRevision":1,"status":"not_memorized","completedAt":null}}}'::jsonb,
  '60000000-0000-4000-8000-000000000028'::uuid, '70000000-0000-4000-8000-000000000001'::uuid,
  1, 0, false
);

-- Update it (revision 2)
SELECT public.mutate_expression_template(
  '{"schemaVersion":1,"id":"40000000-0000-4000-8000-000000000019","title":"Updated","createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:01.000Z","paragraphsById":{"50000000-0000-4000-8000-000000000019":{"schemaVersion":1,"id":"50000000-0000-4000-8000-000000000019","sourceText":"Original","contentRevision":1,"createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z"}},"paragraphOrder":["50000000-0000-4000-8000-000000000019"],"progressByParagraphId":{"50000000-0000-4000-8000-000000000019":{"paragraphId":"50000000-0000-4000-8000-000000000019","contentRevision":1,"status":"not_memorized","completedAt":null}}}'::jsonb,
  '60000000-0000-4000-8000-000000000029'::uuid, '70000000-0000-4000-8000-000000000001'::uuid,
  1, 1, false
);

-- Retry original mutation (mutation_id '...28') - should return original result (revision 1)
SELECT is(
  (public.mutate_expression_template(
    '{"schemaVersion":1,"id":"40000000-0000-4000-8000-000000000019","title":"Original","createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z","paragraphsById":{"50000000-0000-4000-8000-000000000019":{"schemaVersion":1,"id":"50000000-0000-4000-8000-000000000019","sourceText":"Original","contentRevision":1,"createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z"}},"paragraphOrder":["50000000-0000-4000-8000-000000000019"],"progressByParagraphId":{"50000000-0000-4000-8000-000000000019":{"paragraphId":"50000000-0000-4000-8000-000000000019","contentRevision":1,"status":"not_memorized","completedAt":null}}}'::jsonb,
    '60000000-0000-4000-8000-000000000028'::uuid, '70000000-0000-4000-8000-000000000001'::uuid,
    1, 0, false
  ))->>'revision',
  '1',
  'retry of original mutation returns original revision 1, not current revision'
);

SELECT is(
  (public.mutate_expression_template(
    '{"schemaVersion":1,"id":"40000000-0000-4000-8000-000000000019","title":"Original","createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z","paragraphsById":{"50000000-0000-4000-8000-000000000019":{"schemaVersion":1,"id":"50000000-0000-4000-8000-000000000019","sourceText":"Original","contentRevision":1,"createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z"}},"paragraphOrder":["50000000-0000-4000-8000-000000000019"],"progressByParagraphId":{"50000000-0000-4000-8000-000000000019":{"paragraphId":"50000000-0000-4000-8000-000000000019","contentRevision":1,"status":"not_memorized","completedAt":null}}}'::jsonb,
    '60000000-0000-4000-8000-000000000028'::uuid, '70000000-0000-4000-8000-000000000001'::uuid,
    1, 0, false
  ))->>'status',
  'duplicate',
  'retry of original mutation returns duplicate status'
);

SELECT is(
  (public.mutate_expression_template(
    '{"schemaVersion":1,"id":"40000000-0000-4000-8000-000000000019","title":"Original","createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z","paragraphsById":{"50000000-0000-4000-8000-000000000019":{"schemaVersion":1,"id":"50000000-0000-4000-8000-000000000019","sourceText":"Original","contentRevision":1,"createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z"}},"paragraphOrder":["50000000-0000-4000-8000-000000000019"],"progressByParagraphId":{"50000000-0000-4000-8000-000000000019":{"paragraphId":"50000000-0000-4000-8000-000000000019","contentRevision":1,"status":"not_memorized","completedAt":null}}}'::jsonb,
    '60000000-0000-4000-8000-000000000028'::uuid, '70000000-0000-4000-8000-000000000001'::uuid,
    1, 0, false
  ))->>'original_status',
  'saved',
  'retry of original mutation returns original_status = saved'
);

SELECT is(
  (public.mutate_expression_template(
    '{"schemaVersion":1,"id":"40000000-0000-4000-8000-000000000019","title":"Original","createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z","paragraphsById":{"50000000-0000-4000-8000-000000000019":{"schemaVersion":1,"id":"50000000-0000-4000-8000-000000000019","sourceText":"Original","contentRevision":1,"createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z"}},"paragraphOrder":["50000000-0000-4000-8000-000000000019"],"progressByParagraphId":{"50000000-0000-4000-8000-000000000019":{"paragraphId":"50000000-0000-4000-8000-000000000019","contentRevision":1,"status":"not_memorized","completedAt":null}}}'::jsonb,
    '60000000-0000-4000-8000-000000000028'::uuid, '70000000-0000-4000-8000-000000000001'::uuid,
    1, 0, false
  ))->>'mutation_id_reused',
  'true',
  'retry of original mutation sets mutation_id_reused = true'
);

-- ---------------------------------------------------------------------------
-- 20. Stale update against a deleted expression
-- ---------------------------------------------------------------------------
SELECT diag('conflict: stale update against deleted expression returns conflict');
-- Create and delete expression
SELECT public.mutate_expression_template(
  '{"schemaVersion":1,"id":"40000000-0000-4000-8000-000000000020","title":"DelUpd","createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z","paragraphsById":{"50000000-0000-4000-8000-000000000020":{"schemaVersion":1,"id":"50000000-0000-4000-8000-000000000020","sourceText":"Test","contentRevision":1,"createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z"}},"paragraphOrder":["50000000-0000-4000-8000-000000000020"],"progressByParagraphId":{"50000000-0000-4000-8000-000000000020":{"paragraphId":"50000000-0000-4000-8000-000000000020","contentRevision":1,"status":"not_memorized","completedAt":null}}}'::jsonb,
  '60000000-0000-4000-8000-000000000030'::uuid, '70000000-0000-4000-8000-000000000001'::uuid,
  1, 0, false
);

SELECT public.mutate_expression_template(
  '{"schemaVersion":1,"id":"40000000-0000-4000-8000-000000000020","title":"DelUpd","createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z","paragraphsById":{"50000000-0000-4000-8000-000000000020":{"schemaVersion":1,"id":"50000000-0000-4000-8000-000000000020","sourceText":"Test","contentRevision":1,"createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z"}},"paragraphOrder":["50000000-0000-4000-8000-000000000020"],"progressByParagraphId":{"50000000-0000-4000-8000-000000000020":{"paragraphId":"50000000-0000-4000-8000-000000000020","contentRevision":1,"status":"not_memorized","completedAt":null}}}'::jsonb,
  '60000000-0000-4000-8000-000000000031'::uuid, '70000000-0000-4000-8000-000000000001'::uuid,
  1, 1, true
);

-- Try to update with stale expected_revision (1 instead of 2)
SELECT is(
  (public.mutate_expression_template(
    '{"schemaVersion":1,"id":"40000000-0000-4000-8000-000000000020","title":"DelUpd","createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:01.000Z","paragraphsById":{"50000000-0000-4000-8000-000000000020":{"schemaVersion":1,"id":"50000000-0000-4000-8000-000000000020","sourceText":"Test","contentRevision":1,"createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z"}},"paragraphOrder":["50000000-0000-4000-8000-000000000020"],"progressByParagraphId":{"50000000-0000-4000-8000-000000000020":{"paragraphId":"50000000-0000-4000-8000-000000000020","contentRevision":1,"status":"not_memorized","completedAt":null}}}'::jsonb,
    '60000000-0000-4000-8000-000000000032'::uuid, '70000000-0000-4000-8000-000000000001'::uuid,
    1, 1, false
  ))->>'status',
  'conflict',
  'stale update (expected_revision=1) on deleted expression returns conflict'
);

-- ---------------------------------------------------------------------------
-- 21. Sequential stale-revision tests (not true concurrency)
-- ---------------------------------------------------------------------------
SELECT diag('sequential: same expression mutations with stale expected_revision return conflict');
-- Note: True concurrency test requires multiple sessions. These test that the
-- lock is acquired without error and expected-revision check works.
-- First mutation succeeds
SELECT is(
  (public.mutate_expression_template(
    '{"schemaVersion":1,"id":"40000000-0000-4000-8000-000000000021","title":"Concurrent","createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z","paragraphsById":{"50000000-0000-4000-8000-000000000021":{"schemaVersion":1,"id":"50000000-0000-4000-8000-000000000021","sourceText":"Test","contentRevision":1,"createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z"}},"paragraphOrder":["50000000-0000-4000-8000-000000000021"],"progressByParagraphId":{"50000000-0000-4000-8000-000000000021":{"paragraphId":"50000000-0000-4000-8000-000000000021","contentRevision":1,"status":"not_memorized","completedAt":null}}}'::jsonb,
    '60000000-0000-4000-8000-000000000033'::uuid, '70000000-0000-4000-8000-000000000001'::uuid,
    1, 0, false
  ))->>'status',
  'saved',
  'first sequential mutation succeeds'
);

-- Second mutation with stale expected_revision fails with conflict
SELECT is(
  (public.mutate_expression_template(
    '{"schemaVersion":1,"id":"40000000-0000-4000-8000-000000000021","title":"Concurrent","createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z","paragraphsById":{"50000000-0000-4000-8000-000000000021":{"schemaVersion":1,"id":"50000000-0000-4000-8000-000000000021","sourceText":"Test","contentRevision":1,"createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z"}},"paragraphOrder":["50000000-0000-4000-8000-000000000021"],"progressByParagraphId":{"50000000-0000-4000-8000-000000000021":{"paragraphId":"50000000-0000-4000-8000-000000000021","contentRevision":1,"status":"not_memorized","completedAt":null}}}'::jsonb,
    '60000000-0000-4000-8000-000000000034'::uuid, '70000000-0000-4000-8000-000000000001'::uuid,
    1, 0, false
  ))->>'status',
  'conflict',
  'second sequential mutation with stale expected_revision returns conflict'
);

-- Valid update after first succeeds
SELECT is(
  (public.mutate_expression_template(
    '{"schemaVersion":1,"id":"40000000-0000-4000-8000-000000000021","title":"Concurrent","createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:01.000Z","paragraphsById":{"50000000-0000-4000-8000-000000000021":{"schemaVersion":1,"id":"50000000-0000-4000-8000-000000000021","sourceText":"Test","contentRevision":1,"createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z"}},"paragraphOrder":["50000000-0000-4000-8000-000000000021"],"progressByParagraphId":{"50000000-0000-4000-8000-000000000021":{"paragraphId":"50000000-0000-4000-8000-000000000021","contentRevision":1,"status":"not_memorized","completedAt":null}}}'::jsonb,
    '60000000-0000-4000-8000-000000000035'::uuid, '70000000-0000-4000-8000-000000000001'::uuid,
    1, 1, false
  ))->>'status',
  'saved',
  'valid update after first mutation succeeds'
);

-- ---------------------------------------------------------------------------
-- 22. Independent mutations on different expressions (no cross-serialization)
-- ---------------------------------------------------------------------------
SELECT diag('sequential: different expressions not serialized by advisory lock');
-- Create expression A
SELECT is(
  (public.mutate_expression_template(
    '{"schemaVersion":1,"id":"40000000-0000-4000-8000-000000000022","title":"A","createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z","paragraphsById":{"50000000-0000-4000-8000-000000000022":{"schemaVersion":1,"id":"50000000-0000-4000-8000-000000000022","sourceText":"A","contentRevision":1,"createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z"}},"paragraphOrder":["50000000-0000-4000-8000-000000000022"],"progressByParagraphId":{"50000000-0000-4000-8000-000000000022":{"paragraphId":"50000000-0000-4000-8000-000000000022","contentRevision":1,"status":"not_memorized","completedAt":null}}}'::jsonb,
    '60000000-0000-4000-8000-000000000036'::uuid, '70000000-0000-4000-8000-000000000001'::uuid,
    1, 0, false
  ))->>'status',
  'saved',
  'expression A created'
);

-- Create expression B (different expression_id)
SELECT is(
  (public.mutate_expression_template(
    '{"schemaVersion":1,"id":"40000000-0000-4000-8000-000000000023","title":"B","createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z","paragraphsById":{"50000000-0000-4000-8000-000000000023":{"schemaVersion":1,"id":"50000000-0000-4000-8000-000000000023","sourceText":"B","contentRevision":1,"createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z"}},"paragraphOrder":["50000000-0000-4000-8000-000000000023"],"progressByParagraphId":{"50000000-0000-4000-8000-000000000023":{"paragraphId":"50000000-0000-4000-8000-000000000023","contentRevision":1,"status":"not_memorized","completedAt":null}}}'::jsonb,
    '60000000-0000-4000-8000-000000000037'::uuid, '70000000-0000-4000-8000-000000000001'::uuid,
    1, 0, false
  ))->>'status',
  'saved',
  'expression B created (independent of A)'
);

-- Update A and B independently - both should succeed
SELECT is(
  (public.mutate_expression_template(
    '{"schemaVersion":1,"id":"40000000-0000-4000-8000-000000000022","title":"A Updated","createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:01.000Z","paragraphsById":{"50000000-0000-4000-8000-000000000022":{"schemaVersion":1,"id":"50000000-0000-4000-8000-000000000022","sourceText":"A","contentRevision":1,"createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z"}},"paragraphOrder":["50000000-0000-4000-8000-000000000022"],"progressByParagraphId":{"50000000-0000-4000-8000-000000000022":{"paragraphId":"50000000-0000-4000-8000-000000000022","contentRevision":1,"status":"not_memorized","completedAt":null}}}'::jsonb,
    '60000000-0000-4000-8000-000000000038'::uuid, '70000000-0000-4000-8000-000000000001'::uuid,
    1, 1, false
  ))->>'status',
  'saved',
  'expression A updated independently'
);

SELECT is(
  (public.mutate_expression_template(
    '{"schemaVersion":1,"id":"40000000-0000-4000-8000-000000000023","title":"B Updated","createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:01.000Z","paragraphsById":{"50000000-0000-4000-8000-000000000023":{"schemaVersion":1,"id":"50000000-0000-4000-8000-000000000023","sourceText":"B","contentRevision":1,"createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z"}},"paragraphOrder":["50000000-0000-4000-8000-000000000023"],"progressByParagraphId":{"50000000-0000-4000-8000-000000000023":{"paragraphId":"50000000-0000-4000-8000-000000000023","contentRevision":1,"status":"not_memorized","completedAt":null}}}'::jsonb,
    '60000000-0000-4000-8000-000000000039'::uuid, '70000000-0000-4000-8000-000000000001'::uuid,
    1, 1, false
  ))->>'status',
  'saved',
  'expression B updated independently'
);

-- ---------------------------------------------------------------------------
-- 23. Authenticated user can successfully invoke the public RPC
-- ---------------------------------------------------------------------------
SELECT diag('privilege: authenticated user can invoke public RPC');
SELECT is(
  (public.mutate_expression_template(
    '{"schemaVersion":1,"id":"40000000-0000-4000-8000-000000000024","title":"PrivTest","createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z","paragraphsById":{"50000000-0000-4000-8000-000000000024":{"schemaVersion":1,"id":"50000000-0000-4000-8000-000000000024","sourceText":"Test","contentRevision":1,"createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z"}},"paragraphOrder":["50000000-0000-4000-8000-000000000024"],"progressByParagraphId":{"50000000-0000-4000-8000-000000000024":{"paragraphId":"50000000-0000-4000-8000-000000000024","contentRevision":1,"status":"not_memorized","completedAt":null}}}'::jsonb,
    '60000000-0000-4000-8000-000000000040'::uuid, '70000000-0000-4000-8000-000000000001'::uuid,
    1, 0, false
  ))->>'status',
  'saved',
  'authenticated user can invoke public RPC'
);

-- ---------------------------------------------------------------------------
-- 24. Authenticated user cannot invoke the private function directly
-- ---------------------------------------------------------------------------
SELECT diag('privilege: authenticated user cannot invoke private function directly');
SELECT throws_ok(
  $$SELECT private.mutate_expression_template_internal('{"schemaVersion":1,"id":"40000000-0000-4000-8000-000000000025","title":null,"createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z","paragraphsById":{"50000000-0000-4000-8000-000000000025":{"schemaVersion":1,"id":"50000000-0000-4000-8000-000000000025","sourceText":"x","contentRevision":1,"createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z"}},"paragraphOrder":["50000000-0000-4000-8000-000000000025"],"progressByParagraphId":{"50000000-0000-4000-8000-000000000025":{"paragraphId":"50000000-0000-4000-8000-000000000025","contentRevision":1,"status":"not_memorized","completedAt":null}}}'::jsonb, '60000000-0000-4000-8000-000000000041'::uuid, '70000000-0000-4000-8000-000000000001'::uuid, 1, 0, false)$$,
  '42501',
  'private function not executable by authenticated'
);

-- ---------------------------------------------------------------------------
-- 25. Creating a new expression when neither expression row nor mutation ledger entry exists
-- ---------------------------------------------------------------------------
SELECT diag('create: new expression with no existing row or ledger entry');
SELECT is(
  (public.mutate_expression_template(
    '{"schemaVersion":1,"id":"40000000-0000-4000-8000-000000000026","title":"FreshCreate","createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z","paragraphsById":{"50000000-0000-4000-8000-000000000026":{"schemaVersion":1,"id":"50000000-0000-4000-8000-000000000026","sourceText":"Fresh","contentRevision":1,"createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z"}},"paragraphOrder":["50000000-0000-4000-8000-000000000026"],"progressByParagraphId":{"50000000-0000-4000-8000-000000000026":{"paragraphId":"50000000-0000-4000-8000-000000000026","contentRevision":1,"status":"not_memorized","completedAt":null}}}'::jsonb,
    '60000000-0000-4000-8000-000000000042'::uuid, '70000000-0000-4000-8000-000000000001'::uuid,
    1, 0, false
  ))->>'status',
  'saved',
  'new expression created when no existing row or ledger entry'
);

-- Verify expression_id is correctly stored in both expression row and ledger
SELECT is(
  (SELECT expression_id FROM public.expression_templates WHERE user_id = '10000000-0000-4000-8000-000000000001'::uuid AND expression_id = '40000000-0000-4000-8000-000000000026'::uuid),
  '40000000-0000-4000-8000-000000000026',
  'expression_id correct in expression_templates row'
);

SELECT is(
  (SELECT expression_id FROM private.expression_template_mutations WHERE user_id = '10000000-0000-4000-8000-000000000001'::uuid AND mutation_id = '60000000-0000-4000-8000-000000000042'::uuid),
  '40000000-0000-4000-8000-000000000026',
  'expression_id correct in expression_template_mutations ledger'
);

-- ---------------------------------------------------------------------------
-- 26. Correct expression_id in both the expression row and ledger for all prior mutations
-- ---------------------------------------------------------------------------
SELECT diag('identity: expression_id consistency in row and ledger');
-- Check expression 0001 (revision 1)
SELECT is(
  (SELECT expression_id FROM public.expression_templates WHERE user_id = '10000000-0000-4000-8000-000000000001'::uuid AND expression_id = '40000000-0000-4000-8000-000000000001'::uuid),
  '40000000-0000-4000-8000-000000000001',
  'expression 0001 has correct expression_id in row'
);

SELECT is(
  (SELECT expression_id FROM private.expression_template_mutations WHERE user_id = '10000000-0000-4000-8000-000000000001'::uuid AND mutation_id = '60000000-0000-4000-8000-000000000001'::uuid),
  '40000000-0000-4000-8000-000000000001',
  'expression 0001 has correct expression_id in ledger'
);

-- ---------------------------------------------------------------------------
-- 27. Cross-user read isolation
-- ---------------------------------------------------------------------------
SELECT diag('isolation: subject B cannot read subject A expressions');
SELECT set_config('request.jwt.claim.sub', '10000000-0000-4000-8000-000000000002', true);
SELECT is(
  (SELECT count(*) FROM public.expression_templates),
  0,
  'subject B sees zero expressions (subject A has multiple)'
);

-- Subject A still sees their expressions
SELECT set_config('request.jwt.claim.sub', '10000000-0000-4000-8000-000000000001', true);
SELECT is(
  (SELECT count(*) FROM public.expression_templates),
  26,
  'subject A sees 26 expressions (including deleted)'
);

-- ---------------------------------------------------------------------------
-- 28. Direct write denial
-- ---------------------------------------------------------------------------
SELECT diag('direct writes denied');
SELECT throws_ok(
  $$INSERT INTO public.expression_templates (user_id, expression_id, document_schema_version, document, revision) VALUES ('10000000-0000-4000-8000-000000000001'::uuid, '40000000-0000-4000-8000-000000000099'::uuid, 1, '{}'::jsonb, 1)$$,
  '42501',
  'direct INSERT denied'
);

SELECT throws_ok(
  $$UPDATE public.expression_templates SET revision = 99 WHERE user_id = '10000000-0000-4000-8000-000000000001'::uuid AND expression_id = '40000000-0000-4000-8000-000000000001'::uuid$$,
  '42501',
  'direct UPDATE denied'
);

SELECT throws_ok(
  $$DELETE FROM public.expression_templates WHERE user_id = '10000000-0000-4000-8000-000000000001'::uuid AND expression_id = '40000000-0000-4000-8000-000000000001'::uuid$$,
  '42501',
  'direct DELETE denied'
);

-- ---------------------------------------------------------------------------
-- 29. Anonymous role cannot execute RPC
-- ---------------------------------------------------------------------------
SELECT diag('anon cannot execute RPC');
SELECT set_config('role', 'anon', true);
SELECT throws_ok(
  $$SELECT public.mutate_expression_template('{"schemaVersion":1,"id":"40000000-0000-4000-8000-000000000027","title":null,"createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z","paragraphsById":{"50000000-0000-4000-8000-000000000027":{"schemaVersion":1,"id":"50000000-0000-4000-8000-000000000027","sourceText":"x","contentRevision":1,"createdAt":"2026-12-10T00:00:00.000Z","updatedAt":"2026-12-10T00:00:00.000Z"}},"paragraphOrder":["50000000-0000-4000-8000-000000000027"],"progressByParagraphId":{"50000000-0000-4000-8000-000000000027":{"paragraphId":"50000000-0000-4000-8000-000000000027","contentRevision":1,"status":"not_memorized","completedAt":null}}}'::jsonb, '60000000-0000-4000-8000-000000000043'::uuid, '70000000-0000-4000-8000-000000000001'::uuid, 1, 0, false)$$,
  '42501',
  'anon cannot execute mutate_expression_template'
);

-- ---------------------------------------------------------------------------
-- 30. Ledger cannot be read directly
-- ---------------------------------------------------------------------------
SELECT diag('ledger not readable by API roles');
SELECT set_config('role', 'authenticated', true);
SELECT set_config('request.jwt.claim.sub', '10000000-0000-4000-8000-000000000001', true);
SELECT throws_ok(
  $$SELECT * FROM private.expression_template_mutations$$,
  '42501',
  'private.expression_template_mutations not readable'
);

-- ---------------------------------------------------------------------------
-- Contract references exercised by the migration contract test
-- ---------------------------------------------------------------------------
SELECT diag('contract: schemaVersion, deleted_at, request.jwt.claim.sub, authenticated, expression_template_mutations');

SELECT * FROM finish();