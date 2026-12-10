-- NewQuip Phase 1A builder foundation, part 1 of 2: versioned product / package catalogue + builder audit trail (additive; NOT applied to any hosted database).
-- Migration owner for the Phase 1 builder workstream: numbers 0135 and 0136 are reserved here (0131-0133 e-sign, 0134 anon revoke).
--
-- Model: a PRODUCT is a stable identity (key) per organisation; every definition of it is a VERSION that starts as a DRAFT, can be published once, and is then
-- IMMUTABLE (a database trigger enforces it, as 0109 does for package mappings). A published version can only be retired. A quotation that pins a version keeps
-- the exact definition it was approved against, whatever is published later. Access is service-role only (server actions authorise by role); the client roles
-- get nothing, so no policy (and no dependency on is_org_member, see 0134) is needed.

-- One generic guard for every builder "version" table (products here, rule sets in 0136, quote templates later). TG_ARGV: parent table, parent fk column, content column.
create or replace function newquip_builder_version_guard() returns trigger language plpgsql set search_path = public as $$
declare
  v_parent text := tg_argv[0];
  v_fk text := tg_argv[1];
  v_content text := tg_argv[2];
  v_new jsonb;
  v_old jsonb;
  v_org uuid;
  v_max integer;
begin
  if tg_op = 'DELETE' then
    if exists (select 1 from organizations where id = old.org_id) then
      if old.status <> 'DRAFT' then
        raise exception '% %: a published or retired version is never deleted', tg_table_name, old.id;
      end if;
    end if;
    return old; -- a draft may be discarded; rows also go with a deleted organisation
  end if;

  v_new := to_jsonb(new);
  if tg_op = 'INSERT' then
    if new.status <> 'DRAFT' then
      raise exception '% : a version is created as a DRAFT; publish it separately', tg_table_name;
    end if;
    execute format('select org_id from %I where id = $1', v_parent) into v_org using (v_new ->> v_fk)::uuid;
    if v_org is null or v_org is distinct from new.org_id then
      raise exception '% : the version''s organisation must be the parent''s organisation', tg_table_name;
    end if;
    execute format('select coalesce(max(version), 0) from %I where %I = $1', tg_table_name, v_fk) into v_max using (v_new ->> v_fk)::uuid;
    if new.version <> v_max + 1 then
      raise exception '% : the next version must be %', tg_table_name, v_max + 1;
    end if;
    if new.published_at is not null or new.published_by_email is not null or new.retired_at is not null then
      raise exception '% : a new draft carries no publication or retirement data', tg_table_name;
    end if;
    return new;
  end if;

  -- UPDATE
  v_old := to_jsonb(old);
  if new.org_id is distinct from old.org_id or v_new ->> v_fk is distinct from v_old ->> v_fk or new.version is distinct from old.version
     or new.created_by_email is distinct from old.created_by_email or new.created_at is distinct from old.created_at then
    raise exception '% %: identity columns are immutable', tg_table_name, old.id;
  end if;
  if old.status = 'RETIRED' then
    raise exception '% %: a retired version is final', tg_table_name, old.id;
  end if;
  if old.status = 'PUBLISHED' then
    -- content and publication data are frozen; the only change allowed is the one-way PUBLISHED -> RETIRED
    if new.status <> 'RETIRED' or new.retired_at is null
       or v_new -> v_content is distinct from v_old -> v_content or new.content_hash is distinct from old.content_hash
       or new.reason is distinct from old.reason or new.published_at is distinct from old.published_at or new.published_by_email is distinct from old.published_by_email then
      raise exception '% %: a published version is immutable; publish a new version instead', tg_table_name, old.id;
    end if;
    return new;
  end if;
  -- old.status = 'DRAFT'
  if new.status = 'DRAFT' then
    if new.published_at is not null or new.published_by_email is not null or new.retired_at is not null then
      raise exception '% %: publication data may only be set when publishing', tg_table_name, old.id;
    end if;
    return new;
  end if;
  if new.status = 'PUBLISHED' then
    if new.published_at is null or new.published_by_email is null or new.retired_at is not null or new.content_hash is null then
      raise exception '% %: publishing needs the publisher, the time and the content hash', tg_table_name, old.id;
    end if;
    return new;
  end if;
  raise exception '% %: illegal status change %->%', tg_table_name, old.id, old.status, new.status;
end;
$$;
revoke all on function newquip_builder_version_guard() from public, anon, authenticated;

-- Append-only audit trail of builder activity (create, edit, test, review, publish, retire).
create table if not exists newquip_builder_events (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references organizations (id) on delete cascade,
  entity_type  text not null check (entity_type in ('product', 'product_version', 'rule_set', 'rule_version', 'quote_template', 'quote_template_version')),
  entity_id    uuid not null,
  action       text not null check (length(btrim(action)) > 0),
  actor_email  text not null check (length(btrim(actor_email)) > 0),
  detail       jsonb not null default '{}'::jsonb check (jsonb_typeof(detail) = 'object'),
  created_at   timestamptz not null default clock_timestamp()
);
create index if not exists newquip_builder_events_entity_idx on newquip_builder_events (org_id, entity_type, entity_id, created_at);
create or replace function newquip_builder_events_guard() returns trigger language plpgsql set search_path = public as $$
begin
  if tg_op = 'DELETE' and not exists (select 1 from organizations where id = old.org_id) then return old; end if; -- organisation removal only
  raise exception 'newquip_builder_events is append-only';
end;
$$;
revoke all on function newquip_builder_events_guard() from public, anon, authenticated;
create trigger newquip_builder_events_guard_trg before update or delete on newquip_builder_events for each row execute function newquip_builder_events_guard();

create table if not exists newquip_products (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references organizations (id) on delete cascade,
  key          text not null check (key ~ '^[a-z0-9][a-z0-9_-]{1,63}$'),
  name         text not null check (length(btrim(name)) > 0),
  kind         text not null check (kind in ('ITEM', 'PACKAGE')),
  created_by_email text not null,
  created_at   timestamptz not null default clock_timestamp(),
  unique (org_id, key)
);
create or replace function newquip_products_guard() returns trigger language plpgsql set search_path = public as $$
begin
  if tg_op = 'DELETE' then
    if exists (select 1 from organizations where id = old.org_id) then raise exception 'newquip_products %: products are retired through their versions, never deleted', old.id; end if;
    return old;
  end if;
  if new.org_id is distinct from old.org_id or new.key is distinct from old.key or new.kind is distinct from old.kind
     or new.created_by_email is distinct from old.created_by_email or new.created_at is distinct from old.created_at then
    raise exception 'newquip_products %: key, kind and organisation are immutable', old.id;
  end if;
  return new;
end;
$$;
revoke all on function newquip_products_guard() from public, anon, authenticated;
create trigger newquip_products_guard_trg before update or delete on newquip_products for each row execute function newquip_products_guard();

create table if not exists newquip_product_versions (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references organizations (id) on delete cascade,
  product_id   uuid not null references newquip_products (id) on delete cascade,
  version      integer not null check (version >= 1),
  status       text not null default 'DRAFT' check (status in ('DRAFT', 'PUBLISHED', 'RETIRED')),
  -- [{ "id", "sku", "description", "qtyPerUnit", "unit", "priceSource", ... }]; validated by the application (src/lib/newquip-builder/product-schema.ts), shape-checked here
  components   jsonb not null check (jsonb_typeof(components) = 'array'),
  content_hash text check (content_hash is null or content_hash ~ '^[0-9a-f]{64}$'),
  reason       text not null check (length(btrim(reason)) > 0),
  created_by_email text not null,
  created_at   timestamptz not null default clock_timestamp(),
  published_by_email text,
  published_at timestamptz,
  retired_at   timestamptz,
  unique (product_id, version),
  check ((status = 'DRAFT') = (published_at is null)),
  check ((status = 'RETIRED') = (retired_at is not null)),
  check (status = 'DRAFT' or (jsonb_array_length(components) > 0 and content_hash is not null and published_by_email is not null))
);
create index if not exists newquip_product_versions_product_idx on newquip_product_versions (product_id, version);
create trigger newquip_product_versions_guard_trg before insert or update or delete on newquip_product_versions
  for each row execute function newquip_builder_version_guard('newquip_products', 'product_id', 'components');

alter table newquip_builder_events enable row level security;
alter table newquip_products enable row level security;
alter table newquip_product_versions enable row level security;
-- Service-role only (server actions authorise by role). The client roles get no access at all (TRUNCATE is not subject to RLS, so revoke explicitly).
revoke all on newquip_builder_events, newquip_products, newquip_product_versions from anon, authenticated;
