begin;

-- Keep the existing auth.users accounts, but replace each learning snapshot
-- with the canonical empty localStorage snapshot used by the browser client.
-- The positive revision prevents a stale device baseline from being treated
-- as the initial cloud state.
alter table public.learning_state
  alter column schema_version set default 2;

alter table public.learning_state
  add constraint learning_state_reset_schema_v2_ck
  check (schema_version = 2) not valid;

update public.learning_state
   set state = jsonb_build_object(
         'format', 'mila-localstorage-snapshot',
         'version', 1,
         'entries', '[]'::jsonb
       ),
       schema_version = 2,
       revision = revision + 1,
       updated_at = pg_catalog.now(),
       updated_by_device_id = null,
       last_mutation_id = null;

alter table public.learning_state
  validate constraint learning_state_reset_schema_v2_ck;

-- Remove the idempotency records associated with the old learning snapshots.
delete from private.learning_mutations;

comment on constraint learning_state_reset_schema_v2_ck on public.learning_state
  is 'Rejects stale clients that attempt to restore pre-reset learning snapshots; reset-compatible clients use schema version 2.';

commit;
