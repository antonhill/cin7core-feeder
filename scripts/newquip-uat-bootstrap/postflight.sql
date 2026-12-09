-- NEWQUIP UAT BOOTSTRAP: POST-FLIGHT (READ-ONLY). Target: bsjxshhpsvdecwtevrer ONLY. Run after the last migration.
-- Expected values come from scripts/newquip-uat-bootstrap/expected-inventory.json (PGlite replay of the same manifest) and manifest.json.

-- V1 ledger vs manifest, compared BY NAME AND APPLY ORDER ONLY. apply_migration records its OWN timestamp as the ledger version, so versions are
-- NOT compared (they will not equal 0001..0140). Expect 135 rows; 0095 absent by name; names of 0134..0140 present exactly once.
select count(*) as applied from supabase_migrations.schema_migrations;
select version, name from supabase_migrations.schema_migrations where name like '%lbl_warehouse_performance_scorecard%';   -- expect 0 rows (0095 excluded)
select name, count(*) from supabase_migrations.schema_migrations where name in ('revoke_anon_execute_org_membership_functions','newquip_builder_catalogue','newquip_builder_rules','newquip_quote_templates','newquip_builder_revision_counter','newquip_builder_review_hardening','newquip_builder_publish_integrity') group by 1 order by 1;  -- expect 7 rows, each 1
select string_agg(version || E'\t' || name, E'\n' order by (version || '_' || name) collate "C") as ledger_in_apply_order from supabase_migrations.schema_migrations;
-- feed ledger_in_apply_order to: node scripts/newquip-uat-bootstrap/verify-ledger.mjs <file>   (compares NAME + order with manifest.json; versions ignored)

-- V2 object counts (public schema). Expected from PGlite replay: tables 121, views 1, matviews 0, functions 137, policies 56, triggers 78, indexes 278, enums 14, rls_enabled_tables 121
select
 (select count(*) from pg_tables where schemaname='public') as tables,
 (select count(*) from pg_views where schemaname='public') as views,
 (select count(*) from pg_matviews where schemaname='public') as materialized_views,
 (select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.prokind in ('f','p')) as functions,
 (select count(*) from pg_policies where schemaname='public') as policies,
 (select count(*) from pg_trigger t join pg_class c on c.oid=t.tgrelid join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and not t.tgisinternal) as triggers,
 (select count(*) from pg_indexes where schemaname='public') as indexes,
 (select count(*) from pg_type t join pg_namespace n on n.oid=t.typnamespace where n.nspname='public' and t.typtype='e') as types_enum,
 (select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind='r' and c.relrowsecurity) as rls_enabled_tables;

-- V3 name inventories for exact comparison (same five queries as compare-names.mjs): save each JSON array into live-names.json, then
--    node scripts/newquip-db-rehearsal/compare-names.mjs live-names.json scripts/newquip-uat-bootstrap/expected-inventory.json   (exit 0 = identical names)
select coalesce(json_agg(tablename order by 1),'[]') from pg_tables where schemaname='public';
select coalesce(json_agg(viewname order by 1),'[]') from pg_views where schemaname='public';
select coalesce(json_agg(distinct p.proname order by p.proname),'[]') from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.prokind in ('f','p');
select coalesce(json_agg(tablename||'.'||policyname order by 1),'[]') from pg_policies where schemaname='public';
select coalesce(json_agg(c.relname||'.'||t.tgname order by 1),'[]') from pg_trigger t join pg_class c on c.oid=t.tgrelid join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and not t.tgisinternal;

-- V4 RLS: every public table has RLS enabled (expect 0 rows)
select c.relname from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind='r' and not c.relrowsecurity order by 1;

-- V5 grants. Hosted Supabase applies default privileges to anon/authenticated in public, unlike PGlite, so check what actually exists.
--  (a) newquip_* tables: anon/authenticated must hold NO table privilege (expect 0 rows; migrations 0135-0139 revoke them)
select table_name, grantee, privilege_type from information_schema.role_table_grants
where table_schema='public' and table_name like 'newquip\_%' and grantee in ('anon','authenticated','PUBLIC') order by 1,2,3;
--  (b) any public table where anon holds a privilege (informational: with RLS on and no policy it is not readable; list for the record)
select table_name, string_agg(privilege_type, ',') from information_schema.role_table_grants where table_schema='public' and grantee='anon' group by 1 order by 1;
--  (c) tables with RLS enabled and ZERO policies (expected: the service-role-only newquip tables; list for the record)
select c.relname from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind='r' and c.relrowsecurity and not exists (select 1 from pg_policies p where p.schemaname='public' and p.tablename=c.relname) order by 1;

-- V6 0134: helper functions (expect owner postgres, security definer, anon=false, authenticated=true, service_role=true, public_acl_entry=false)
select p.oid::regprocedure as fn, pg_get_userbyid(p.proowner) as owner, p.prosecdef as security_definer, p.proacl::text as acl,
       has_function_privilege('anon', p.oid, 'execute') as anon, has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
       has_function_privilege('service_role', p.oid, 'execute') as service_role, coalesce(p.proacl::text ~ '(^\{|,)=X/', false) as public_acl_entry
from pg_proc p where p.oid in ('public.is_org_member(uuid)'::regprocedure,'public.is_org_admin(uuid)'::regprocedure);
begin; set local role anon; select public.is_org_member(gen_random_uuid()); rollback;   -- expect ERROR 42501 (permission denied)

-- V7 builder functions (migrations 0135-0140) are not executable by client roles or PUBLIC (expect 0 rows).
-- Scoped to the builder: older trigger functions keep the default PUBLIC execute and are out of scope for this check.
select p.proname, r.rolname from pg_proc p join pg_namespace n on n.oid=p.pronamespace cross join (select rolname from pg_roles where rolname in ('anon','authenticated')) r
where n.nspname='public' and p.proname ~ '^newquip_(builder_|products_|rule_sets_|quote_template|quotes_template_pin)'
  and has_function_privilege(r.rolname, p.oid, 'execute');

-- V8 SCHEMA ONLY, NO DATA. (a) row-count sweep over ALL public tables: expect 0 rows returned (any table with rows is listed)
select t.table_name, (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from public.%I', t.table_name), false, true, '')))[1]::text::int as n
from information_schema.tables t where t.table_schema = 'public' and t.table_type = 'BASE TABLE'
and (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from public.%I', t.table_name), false, true, '')))[1]::text::int > 0 order by 1;
-- (b) auth and storage: expect auth_users 0, storage_objects 0, storage_buckets exactly 2
select (select count(*) from auth.users) as auth_users, (select count(*) from storage.objects) as storage_objects, (select count(*) from storage.buckets) as storage_buckets;
-- (c) buckets: expect exactly org-logos (public=true) and newquip-quote-documents (public=false)
select id, public from storage.buckets order by id;

-- V9 function-definition fidelity (byte-fidelity of what was applied). Save the JSON object as live-fndefs.json and run:
--    node scripts/newquip-uat-bootstrap/compare-fndefs.mjs live-fndefs.json     (against expected-fndefs.json from the PGlite replay of the same files)
select json_object_agg(p.oid::regprocedure::text, md5(pg_get_functiondef(p.oid)) order by p.oid::regprocedure::text)
from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.prokind in ('f','p');
