-- Negative and compatibility checks for 0141. Wrapped in BEGIN/ROLLBACK: leaves nothing behind.
begin;

create table public.zz_priv_probe (id int);
create sequence public.zz_priv_probe_seq;
create function public.zz_priv_probe_fn() returns int language sql as 'select 1';

do $$
declare
  n int;
  r record;
  -- Whether this platform grants table access by default is read from the default privileges, which 0141 does not change for
  -- service_role, NOT from the grants on existing tables that are being checked.
  legacy boolean := exists (select 1 from pg_default_acl d, lateral aclexplode(d.defaclacl) a
    where d.defaclrole = 'postgres'::regrole and d.defaclnamespace = 'public'::regnamespace and d.defaclobjtype = 'r'
      and a.grantee = 'service_role'::regrole and a.privilege_type = 'SELECT');
begin
  -- Effective privileges (includes PUBLIC and inherited role grants).
  select count(*) into n from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','p','v','m','f')
    and (has_table_privilege('anon', c.oid, 'select,insert,update,delete,truncate,references,trigger,maintain')
         or has_any_column_privilege('anon', c.oid, 'select,insert,update,references'));
  if n <> 0 then raise exception 'anon still holds privileges on % relations (new objects included)', n; end if;

  select count(*) into n from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','p','v','m','f')
    and has_table_privilege('authenticated', c.oid, 'insert,update,delete,truncate,references,trigger,maintain');
  if n <> 0 then raise exception 'authenticated still holds write/truncate/references/trigger/maintain on % relations', n; end if;

  -- The ONLY functions anon may execute are the four token-verified public-portal functions of migrations 0147 and 0148 (each re-checks the link secret itself; see supabase/tests/portal-scoped-access.sql).
  -- Adding to this list is a deliberate, reviewed change to a public boundary.
  select count(*) into n from pg_proc p where p.pronamespace = 'public'::regnamespace and has_function_privilege('anon', p.oid, 'execute')
    and p.proname not in ('portal_link_bundle', 'portal_note_failed_attempt', 'portal_record_response', 'portal_link_pdf');
  if n <> 0 then raise exception 'anon can still execute % functions', n; end if;

  if has_sequence_privilege('anon', 'public.zz_priv_probe_seq', 'usage,select,update') then raise exception 'new sequence granted to anon'; end if;
  if has_sequence_privilege('authenticated', 'public.zz_priv_probe_seq', 'update') then raise exception 'new sequence: authenticated has update'; end if;

  -- Compatibility: what must keep working.
  if not has_function_privilege('authenticated', 'public.is_org_member(uuid)', 'execute')
     or not has_function_privilege('authenticated', 'public.is_org_admin(uuid)', 'execute') then
    raise exception 'authenticated lost the RLS helper functions';
  end if;
  if not has_function_privilege('authenticated', 'public.zz_priv_probe_fn()', 'execute')
     or not has_function_privilege('service_role', 'public.zz_priv_probe_fn()', 'execute') then
    raise exception 'new functions lost a grant that authenticated/service_role need';
  end if;

  -- Table access that the platform's default privileges grant. Production and existing projects have it; current local tooling
  -- (auto_expose_new_tables off) never grants it, so there is nothing for 0141 to have kept or removed there.
  if legacy then
    if not has_table_privilege('authenticated', 'public.org_members', 'select')
       or not has_table_privilege('authenticated', 'public.organizations', 'select') then
      raise exception 'authenticated lost a session read';
    end if;
      if not has_table_privilege('service_role', 'public.zz_priv_probe', 'select,insert,update,delete') then
        raise exception 'new tables lost a grant that service_role needs';
      end if;
    select count(*) into n from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','p','v','m')
      and not has_table_privilege('service_role', c.oid, 'select') and c.relname not like 'newquip\_%';
    if n <> 0 then raise exception 'service_role cannot select % relations', n; end if;
  else
    raise notice 'default table exposure is off here: table-access retention checks do not apply';
  end if;

  -- Behaviour: the statements really are refused when run as the client roles.
  for r in select * from (values
    ('anon', 'truncate public.organizations cascade'),
    ('anon', 'select * from public.organizations'),
    ('anon', 'insert into public.organizations (name) values (''x'')'),
    ('anon', 'select public.is_org_member(gen_random_uuid())'),
    ('anon', 'select public.is_org_admin(gen_random_uuid())'),
    ('authenticated', 'truncate public.organizations cascade'),
    ('authenticated', 'truncate public.org_members'),
    ('authenticated', 'truncate public.zz_priv_probe'),
    ('authenticated', 'insert into public.zz_priv_probe values (1)'),
    ('authenticated', 'update public.organizations set name = name'),
    ('authenticated', 'delete from public.org_members'),
    ('anon', 'select public.zz_priv_probe_fn()')) v(role_name, stmt)
  loop
    execute format('set local role %I', r.role_name);
    begin
      execute r.stmt;
      raise exception '% was allowed to: %', r.role_name, r.stmt;
    exception when insufficient_privilege then
      null;
    end;
    reset role;
  end loop;

  set local role authenticated;
  if legacy then
    perform count(*) from public.org_members;
    perform count(*) from public.organizations;
    perform public.is_org_member(gen_random_uuid());
  end if;
  reset role;
  raise notice 'ALL 0141 ASSERTIONS PASSED';
end $$;

rollback;
