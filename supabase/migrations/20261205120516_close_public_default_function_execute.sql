-- PostgreSQL's built-in default EXECUTE grant to PUBLIC is global.
-- A schema-scoped REVOKE cannot cancel that global grant, so remove the
-- global default for functions created by postgres. Existing per-schema
-- grants (for example public/storage -> anon/authenticated/service_role)
-- remain additive and continue to work.
alter default privileges for role postgres
  revoke execute on functions from public;

-- Keep API roles explicitly closed for future functions in the private schema.
alter default privileges for role postgres in schema private
  revoke execute on functions from anon, authenticated;
