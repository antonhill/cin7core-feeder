-- NEWQUIP UAT BOOTSTRAP: PRE-FLIGHT (READ-ONLY). Target: Supabase project bsjxshhpsvdecwtevrer ONLY.
-- Run with execute_sql / psql against the target BEFORE any migration. Every statement is a catalog SELECT; nothing is written.
-- The project ref itself is not stored in the database: prove identity FIRST with the Supabase tool get_project_url (and get_project)
-- on project id bsjxshhpsvdecwtevrer; the URL must be https://bsjxshhpsvdecwtevrer.supabase.co. Do this twice (before and immediately
-- before the first migration) and record both outputs. NEVER run this plan against pnzwjqjovxxdikxtfngq (production, "cin7toolbox").

-- P1 database identity and version
select current_database() as db, current_setting('server_version') as server_version, current_user as connected_as,
       (select count(*) from pg_database) as databases;

-- P2 EMPTY: no user tables outside the platform schemas (expect 0 rows)
select n.nspname as schema, c.relname as relation, c.relkind
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where c.relkind in ('r','p','v','m','f')
  and n.nspname not in ('pg_catalog','information_schema','pg_toast','auth','storage','realtime','vault','extensions','graphql','graphql_public','pgsodium','pgsodium_masks','supabase_functions','supabase_migrations','net','cron','pgbouncer','_realtime','_analytics')
order by 1,2;

-- P3 EMPTY: public schema has no tables, functions or types of its own (expect all 0)
select (select count(*) from pg_tables where schemaname = 'public') as public_tables,
       (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public') as public_functions,
       (select count(*) from pg_type t join pg_namespace n on n.oid = t.typnamespace where n.nspname = 'public' and t.typtype = 'e') as public_enums;

-- P4 EMPTY: no migrations recorded (expect table missing or 0 rows)
select to_regclass('supabase_migrations.schema_migrations') as ledger_table;
-- if the ledger table exists, run: select count(*) from supabase_migrations.schema_migrations;   -- expect 0

-- P5 EMPTY: no auth users, no storage objects (expect 0 and 0)
select (select count(*) from auth.users) as auth_users, (select count(*) from storage.objects) as storage_objects, (select count(*) from storage.buckets) as storage_buckets;

-- P6 NOT PRODUCTION markers: production-only objects must not exist (expect all NULL)
select to_regclass('public.cin7_instances') as cin7_instances, to_regclass('public.organisations') as organisations,
       to_regclass('public.newquip_quotes') as newquip_quotes, to_regclass('public.org_members') as org_members;

-- P7 baseline platform roles exist (informational: anon, authenticated, service_role, postgres must all be present)
select rolname from pg_roles where rolname in ('anon','authenticated','service_role','postgres','authenticator') order by 1;

-- P8 required extensions already available/installed (informational; migrations create what they need)
select extname, extversion from pg_extension order by 1;
-- STOP CONDITION: if P2, P3, P4, P5 or P6 returns anything unexpected, STOP. Do not apply any migration. Report to the owner.
