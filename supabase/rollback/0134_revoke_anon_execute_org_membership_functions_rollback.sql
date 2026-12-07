-- ROLLBACK for 0134_revoke_anon_execute_org_membership_functions.sql. Run only with owner approval.
-- Restores the pre-0134 grants: EXECUTE for PUBLIC (Postgres default for new functions) plus the explicit anon / authenticated / service_role grants Supabase's default
-- privileges add. That re-opens the unauthenticated entry point 0134 closed (the functions return false for anon, see 0134's header), so roll back only if something
-- demonstrably depended on anon being able to evaluate them. Re-running is safe.
grant execute on function public.is_org_member(uuid) to public, anon, authenticated, service_role, postgres;
grant execute on function public.is_org_admin(uuid)  to public, anon, authenticated, service_role, postgres;
