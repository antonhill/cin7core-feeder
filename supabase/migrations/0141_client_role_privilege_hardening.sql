-- 0141: least privilege for the client roles (anon, authenticated) in schema public.
-- Tracked privately; NOT APPLIED ANYWHERE. Applying it to any hosted database needs explicit owner approval.
-- Standalone and idempotent: works from the catalog, so it does not depend on which earlier migrations a database has.
-- Result: anon holds nothing; authenticated can read (still filtered by RLS) and execute what it could before, but cannot write
-- directly (every application write goes through the service role); service_role is unchanged. Includes the effect of 0134.
-- authenticated and service_role keep every function EXECUTE they have today (re-granted explicitly before PUBLIC is revoked).
-- Side effect: functions the migration role creates outside public/extensions (including pg_temp test helpers) no longer get
-- PUBLIC EXECUTE by default; grant it explicitly where needed. Other platform roles lose PUBLIC EXECUTE on public functions.
-- ONE statement block, so it is atomic however it is run: if the final self-check fails, nothing changes.

do $$
declare
  r record;
  bad text;
begin
  -- 1. Functions: pin what authenticated / service_role can execute today, then remove PUBLIC and anon.
  for r in
    select p.oid::regprocedure::text as f, case p.prokind when 'p' then 'procedure' else 'function' end as kind,
           has_function_privilege('authenticated', p.oid, 'execute') as auth_x,
           has_function_privilege('service_role', p.oid, 'execute') as service_x
    from pg_proc p where p.pronamespace = 'public'::regnamespace
  loop
    if r.auth_x then execute format('grant execute on %s %s to authenticated', r.kind, r.f); end if;
    if r.service_x then execute format('grant execute on %s %s to service_role', r.kind, r.f); end if;
    execute format('revoke execute on %s %s from public, anon', r.kind, r.f);
  end loop;

  -- 2. anon holds nothing on tables, views or sequences (the app uses the anon key for Supabase Auth only).
  revoke all privileges on all tables in schema public from public, anon;
  revoke all privileges on all sequences in schema public from public, anon;

  -- 3. authenticated: no direct writes, no truncate/references/trigger/maintain (RLS does not restrict TRUNCATE at all).
  revoke insert, update, delete, truncate, references, trigger, maintain on all tables in schema public from authenticated;
  revoke update on all sequences in schema public from authenticated;

  -- 4. Stop new objects created by the migration role from being over-granted again.
  alter default privileges for role postgres in schema public revoke all on tables from public, anon;
  alter default privileges for role postgres in schema public revoke insert, update, delete, truncate, references, trigger, maintain on tables from authenticated;
  alter default privileges for role postgres in schema public revoke all on sequences from public, anon;
  alter default privileges for role postgres in schema public revoke update on sequences from authenticated;
  alter default privileges for role postgres in schema public revoke execute on functions from anon;
  -- PUBLIC's EXECUTE on new functions is a global default: a per-schema revoke cannot remove it.
  alter default privileges for role postgres revoke execute on functions from public;
  alter default privileges for role postgres in schema public grant execute on functions to authenticated, service_role;
  -- Extension functions installed later by the migration role must stay callable, as they are today.
  if exists (select 1 from pg_namespace where nspname = 'extensions') then
    alter default privileges for role postgres in schema extensions grant execute on functions to public;
  end if;

  -- 5. Refuse to finish unless the EFFECTIVE privileges (direct, PUBLIC and inherited) are as intended.
  select string_agg(x, '; ') into bad from (
    select 'anon on ' || c.oid::regclass::text as x from pg_class c
      where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'v', 'm', 'f')
        and (has_table_privilege('anon', c.oid, 'select,insert,update,delete,truncate,references,trigger,maintain')
             or has_any_column_privilege('anon', c.oid, 'select,insert,update,references'))
    union all
    select 'anon on sequence ' || c.oid::regclass::text from pg_class c
      where c.relnamespace = 'public'::regnamespace and case when c.relkind = 'S' then has_sequence_privilege('anon', c.oid, 'usage,select,update') else false end
    union all
    select 'anon execute ' || p.oid::regprocedure::text from pg_proc p
      where p.pronamespace = 'public'::regnamespace and has_function_privilege('anon', p.oid, 'execute')
    union all
    select 'authenticated on ' || c.oid::regclass::text from pg_class c
      where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'v', 'm', 'f')
        and (has_table_privilege('authenticated', c.oid, 'insert,update,delete,truncate,references,trigger,maintain')
             or has_any_column_privilege('authenticated', c.oid, 'insert,update,references'))
    union all
    select 'authenticated update on sequence ' || c.oid::regclass::text from pg_class c
      where c.relnamespace = 'public'::regnamespace and case when c.relkind = 'S' then has_sequence_privilege('authenticated', c.oid, 'update') else false end
    union all
    select 'default privilege ' || d.defaclobjtype::text || ' ' || a.privilege_type || ' for ' || case when a.grantee = 0 then 'public' else a.grantee::regrole::text end
      from pg_default_acl d, lateral aclexplode(d.defaclacl) a
      where d.defaclrole = 'postgres'::regrole and (d.defaclnamespace = 'public'::regnamespace or d.defaclnamespace = 0)
        and ((a.grantee = 0 or a.grantee = 'anon'::regrole) or (a.grantee = 'authenticated'::regrole and a.privilege_type not in ('SELECT', 'USAGE', 'EXECUTE')))
  ) s;
  if bad is not null then raise exception '0141 left excess privileges: %', bad; end if;
end $$;
