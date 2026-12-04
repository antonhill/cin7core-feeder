-- Issue #317: serialise self-serve org creation per user.
--
-- createSelfServeOrgAction (src/app/signup/actions.ts) checks for an existing
-- org_members row and then calls create_self_serve_org, which (migration
-- 0076) inserted unconditionally. Two concurrent calls by the same freshly
-- verified user could both pass the check and create two orgs, each owned by
-- that user.
--
-- The check now also happens inside the function, under a per-user
-- transaction-scoped advisory lock. A second concurrent call waits for the
-- first to commit, then sees its membership row and returns that org's id
-- without inserting anything. The lock is released automatically at the end
-- of the calling transaction (one RPC call = one transaction).
--
-- Unchanged from 0076: signature (text, uuid), return type uuid, SECURITY
-- INVOKER (no SECURITY DEFINER), no pinned search_path, and the grants
-- (EXECUTE revoked from public, anon and authenticated; only the service
-- role used by the Server Action can call it). The action ignores the return
-- value, so returning the existing org id changes no TypeScript behaviour.
--
-- Idempotent: CREATE OR REPLACE plus the same revokes.

create or replace function create_self_serve_org(p_org_name text, p_user_id uuid)
returns uuid
language plpgsql
as $$
declare
  v_org_id uuid;
begin
  perform pg_advisory_xact_lock(hashtext(p_user_id::text));

  select org_id into v_org_id
  from org_members
  where user_id = p_user_id
  limit 1;
  if found then
    return v_org_id;
  end if;

  insert into organizations (name) values (p_org_name) returning id into v_org_id;
  insert into org_members (org_id, user_id, role) values (v_org_id, p_user_id, 'owner');
  return v_org_id;
end;
$$;

revoke all on function create_self_serve_org(text, uuid) from public;
revoke all on function create_self_serve_org(text, uuid) from anon, authenticated;
