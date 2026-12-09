-- NewQuip Phase 1A builder foundation, part 2 of 2: versioned rule sets (rules as data; additive; NOT applied to any hosted database).
-- Same lifecycle and the same immutability guard as 0135 (newquip_builder_version_guard). A rule set holds the typed rules the one generic evaluator
-- (src/lib/newquip-builder/evaluator.ts) interprets; Grower House is seeded as data, with no per-template code.

create table if not exists newquip_rule_sets (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references organizations (id) on delete cascade,
  key          text not null check (key ~ '^[a-z0-9][a-z0-9_-]{1,63}$'),
  name         text not null check (length(btrim(name)) > 0),
  created_by_email text not null,
  created_at   timestamptz not null default clock_timestamp(),
  unique (org_id, key)
);
create or replace function newquip_rule_sets_guard() returns trigger language plpgsql set search_path = public as $$
begin
  if tg_op = 'DELETE' then
    if exists (select 1 from organizations where id = old.org_id) then raise exception 'newquip_rule_sets %: rule sets are retired through their versions, never deleted', old.id; end if;
    return old;
  end if;
  if new.org_id is distinct from old.org_id or new.key is distinct from old.key or new.created_by_email is distinct from old.created_by_email or new.created_at is distinct from old.created_at then
    raise exception 'newquip_rule_sets %: key and organisation are immutable', old.id;
  end if;
  return new;
end;
$$;
revoke all on function newquip_rule_sets_guard() from public, anon, authenticated;
create trigger newquip_rule_sets_guard_trg before update or delete on newquip_rule_sets for each row execute function newquip_rule_sets_guard();

create table if not exists newquip_rule_versions (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references organizations (id) on delete cascade,
  rule_set_id  uuid not null references newquip_rule_sets (id) on delete cascade,
  version      integer not null check (version >= 1),
  status       text not null default 'DRAFT' check (status in ('DRAFT', 'PUBLISHED', 'RETIRED')),
  rules        jsonb not null check (jsonb_typeof(rules) = 'array'),
  content_hash text check (content_hash is null or content_hash ~ '^[0-9a-f]{64}$'),
  reason       text not null check (length(btrim(reason)) > 0),
  created_by_email text not null,
  created_at   timestamptz not null default clock_timestamp(),
  published_by_email text,
  published_at timestamptz,
  retired_at   timestamptz,
  unique (rule_set_id, version),
  check ((status = 'DRAFT') = (published_at is null)),
  check ((status = 'RETIRED') = (retired_at is not null)),
  check (status = 'DRAFT' or (jsonb_array_length(rules) > 0 and content_hash is not null and published_by_email is not null))
);
create index if not exists newquip_rule_versions_set_idx on newquip_rule_versions (rule_set_id, version);
create trigger newquip_rule_versions_guard_trg before insert or update or delete on newquip_rule_versions
  for each row execute function newquip_builder_version_guard('newquip_rule_sets', 'rule_set_id', 'rules');

alter table newquip_rule_sets enable row level security;
alter table newquip_rule_versions enable row level security;
revoke all on newquip_rule_sets, newquip_rule_versions from anon, authenticated;
