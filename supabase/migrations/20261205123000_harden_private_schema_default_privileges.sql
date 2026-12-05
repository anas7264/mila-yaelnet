-- Keep future objects in the private schema closed to API roles by default.
-- Existing object ACLs are managed explicitly by their own migrations.
alter default privileges for role postgres in schema private
  revoke all on tables from public, anon, authenticated;

alter default privileges for role postgres in schema private
  revoke execute on functions from public, anon, authenticated;
