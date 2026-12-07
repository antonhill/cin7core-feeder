-- Transactional test for migration 0134 (anon no longer executes is_org_member / is_org_admin; RLS for members still works). BEGIN/ROLLBACK, leaves no rows.
-- Covers: privilege matrix via has_function_privilege (anon false, PUBLIC false, authenticated/service_role/postgres true) for both functions; anon call is refused (42501);
-- authenticated member/admin/non-member answers; a representative RLS policy (uoms "org members read uoms": is_org_member) allows a member, hides another org from a non-member
-- and gives anon no rows; a policy that uses is_org_admin (cin7_instances) allows an admin and denies a plain member; service_role can still call both; `create or replace`
-- keeps the revoke. Run: psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/0134_revoke_anon_execute_org_membership_functions.test.sql  -> "ALL 0134 ... ASSERTIONS PASSED".
begin;
-- 0141 removes PUBLIC's default EXECUTE; this test calls its own temporary helpers as client roles (rolled back with the test).
alter default privileges for role postgres grant execute on functions to public;

grant select, insert, update, delete on uoms, cin7_instances, org_members to authenticated, anon;

create or replace function pg_temp.act_as(uid uuid) returns void language plpgsql as $$
begin
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', uid, 'role', 'authenticated')::text, true);
end $$;
create or replace function pg_temp.act_as_anon() returns void language plpgsql as $$
begin
  perform set_config('role', 'anon', true);
  perform set_config('request.jwt.claims', '', true);
end $$;
create or replace function pg_temp.act_as_service() returns void language plpgsql as $$
begin
  perform set_config('role', 'service_role', true);
  perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
end $$;
create or replace function pg_temp.reset_role() returns void language plpgsql as $$
begin perform set_config('role', 'postgres', true); perform set_config('request.jwt.claims', '', true); end $$;
create or replace function pg_temp.expect_denied(sql text, label text) returns void language plpgsql as $$
begin
  begin execute sql;
  exception when insufficient_privilege or check_violation then return;
  end;
  raise exception 'EXPECTED DENIED but succeeded: %', label;
end $$;

insert into auth.users (id) values
  ('00000000-0000-0000-0000-00000000d001'), ('00000000-0000-0000-0000-00000000d002'), ('00000000-0000-0000-0000-00000000d003');
insert into organizations (id, name) values
  ('00000000-0000-0000-0000-00000000e001', '0134 Org A'), ('00000000-0000-0000-0000-00000000e002', '0134 Org B');
insert into org_members (org_id, user_id, role) values
  ('00000000-0000-0000-0000-00000000e001', '00000000-0000-0000-0000-00000000d001', 'admin'),   -- A admin
  ('00000000-0000-0000-0000-00000000e001', '00000000-0000-0000-0000-00000000d002', 'member'),  -- A plain member
  ('00000000-0000-0000-0000-00000000e002', '00000000-0000-0000-0000-00000000d003', 'owner');   -- B owner (NOT a member of A)
insert into uoms (org_id, code, name) values
  ('00000000-0000-0000-0000-00000000e001', 'A-1', 'a uom'), ('00000000-0000-0000-0000-00000000e002', 'B-1', 'b uom');
insert into cin7_instances (org_id, name, account_id, application_key_encrypted) values
  ('00000000-0000-0000-0000-00000000e001', 'inst A', 'acct', 'ciphertext');

-- 1. privilege matrix (has_function_privilege resolves PUBLIC + role grants + inheritance, so this is the EFFECTIVE answer)
do $$
declare f text; r text; expected boolean;
begin
  foreach f in array array['public.is_org_member(uuid)', 'public.is_org_admin(uuid)'] loop
    foreach r in array array['anon', 'authenticated', 'service_role', 'postgres'] loop
      expected := r <> 'anon';
      if has_function_privilege(r, f, 'execute') is distinct from expected then
        raise exception '% EXECUTE for role % expected % got %', f, r, expected, has_function_privilege(r, f, 'execute');
      end if;
    end loop;
    -- the PUBLIC pseudo-role must have no ACL entry: grantee 0 = PUBLIC. (Revoking from anon alone would have left this in place.)
    if exists (select 1 from pg_proc p, aclexplode(p.proacl) a where p.oid = f::regprocedure and a.grantee = 0 and a.privilege_type = 'EXECUTE') then
      raise exception '% still has an EXECUTE grant to PUBLIC', f;
    end if;
  end loop;
end $$;

-- 2. anon cannot call either function (what /rest/v1/rpc/... does)
select pg_temp.act_as_anon();
select pg_temp.expect_denied('select is_org_member(''00000000-0000-0000-0000-00000000e001'')', 'anon is_org_member');
select pg_temp.expect_denied('select is_org_admin(''00000000-0000-0000-0000-00000000e001'')', 'anon is_org_admin');
select pg_temp.reset_role();

-- 3. authenticated: answers are correct
do $$
begin
  perform pg_temp.act_as('00000000-0000-0000-0000-00000000d001');  -- A admin
  if not is_org_member('00000000-0000-0000-0000-00000000e001') then raise exception 'admin should be a member of A'; end if;
  if not is_org_admin('00000000-0000-0000-0000-00000000e001') then raise exception 'admin should be admin of A'; end if;
  if is_org_member('00000000-0000-0000-0000-00000000e002') then raise exception 'A admin must not be a member of B'; end if;
  perform pg_temp.act_as('00000000-0000-0000-0000-00000000d002');  -- A plain member
  if not is_org_member('00000000-0000-0000-0000-00000000e001') then raise exception 'member should be a member of A'; end if;
  if is_org_admin('00000000-0000-0000-0000-00000000e001') then raise exception 'plain member must not be admin of A'; end if;
  perform pg_temp.act_as('00000000-0000-0000-0000-00000000d003');  -- B owner, outsider to A
  if is_org_member('00000000-0000-0000-0000-00000000e001') then raise exception 'outsider must not be a member of A'; end if;
  perform pg_temp.reset_role();
end $$;

-- 4. RLS policies that depend on the functions still allow members and still deny outsiders (as role authenticated)
do $$
declare n int;
begin
  perform pg_temp.act_as('00000000-0000-0000-0000-00000000d002');  -- A member: sees A's row only
  select count(*) into n from uoms;
  if n <> 1 then raise exception 'A member should see exactly 1 uom (their org''s), saw %', n; end if;
  select count(*) into n from uoms where org_id = '00000000-0000-0000-0000-00000000e002';
  if n <> 0 then raise exception 'A member must not see org B uoms'; end if;
  select count(*) into n from cin7_instances;                        -- is_org_admin policy: plain member denied
  if n <> 0 then raise exception 'plain member must not read cin7_instances (admin-only policy), saw %', n; end if;
  perform pg_temp.act_as('00000000-0000-0000-0000-00000000d001');  -- A admin: may read the instance row
  select count(*) into n from cin7_instances;
  if n <> 1 then raise exception 'A admin should read the instance row, saw %', n; end if;
  perform pg_temp.act_as('00000000-0000-0000-0000-00000000d003');  -- B owner: sees only B's product, none of A's
  select count(*) into n from uoms where org_id = '00000000-0000-0000-0000-00000000e001';
  if n <> 0 then raise exception 'outsider must not see org A uoms'; end if;
  select count(*) into n from uoms;
  if n <> 1 then raise exception 'B owner should see exactly 1 uom, saw %', n; end if;
  perform pg_temp.reset_role();
end $$;

-- 5. anon gets NO rows from a member-gated table: after 0134 the policy cannot even be evaluated (42501) instead of returning an empty set. Either outcome leaks nothing; a returned row would be a failure.
do $$
declare n int := 0; denied boolean := false;
begin
  perform pg_temp.act_as_anon();
  begin select count(*) into n from uoms;
  exception when insufficient_privilege then denied := true;
  end;
  perform pg_temp.reset_role();
  if n <> 0 then raise exception 'anon must not read uoms rows, saw %', n; end if;
  raise notice '0134: anon read of uoms -> %', case when denied then 'permission denied for function (42501), as documented' else '0 rows' end;
end $$;

-- 6. service_role can still call both (returns false: auth.uid() is null for it, but the call must not raise)
do $$
declare ok boolean;
begin
  perform pg_temp.act_as_service();
  ok := is_org_member('00000000-0000-0000-0000-00000000e001');
  ok := is_org_admin('00000000-0000-0000-0000-00000000e001');
  perform pg_temp.reset_role();
end $$;

-- 7. a later `create or replace` of the function keeps the revoke (ACL is preserved), so redefining it elsewhere cannot silently undo 0134
create or replace function is_org_member(check_org_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from org_members where org_id = check_org_id and user_id = auth.uid());
$$;
do $$
begin
  if has_function_privilege('anon', 'public.is_org_member(uuid)', 'execute') then raise exception 'create or replace re-granted EXECUTE to anon'; end if;
  if not has_function_privilege('authenticated', 'public.is_org_member(uuid)', 'execute') then raise exception 'create or replace lost the authenticated grant'; end if;
end $$;

do $$ begin raise notice 'ALL 0134 REVOKE-ANON-ORG-MEMBERSHIP-FUNCTIONS ASSERTIONS PASSED'; end $$;

rollback;
