-- Gemini usage metering is intentionally isolated from learner progress.
-- Only the authenticated user's date/count metadata is stored; prompts,
-- generated answers, email addresses, and API tokens are never persisted here.

create schema if not exists private;
revoke all on schema private from public, anon;
grant usage on schema private to authenticated;

create table if not exists private.gemini_ai_usage (
  user_id uuid not null references auth.users(id) on delete cascade,
  usage_date date not null,
  request_count integer not null default 0 check (request_count between 0 and 20),
  last_request_at timestamptz,
  created_at timestamptz not null default pg_catalog.now(),
  updated_at timestamptz not null default pg_catalog.now(),
  primary key (user_id, usage_date)
);

alter table private.gemini_ai_usage enable row level security;
revoke all on table private.gemini_ai_usage from public, anon, authenticated, service_role;

-- A global daily ceiling protects the project key if many accounts are created
-- or an authenticated account is abused. Keep this higher than the per-user cap.
create table if not exists private.gemini_ai_global_usage (
  usage_date date primary key,
  request_count integer not null default 0 check (request_count between 0 and 100),
  updated_at timestamptz not null default pg_catalog.now()
);

alter table private.gemini_ai_global_usage enable row level security;
revoke all on table private.gemini_ai_global_usage from public, anon, authenticated, service_role;

-- The internal function re-derives ownership from auth.uid(). A caller cannot
-- supply another user ID. The fixed empty search_path prevents object shadowing.
create or replace function private.consume_gemini_ai_quota_internal()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_user_id uuid := auth.uid();
  v_now timestamptz := pg_catalog.now();
  v_usage_date date;
  v_count integer;
  v_global_count integer;
  v_last_request_at timestamptz;
  v_reset_at timestamptz;
begin
  if v_user_id is null then
    return pg_catalog.jsonb_build_object('allowed', false, 'reason', 'unauthenticated');
  end if;

  v_usage_date := pg_catalog.timezone('UTC', v_now)::date;
  v_reset_at := ((v_usage_date + 1)::timestamp at time zone 'UTC');

  -- Acquire the global lock before the per-user lock in every call. This
  -- fixed order prevents deadlocks while enforcing both ceilings atomically.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('gemini-global:' || v_usage_date::text, 0)
  );
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(v_user_id::text || ':' || v_usage_date::text, 0)
  );

  insert into private.gemini_ai_global_usage (usage_date)
  values (v_usage_date)
  on conflict (usage_date) do nothing;

  select request_count
    into v_global_count
    from private.gemini_ai_global_usage
   where usage_date = v_usage_date
   for update;

  insert into private.gemini_ai_usage (user_id, usage_date)
  values (v_user_id, v_usage_date)
  on conflict (user_id, usage_date) do nothing;

  select request_count, last_request_at
    into v_count, v_last_request_at
    from private.gemini_ai_usage
   where user_id = v_user_id and usage_date = v_usage_date
   for update;

  if v_last_request_at is not null and v_last_request_at > v_now - interval '1 second' then
    return pg_catalog.jsonb_build_object(
      'allowed', false, 'reason', 'cooldown',
      'retryAfterSeconds', 1, 'remaining', greatest(0, 20 - v_count),
      'globalRemaining', greatest(0, 100 - v_global_count),
      'resetAt', v_reset_at
    );
  end if;

  if v_count >= 20 then
    return pg_catalog.jsonb_build_object(
      'allowed', false, 'reason', 'daily_limit',
      'remaining', 0, 'globalRemaining', greatest(0, 100 - v_global_count),
      'resetAt', v_reset_at
    );
  end if;

  if v_global_count >= 100 then
    return pg_catalog.jsonb_build_object(
      'allowed', false, 'reason', 'global_daily_limit',
      'remaining', greatest(0, 20 - v_count), 'globalRemaining', 0,
      'resetAt', v_reset_at
    );
  end if;

  update private.gemini_ai_usage
     set request_count = v_count + 1,
         last_request_at = v_now,
         updated_at = v_now
   where user_id = v_user_id and usage_date = v_usage_date;

  update private.gemini_ai_global_usage
     set request_count = v_global_count + 1,
         updated_at = v_now
   where usage_date = v_usage_date;

  return pg_catalog.jsonb_build_object(
    'allowed', true,
    'remaining', 19 - v_count,
    'globalRemaining', 99 - v_global_count,
    'resetAt', v_reset_at
  );
end;
$function$;

alter function private.consume_gemini_ai_quota_internal() owner to postgres;
revoke all on function private.consume_gemini_ai_quota_internal() from public, anon, authenticated, service_role;
-- Authenticated EXECUTE is required because the public wrapper is SECURITY
-- INVOKER. Direct calls remain safe: the private function only uses auth.uid().
grant execute on function private.consume_gemini_ai_quota_internal() to authenticated;

create or replace function public.consume_gemini_ai_quota()
returns jsonb
language sql
security invoker
set search_path = ''
as $function$
  select private.consume_gemini_ai_quota_internal();
$function$;

alter function public.consume_gemini_ai_quota() owner to postgres;
revoke all on function public.consume_gemini_ai_quota() from public, anon;
grant execute on function public.consume_gemini_ai_quota() to authenticated;

comment on table private.gemini_ai_usage is
  'Daily per-user Gemini request counters only; no prompts, model responses, or access tokens are stored.';
comment on table private.gemini_ai_global_usage is
  'Daily project-wide Gemini request counter; no prompts, model responses, or user identifiers are stored.';
comment on function private.consume_gemini_ai_quota_internal() is
  'Atomically reserves one of 20 daily Gemini requests per user and 100 per project, with a one-second per-user cooldown.';
comment on function public.consume_gemini_ai_quota() is
  'Authenticated SECURITY INVOKER entrypoint for private Gemini quota metering.';
