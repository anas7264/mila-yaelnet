-- Phase 05.1: Independent Supabase foundation for Expression Library synchronization.
--
-- This migration is independent of existing sync systems. It does not reference
-- or modify any existing sync tables, RPCs, or ledgers.
--
-- public.expression_templates stores one row per expression, keyed by
-- (user_id, expression_id). Ownership is derived exclusively from auth.uid().
-- Direct client writes are revoked; all mutations go through the
-- public.mutate_expression_template RPC, which delegates to the private
-- SECURITY DEFINER function private.mutate_expression_template_internal under a
-- fixed, empty search_path.
--
-- Privilege architecture:
-- - public.mutate_expression_template: SECURITY DEFINER, owned by postgres,
--   EXECUTE granted to authenticated. Empty search_path. Calls the private function.
-- - private.mutate_expression_template_internal: SECURITY DEFINER, owned by postgres,
--   EXECUTE revoked from all API roles. Empty search_path. Only callable via the
--   public wrapper which runs as postgres owner.
-- - Both functions derive ownership exclusively from auth.uid().

-- Ensure pgcrypto is available for digest(). Supabase includes pgcrypto by default,
-- installed in the extensions schema in the linked Supabase project.
create extension if not exists pgcrypto with schema extensions;

create schema if not exists private authorization postgres;

-- One row per expression. The document is the schema-v1 expression document
-- produced by the client expression model (paragraphsById, paragraphOrder,
-- progressByParagraphId). No conflicting JSONB structure is invented here.
create table public.expression_templates (
  user_id uuid not null references auth.users(id) on delete cascade,
  expression_id uuid not null,
  document_schema_version integer not null check (document_schema_version > 0),
  document jsonb not null check (jsonb_typeof(document) = 'object'),
  revision bigint not null default 1 check (revision >= 0),
  updated_at timestamptz not null default pg_catalog.now(),
  updated_by_device_id uuid,
  last_mutation_id uuid,
  last_payload_hash text check (last_payload_hash ~ '^[0-9a-f]{64}$'),
  deleted_at timestamptz,
  primary key (user_id, expression_id)
);

alter table public.expression_templates enable row level security;

-- Owner-only reads. No policy grants insert/update/delete to any role; direct
-- client writes are revoked below and all mutations funnel through the RPC.
drop policy if exists "Users can read their own expression templates" on public.expression_templates;
create policy "Users can read their own expression templates"
  on public.expression_templates
  for select
  to authenticated
  using ((select auth.uid()) = user_id);

-- Least-privilege grants: authenticated clients may only select.
revoke all on table public.expression_templates from public, anon, authenticated;
grant select on table public.expression_templates to authenticated;

-- Index justified by the list-by-user query pattern (fetch a user's library,
-- ordered by most recently updated).
create index if not exists expression_templates_user_id_updated_at_idx
  on public.expression_templates (user_id, updated_at desc);

-- Enable Postgres Changes when the standard Supabase publication exists.
-- This touches the publication only; it does not modify the protected realtime schema.
do $publication$
begin
  if exists (select 1 from pg_catalog.pg_publication where pubname = 'supabase_realtime')
     and not exists (
       select 1
       from pg_catalog.pg_publication_tables
       where pubname = 'supabase_realtime'
         and schemaname = 'public'
         and tablename = 'expression_templates'
     ) then
    execute 'alter publication supabase_realtime add table public.expression_templates';
  end if;
end
$publication$;

-- Independent idempotency ledger for expression synchronization only.
-- Stores the original mutation outcome so duplicate retries return the
-- original result even after subsequent mutations have changed the expression.
create table private.expression_template_mutations (
  user_id uuid not null references auth.users(id) on delete cascade,
  mutation_id uuid not null,
  expression_id uuid not null,
  revision bigint not null check (revision > 0),
  device_id uuid,
  payload_hash text not null check (payload_hash ~ '^[0-9a-f]{64}$'),
  status text not null check (status in ('saved', 'duplicate', 'conflict')),
  -- Original outcome fields for duplicate retry:
  original_revision bigint not null,
  original_deleted_at timestamptz,
  original_status text not null check (original_status in ('saved', 'conflict')),
  created_at timestamptz not null default pg_catalog.now(),
  primary key (user_id, mutation_id)
);

alter table private.expression_template_mutations enable row level security;
revoke all on table private.expression_template_mutations from public, anon, authenticated, service_role;

comment on table private.expression_template_mutations is
  'Private idempotency ledger for mutate_expression_template. One row per accepted mutation ID and user. Expression sync only. Stores original outcome for duplicate retries.';

-- Internal mutation implementation. Derives ownership exclusively from auth.uid(),
-- validates the document, enforces expected-revision checking, idempotent retries,
-- duplicate mutation detection, payload-hash validation, soft deletion, and safe
-- concurrency via pg_advisory_xact_lock.
create or replace function private.mutate_expression_template_internal(
  p_document jsonb,
  p_mutation_id uuid,
  p_device_id uuid,
  p_document_schema_version integer,
  p_expected_revision bigint,
  p_deleted boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_user_id uuid := auth.uid();
  v_expression_id uuid;
  v_document_schema_version integer := coalesce(p_document_schema_version, 1);
  v_payload_hash text;
  v_existing_hash text;
  v_existing_revision bigint;
  v_existing_deleted_at timestamptz;
  v_existing_document jsonb;
  v_status text;
  v_revision bigint;
  v_mutation_id_reused boolean := false;
  v_text_bytes bigint := 0;
  v_paragraph_id text;
  v_progress jsonb;
  v_lock_key1 int4;
  v_lock_key2 int4;
  -- Variables for loading existing row/ledger without overwriting v_expression_id
  v_loaded_expression_id uuid;
  v_loaded_revision bigint;
  v_loaded_deleted_at timestamptz;
  v_loaded_document jsonb;
  v_loaded_schema_version integer;
  v_ledger_expression_id uuid;
  v_ledger_original_revision bigint;
  v_ledger_original_deleted_at timestamptz;
  v_ledger_original_status text;
begin
  -- Ownership must come exclusively from the authenticated subject. Never trust
  -- a client-supplied user_id.
  if v_user_id is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  -- Schema version validation.
  if v_document_schema_version is null or v_document_schema_version < 1 then
    raise exception 'Document schema version must be a positive integer' using errcode = '22023';
  end if;
  if v_document_schema_version > 1 then
    raise exception 'Unsupported document schema version' using errcode = '22023';
  end if;

  -- Document structure validation: must be a JSON object.
  if p_document is null or jsonb_typeof(p_document) <> 'object' then
    raise exception 'Expression document must be a JSON object' using errcode = '22023';
  end if;

  -- Required expression document fields per the schema-v1 expression model.
  if p_document ? 'schemaVersion' is not true then
    raise exception 'Expression document is missing required field schemaVersion' using errcode = '22023';
  end if;
  if p_document ? 'id' is not true then
    raise exception 'Expression document is missing required field id' using errcode = '22023';
  end if;
  if p_document ? 'paragraphsById' is not true then
    raise exception 'Expression document is missing required field paragraphsById' using errcode = '22023';
  end if;
  if p_document ? 'paragraphOrder' is not true then
    raise exception 'Expression document is missing required field paragraphOrder' using errcode = '22023';
  end if;
  if p_document ? 'progressByParagraphId' is not true then
    raise exception 'Expression document is missing required field progressByParagraphId' using errcode = '22023';
  end if;

  -- The document's embedded expression id must be a UUID and match the row key.
  -- This is the immutable expression identity for this mutation.
  if (p_document ->> 'id') is null then
    raise exception 'Expression document id is required' using errcode = '22023';
  end if;
  v_expression_id := (p_document ->> 'id')::uuid;
  if v_expression_id is null then
    raise exception 'Expression document id must be a UUID' using errcode = '22023';
  end if;

  -- Client-supplied schema version must match document's embedded schemaVersion.
  if (p_document ->> 'schemaVersion')::int <> v_document_schema_version then
    raise exception 'Document schemaVersion does not match p_document_schema_version' using errcode = '22023';
  end if;

  -- Mutation id is required for idempotency.
  if p_mutation_id is null then
    raise exception 'Mutation ID is required' using errcode = '22023';
  end if;

  -- Expected revision must be a non-negative integer.
  if p_expected_revision is null or p_expected_revision < 0 then
    raise exception 'Expected revision must be a non-negative integer' using errcode = '22023';
  end if;

  -- Payload size limit: serialized document must not exceed 256 KiB.
  if octet_length(p_document::text) > 262144 then
    raise exception 'Expression document exceeds the 256 KiB payload limit' using errcode = '22023';
  end if;

  -- Validate expression text size (title + paragraph sourceText) <= 131072 bytes (128 KiB).
  -- This mirrors the client-side maxExpressionTextBytes limit.
  v_text_bytes := 0;
  if p_document ? 'title' and p_document ->> 'title' is not null then
    v_text_bytes := v_text_bytes + octet_length(p_document ->> 'title');
  end if;
  if p_document ? 'paragraphsById' then
    for v_paragraph_id in select jsonb_object_keys(p_document -> 'paragraphsById') loop
      if (p_document -> 'paragraphsById' -> v_paragraph_id ->> 'sourceText') is not null then
        v_text_bytes := v_text_bytes + octet_length(p_document -> 'paragraphsById' -> v_paragraph_id ->> 'sourceText');
      end if;
    end loop;
  end if;
  if v_text_bytes > 131072 then
    raise exception 'Expression text exceeds the 128 KiB limit' using errcode = '22023';
  end if;

  -- Validate paragraphsById structure: each paragraph must have required fields.
  if p_document ? 'paragraphsById' then
    for v_paragraph_id in select jsonb_object_keys(p_document -> 'paragraphsById') loop
      -- Paragraph key must be a valid UUID.
      if v_paragraph_id::uuid is null then
        raise exception 'Paragraph map key must be a UUID' using errcode = '22023';
      end if;
      -- Paragraph id must match its map key.
      if (p_document -> 'paragraphsById' -> v_paragraph_id ->> 'id') <> v_paragraph_id then
        raise exception 'Paragraph id must match its map key' using errcode = '22023';
      end if;
      -- Required paragraph fields.
      if (p_document -> 'paragraphsById' -> v_paragraph_id ->> 'sourceText') is null then
        raise exception 'Paragraph is missing required field sourceText' using errcode = '22023';
      end if;
      if (p_document -> 'paragraphsById' -> v_paragraph_id ->> 'contentRevision') is null then
        raise exception 'Paragraph is missing required field contentRevision' using errcode = '22023';
      end if;
      if (p_document -> 'paragraphsById' -> v_paragraph_id ->> 'createdAt') is null then
        raise exception 'Paragraph is missing required field createdAt' using errcode = '22023';
      end if;
      if (p_document -> 'paragraphsById' -> v_paragraph_id ->> 'updatedAt') is null then
        raise exception 'Paragraph is missing required field updatedAt' using errcode = '22023';
      end if;
      -- contentRevision must be positive integer.
      if ((p_document -> 'paragraphsById' -> v_paragraph_id ->> 'contentRevision')::int) < 1 then
        raise exception 'Paragraph contentRevision must be a positive integer' using errcode = '22023';
      end if;
      -- sourceText must be non-empty meaningful text.
      if btrim((p_document -> 'paragraphsById' -> v_paragraph_id ->> 'sourceText')) = '' then
        raise exception 'Paragraph sourceText must not be empty' using errcode = '22023';
      end if;
    end loop;
  end if;

  -- Validate paragraphOrder: must be array of UUIDs, unique, complete.
  if p_document ? 'paragraphOrder' then
    if jsonb_typeof(p_document -> 'paragraphOrder') <> 'array' then
      raise exception 'paragraphOrder must be an array' using errcode = '22023';
    end if;
    -- Check each order entry is a UUID and references existing paragraph.
    for v_paragraph_id in select jsonb_array_elements_text(p_document -> 'paragraphOrder') loop
      if v_paragraph_id::uuid is null then
        raise exception 'paragraphOrder entries must be UUIDs' using errcode = '22023';
      end if;
      if not (p_document -> 'paragraphsById' ? v_paragraph_id) then
        raise exception 'paragraphOrder references unknown paragraph' using errcode = '22023';
      end if;
    end loop;
    -- Check uniqueness and completeness.
    if (
      select count(*) from jsonb_array_elements_text(p_document -> 'paragraphOrder')
    ) <> (
      select count(distinct value) from jsonb_array_elements_text(p_document -> 'paragraphOrder')
    ) then
      raise exception 'paragraphOrder contains duplicate IDs' using errcode = '22023';
    end if;
    if (
      select count(*) from jsonb_array_elements_text(p_document -> 'paragraphOrder')
    ) <> (
      select count(*) from jsonb_object_keys(p_document -> 'paragraphsById')
    ) then
      raise exception 'paragraphOrder must reference every paragraph exactly once' using errcode = '22023';
    end if;
  end if;

  -- Validate progressByParagraphId: every paragraph must have progress, keys match.
  if p_document ? 'progressByParagraphId' then
    for v_paragraph_id in select jsonb_object_keys(p_document -> 'progressByParagraphId') loop
      if not (p_document -> 'paragraphsById' ? v_paragraph_id) then
        raise exception 'Progress references missing paragraph' using errcode = '22023';
      end if;
      v_progress := p_document -> 'progressByParagraphId' -> v_paragraph_id;
      if (v_progress ->> 'paragraphId') <> v_paragraph_id then
        raise exception 'Progress paragraphId must match its map key' using errcode = '22023';
      end if;
      if (v_progress ->> 'status') not in ('memorized', 'not_memorized') then
        raise exception 'Progress status must be memorized or not_memorized' using errcode = '22023';
      end if;
      if (v_progress ->> 'status') = 'memorized' and (v_progress ->> 'completedAt') is null then
        raise exception 'Memorized progress requires completedAt' using errcode = '22023';
      end if;
      if (v_progress ->> 'status') = 'not_memorized' and (v_progress ->> 'completedAt') is not null then
        raise exception 'Unmemorized progress cannot have completedAt' using errcode = '22023';
      end if;
      if (v_progress ->> 'contentRevision') is null or (v_progress ->> 'contentRevision')::int < 1 then
        raise exception 'Progress contentRevision must be a positive integer' using errcode = '22023';
      end if;
    end loop;
    -- Every paragraph must have a progress entry.
    for v_paragraph_id in select jsonb_object_keys(p_document -> 'paragraphsById') loop
      if not (p_document -> 'progressByParagraphId' ? v_paragraph_id) then
        raise exception 'Every paragraph requires a progress record' using errcode = '22023';
      end if;
    end loop;
  end if;

  -- Compute idempotency hash over all semantically relevant request fields using
  -- a canonical JSONB representation to avoid delimiter collision issues.
  -- Includes: document content, schema version, deletion intent, device identity,
  -- expected revision, and expression identity. The expression_id is derived from the document.
  v_payload_hash := encode(
    extensions.digest(
      jsonb_build_object(
        'document', p_document,
        'schema_version', v_document_schema_version,
        'deleted', p_deleted,
        'device_id', p_device_id,
        'expected_revision', p_expected_revision,
        'expression_id', v_expression_id
      )::text,
      'sha256'
    ),
    'hex'
  );

  -- Serialize mutations for this user/expression so concurrent requests cannot interleave.
  -- Uses pg_advisory_xact_lock(key1 int4, key2 int4) with two 32-bit hash values.
  -- key1 = hashtext(user_id), key2 = hashtext(expression_id).
  -- Note: hashtext() returns a 32-bit signed integer. Collisions are possible
  -- (birthday bound ~77K distinct values for 50% probability). A collision would
  -- cause unrelated mutations to serialize unnecessarily but does NOT compromise
  -- data integrity because the expected-revision check still executes atomically
  -- within the transaction.
  v_lock_key1 := hashtext(v_user_id::text);
  v_lock_key2 := hashtext(v_expression_id::text);
  perform pg_advisory_xact_lock(v_lock_key1, v_lock_key2);

  -- Load the existing row, if any, for this user/expression.
  -- Use separate variables to avoid overwriting the immutable v_expression_id.
  select expression_id, document_schema_version, revision, deleted_at, document
    into v_loaded_expression_id, v_loaded_schema_version, v_existing_revision, v_existing_deleted_at, v_existing_document
    from public.expression_templates
   where user_id = v_user_id
     and expression_id = v_expression_id;

  -- Idempotent retry: has this mutation id already been accepted for this user?
  select payload_hash, expression_id, original_revision, original_deleted_at, original_status
    into v_existing_hash, v_ledger_expression_id, v_ledger_original_revision, v_ledger_original_deleted_at, v_ledger_original_status
    from private.expression_template_mutations
   where user_id = v_user_id
     and mutation_id = p_mutation_id;

  if found then
    v_mutation_id_reused := true;
    -- Reject reuse of mutation ID for a different expression or payload.
    if v_existing_hash <> v_payload_hash then
      raise exception 'Mutation ID was reused with a different payload' using errcode = '22023';
    end if;
    -- Verify the ledger entry matches our expression identity.
    if v_ledger_expression_id <> v_expression_id then
      raise exception 'Mutation ID was reused for a different expression' using errcode = '22023';
    end if;

    -- Return DUPLICATE status with the ORIGINAL mutation outcome from the ledger.
    return jsonb_build_object(
      'status', 'duplicate',
      'revision', v_ledger_original_revision,
      'expression_id', v_expression_id,
      'document_schema_version', v_document_schema_version,
      'deleted_at', v_ledger_original_deleted_at,
      'original_status', v_ledger_original_status,
      'mutation_id_reused', true
    );
  end if;

  -- Expected-revision check against the current server revision.
  if v_existing_revision is null then
    -- No existing row: creation is only valid at expected revision 0, and the new
    -- revision is 1.
    if p_expected_revision <> 0 then
      return jsonb_build_object(
        'status', 'conflict',
        'revision', null,
        'expression_id', v_expression_id,
        'document_schema_version', v_document_schema_version,
        'deleted_at', null,
        'mutation_id_reused', false
      );
    end if;
    v_revision := 1;
  else
    if p_deleted then
      -- Soft deletion: revision still increments; the row is marked deleted_at.
      if p_expected_revision <> v_existing_revision then
        return jsonb_build_object(
          'status', 'conflict',
          'revision', v_existing_revision,
          'expression_id', v_expression_id,
          'document_schema_version', v_document_schema_version,
          'deleted_at', v_existing_deleted_at,
          'mutation_id_reused', false
        );
      end if;
      v_revision := v_existing_revision + 1;
    else
      -- Update or restore (if previously deleted).
      if p_expected_revision <> v_existing_revision then
        return jsonb_build_object(
          'status', 'conflict',
          'revision', v_existing_revision,
          'expression_id', v_expression_id,
          'document_schema_version', v_document_schema_version,
          'deleted_at', v_existing_deleted_at,
          'mutation_id_reused', false
        );
      end if;
      v_revision := v_existing_revision + 1;
    end if;
  end if;

  -- Upsert the expression template row. Server-managed fields (revision,
  -- updated_at, last_mutation_id, last_payload_hash, deleted_at) are set by the
  -- server and are protected against client manipulation because this is a
  -- SECURITY DEFINER function and the client only supplies the document and
  -- metadata above.
  insert into public.expression_templates (
    user_id, expression_id, document_schema_version, document, revision,
    updated_at, updated_by_device_id, last_mutation_id, last_payload_hash, deleted_at
  ) values (
    v_user_id, v_expression_id, v_document_schema_version, p_document, v_revision,
    now(), p_device_id, p_mutation_id, v_payload_hash,
    case when p_deleted then now() else null end
  )
  on conflict (user_id, expression_id) do update
    set document_schema_version = excluded.document_schema_version,
        document = excluded.document,
        revision = excluded.revision,
        updated_at = now(),
        updated_by_device_id = excluded.updated_by_device_id,
        last_mutation_id = excluded.last_mutation_id,
        last_payload_hash = excluded.last_payload_hash,
        deleted_at = excluded.deleted_at
  where public.expression_templates.revision = excluded.revision - 1;

  -- Record the accepted mutation in the idempotency ledger with the original outcome.
  -- original_status is 'saved' for successful mutations.
  insert into private.expression_template_mutations (
    user_id, mutation_id, expression_id, revision, device_id, payload_hash, status,
    original_revision, original_deleted_at, original_status
  ) values (
    v_user_id, p_mutation_id, v_expression_id, v_revision, p_device_id, v_payload_hash,
    'saved',
    v_revision,
    case when p_deleted then now() else null end,
    'saved'
  );

  return jsonb_build_object(
    'status', 'saved',
    'revision', v_revision,
    'expression_id', v_expression_id,
    'document_schema_version', v_document_schema_version,
    'deleted_at', case when p_deleted then now() else null end,
    'mutation_id_reused', false
  );
end;
$function$;

alter function private.mutate_expression_template_internal(jsonb, uuid, uuid, integer, bigint, boolean)
  owner to postgres;
revoke all on function private.mutate_expression_template_internal(jsonb, uuid, uuid, integer, bigint, boolean)
  from public, anon, authenticated;

-- Public SECURITY DEFINER RPC wrapper. Clients call this; it derives ownership from auth.uid()
-- and delegates to the private implementation. No client-supplied user_id is accepted.
-- SECURITY DEFINER with empty search_path ensures the function runs with postgres privileges
-- to call the private function, while auth.uid() still returns the caller's JWT subject.
create or replace function public.mutate_expression_template(
  p_document jsonb,
  p_mutation_id uuid,
  p_device_id uuid,
  p_document_schema_version integer,
  p_expected_revision bigint,
  p_deleted boolean default false
)
returns jsonb
language sql
security definer
set search_path = ''
as $function$
  select private.mutate_expression_template_internal(
    p_document,
    p_mutation_id,
    p_device_id,
    p_document_schema_version,
    p_expected_revision,
    p_deleted
  );
$function$;

alter function public.mutate_expression_template(jsonb, uuid, uuid, integer, bigint, boolean)
  owner to postgres;
revoke all on function public.mutate_expression_template(jsonb, uuid, uuid, integer, bigint, boolean)
  from public, anon;
grant execute on function public.mutate_expression_template(jsonb, uuid, uuid, integer, bigint, boolean)
  to authenticated;

-- Do not alter schema-wide private privileges: the existing learning sync
-- depends on authenticated USAGE. Restrict only this expression RPC object.
revoke all on function private.mutate_expression_template_internal(jsonb, uuid, uuid, integer, bigint, boolean)
  from public, anon, authenticated;