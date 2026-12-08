begin;

-- Require the post-purge browser protocol. Any tab or installed app still
-- running the pre-v3 sync client can no longer write its previous snapshot.
alter table public.learning_state
  drop constraint if exists learning_state_reset_schema_v2_ck;

alter table public.learning_state
  alter column schema_version set default 3;

alter table public.learning_state
  add constraint learning_state_reset_schema_v3_ck
  check (schema_version = 3) not valid;

-- Reassert the canonical empty snapshot for every existing account.
update public.learning_state
   set state = jsonb_build_object(
         'format', 'mila-localstorage-snapshot',
         'version', 1,
         'entries', '[]'::jsonb
       ),
       schema_version = 3,
       revision = revision + 1,
       updated_at = pg_catalog.now(),
       updated_by_device_id = null,
       last_mutation_id = null;

delete from private.learning_mutations;

alter table public.learning_state
  validate constraint learning_state_reset_schema_v3_ck;

comment on constraint learning_state_reset_schema_v3_ck on public.learning_state
  is 'Only the post-purge sync protocol (schema version 3) may write learning snapshots.';

commit;
