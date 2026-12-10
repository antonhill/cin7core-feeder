-- 0146: single-use Manager confirmations for Production Cin7 writes (NewQuip).
-- Tracked in the repository; NOT APPLIED ANYWHERE. Applying it to any hosted database needs explicit owner approval.
-- Standalone: depends on organizations only. Service role only (the application is the sole reader and writer): RLS on, no policies, no client grants.
-- A confirmation is bound to ONE organisation, instance, action and payload hash, expires, and can be consumed once. The row IS the audit record of the confirmation.

create table if not exists newquip_write_confirmations (
  id               uuid primary key default gen_random_uuid(),
  org_id           uuid not null references organizations (id) on delete cascade,
  instance_id      uuid not null,
  action           text not null check (length(action) between 3 and 80),
  payload_hash     text not null check (payload_hash ~ '^[0-9a-f]{64}$'),
  confirmed_by_email text not null check (length(confirmed_by_email) > 3),
  reason           text not null check (length(btrim(reason)) >= 10),
  created_at       timestamptz not null default clock_timestamp(),
  expires_at       timestamptz not null,
  consumed_at      timestamptz,
  consumed_by_email text,
  check (expires_at > created_at and expires_at <= created_at + interval '30 minutes'),
  check ((consumed_at is null) = (consumed_by_email is null))
);
create index if not exists newquip_write_confirmations_open_idx on newquip_write_confirmations (org_id, instance_id, action) where consumed_at is null;

alter table newquip_write_confirmations enable row level security;
revoke all on newquip_write_confirmations from anon, authenticated;
grant select, insert, update on newquip_write_confirmations to service_role;

-- Append-only except for the one-time consumption: nothing else may change, a consumed row never changes again, nothing is deleted while the organisation exists.
create or replace function newquip_write_confirmations_guard() returns trigger language plpgsql set search_path = public as $$
begin
  if tg_op = 'DELETE' then
    if exists (select 1 from organizations where id = old.org_id) then raise exception 'newquip_write_confirmations %: never deleted', old.id; end if;
    return old;
  end if;
  if old.consumed_at is not null then raise exception 'newquip_write_confirmations %: already consumed', old.id; end if;
  if new.id is distinct from old.id or new.org_id is distinct from old.org_id or new.instance_id is distinct from old.instance_id or new.action is distinct from old.action
     or new.payload_hash is distinct from old.payload_hash or new.confirmed_by_email is distinct from old.confirmed_by_email or new.reason is distinct from old.reason
     or new.created_at is distinct from old.created_at or new.expires_at is distinct from old.expires_at then
    raise exception 'newquip_write_confirmations %: only consumption may change a confirmation', old.id;
  end if;
  return new;
end;
$$;
drop trigger if exists newquip_write_confirmations_guard_trg on newquip_write_confirmations;
create trigger newquip_write_confirmations_guard_trg before update or delete on newquip_write_confirmations for each row execute function newquip_write_confirmations_guard();
