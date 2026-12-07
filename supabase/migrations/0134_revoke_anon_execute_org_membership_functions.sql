-- 0134: stop the `anon` role (and the PUBLIC pseudo-role) from executing is_org_member(uuid) and is_org_admin(uuid).
--
-- WHY. Both are SECURITY DEFINER helpers used by 77 RLS policies on main (counted from pg_policies; 0001, 0052, ...). Postgres grants EXECUTE on every new function to PUBLIC, and Supabase's default
-- privileges additionally grant it to anon / authenticated / service_role, so both functions were callable by an UNAUTHENTICATED client through PostgREST
-- (POST /rest/v1/rpc/is_org_member). The Supabase security advisor flags this (lint 0028 "anon_security_definer_function_executable").
-- Practical exposure was low: the bodies compare org_members.user_id with auth.uid(), and for role anon auth.uid() is NULL, so the answer is always false and nothing about any
-- organisation is revealed. It is still an unauthenticated entry point into a SECURITY DEFINER function that reads org_members, and it should not exist.
--
-- WHAT. Revoke EXECUTE from PUBLIC and anon (BOTH are needed: revoking from anon alone leaves the PUBLIC grant, which still covers anon), then grant explicitly to the roles
-- that legitimately need it:
--   authenticated  RLS policies evaluate these functions AS THE QUERYING ROLE, so revoking this would break every member-scoped read. Kept.
--   service_role   server-side code and policies/functions evaluated for service_role. Kept (it bypasses RLS but may call the functions directly).
--   postgres       the owner / migration role. Owners keep EXECUTE implicitly; granted explicitly for clarity.
-- SECURITY DEFINER functions that call these helpers are unaffected: the privilege check applies to the role the calling function runs as (its owner), not to the end user.
--
-- BEHAVIOUR CHANGE (accepted): a request made with the anon key to a table whose policy is `using (is_org_member(org_id))` previously returned an empty result; the policy now cannot be
-- evaluated for anon, so Postgres raises 42501 "permission denied for function". anon never had a legitimate read of those tables, and no application path queries them with the anon key
-- (the anon key is used only for Supabase Auth: src/supabase/browser.ts, server-session.ts, middleware.ts).
--
-- NOT CHANGED: default privileges for future functions (ALTER DEFAULT PRIVILEGES) are a platform-wide decision and are left for a separate, explicitly approved change.
-- IDEMPOTENT: every statement can be re-run. `create or replace function` preserves these grants, so a later redefinition of either function does not undo this.
-- ROLLBACK (restores the pre-0134 exposure): supabase/rollback/0134_revoke_anon_execute_org_membership_functions_rollback.sql
--
-- NOT APPLIED ANYWHERE. Applying it to any hosted database needs separate owner approval (see docs/security/revoke-anon-org-membership-functions-0134.md).

revoke execute on function public.is_org_member(uuid) from public;
revoke execute on function public.is_org_member(uuid) from anon;
revoke execute on function public.is_org_admin(uuid)  from public;
revoke execute on function public.is_org_admin(uuid)  from anon;

grant execute on function public.is_org_member(uuid) to authenticated, service_role, postgres;
grant execute on function public.is_org_admin(uuid)  to authenticated, service_role, postgres;
