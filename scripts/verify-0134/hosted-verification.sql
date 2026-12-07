-- 0134 HOSTED TEST-ENVIRONMENT VERIFICATION. Run ONLY against a Supabase preview branch / dedicated test project, never production.
-- Run section A BEFORE applying 0134 and again AFTER; the diff is the evidence. Read-only except where marked.
-- A1 ownership, SECURITY DEFINER, raw ACL, per-role execute
select p.oid::regprocedure as fn, pg_get_userbyid(p.proowner) as owner, p.prosecdef as security_definer, p.proacl::text as acl,
       has_function_privilege('anon', p.oid, 'execute') as anon,
       has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
       has_function_privilege('service_role', p.oid, 'execute') as service_role,
       coalesce(p.proacl::text ~ '(^\{|,)=X/', false) as public_acl_entry
from pg_proc p where p.oid in ('public.is_org_member(uuid)'::regprocedure,'public.is_org_admin(uuid)'::regprocedure);
-- EXPECT after: owner postgres; anon=false; authenticated=true; service_role=true; public_acl_entry=false.
-- A2 policy callers (expect 77 on main-based schema; count differs on a branch that already has 0122/0127)
select count(*) as policies_calling_helpers from pg_policies
where coalesce(qual,'')||coalesce(with_check,'') ~ 'is_org_(member|admin)';
-- A3 other anon-executable SECURITY DEFINER functions in public (informational, follow-up list)
select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid=p.pronamespace
where n.nspname='public' and p.prosecdef and has_function_privilege('anon', p.oid, 'execute');
-- A4 behaviour as roles (run inside a transaction; rolled back)
begin; set local role anon;
  select public.is_org_member(gen_random_uuid());      -- BEFORE: false.  AFTER: ERROR 42501
rollback;
-- A5 compatibility as an authenticated member (substitute a real test user id and org id from the TEST database)
-- begin; set local role authenticated; select set_config('request.jwt.claims','{"sub":"<test-user-uuid>","role":"authenticated"}',true);
--   select public.is_org_member('<test-org-uuid>'), public.is_org_admin('<test-org-uuid>'); rollback;
-- Then through the app UI on the test deployment: sign in by email code, load dashboard, a member list, and Settings > Team as admin.
-- ROLLBACK TEST (test env only): apply supabase/rollback/0134_*_rollback.sql, re-run A1 (expect anon=true, public entry present), re-apply 0134, re-run A1.
