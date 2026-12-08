begin;

-- Re-purge learner storage on the next page load, including devices that
-- already completed v3 and may have added words afterwards.
alter table public.learning_state
  drop constraint if exists learning_state_reset_schema_v3_ck;

alter table public.learning_state
  alter column schema_version set default 4;

alter table public.learning_state
  add constraint learning_state_reset_schema_v4_ck
  check (schema_version = 4) not valid;

update public.learning_state
   set state = jsonb_build_object(
         'format', 'mila-localstorage-snapshot',
         'version', 1,
         'entries', '[]'::jsonb
       ),
       schema_version = 4,
       revision = revision + 1,
       updated_at = pg_catalog.now(),
       updated_by_device_id = null,
       last_mutation_id = null;

delete from private.learning_mutations;

alter table public.learning_state
  validate constraint learning_state_reset_schema_v4_ck;

comment on constraint learning_state_reset_schema_v4_ck on public.learning_state
  is 'Only the final full-purge sync protocol (schema version 4) may write learning snapshots.';

commit;
