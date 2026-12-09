-- NewQuip Phase 1A builder, B3: quote templates with a reviewed lifecycle, copy lineage, and the pin on quotations (additive; NOT applied to any hosted database).
-- A TEMPLATE is a stable identity per organisation; each VERSION is a definition (input fields, sections, which rule set and products it uses) that moves
-- DRAFT -> REVIEW -> PUBLISHED -> RETIRED. Review is mandatory (no DRAFT -> PUBLISHED), content is frozen from the moment it is submitted for review, and a published
-- version is immutable (trigger). At publish the references to rule-set and product versions are RESOLVED to exact versions and content hashes and frozen with the version.
-- A quotation pins one published version (template_version_id, nullable: every existing quotation is legacy and keeps its code-defined template).
-- Migration owner: Phase 1 builder workstream. Service-role access only.

create table if not exists newquip_quote_templates (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references organizations (id) on delete cascade,
  key          text not null check (key ~ '^[a-z0-9][a-z0-9_-]{1,63}$'),
  name         text not null check (length(btrim(name)) > 0),
  created_by_email text not null,
  created_at   timestamptz not null default clock_timestamp(),
  unique (org_id, key)
);
create or replace function newquip_quote_templates_guard() returns trigger language plpgsql set search_path = public as $$
begin
  if tg_op = 'DELETE' then
    if exists (select 1 from organizations where id = old.org_id) then raise exception 'newquip_quote_templates %: templates are retired through their versions, never deleted', old.id; end if;
    return old;
  end if;
  if new.org_id is distinct from old.org_id or new.key is distinct from old.key or new.created_by_email is distinct from old.created_by_email or new.created_at is distinct from old.created_at then
    raise exception 'newquip_quote_templates %: key and organisation are immutable', old.id;
  end if;
  return new;
end;
$$;
revoke all on function newquip_quote_templates_guard() from public, anon, authenticated;
create trigger newquip_quote_templates_guard_trg before update or delete on newquip_quote_templates for each row execute function newquip_quote_templates_guard();

create table if not exists newquip_quote_template_versions (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references organizations (id) on delete cascade,
  template_id  uuid not null references newquip_quote_templates (id) on delete cascade,
  version      integer not null check (version >= 1),
  status       text not null default 'DRAFT' check (status in ('DRAFT', 'REVIEW', 'PUBLISHED', 'RETIRED')),
  definition   jsonb not null check (jsonb_typeof(definition) = 'object'),
  -- the exact rule-set / product versions (+ their content hashes) this version resolved to when it was published; null until then
  resolved_refs jsonb check (resolved_refs is null or jsonb_typeof(resolved_refs) = 'object'),
  content_hash text check (content_hash is null or content_hash ~ '^[0-9a-f]{64}$'),
  reason       text not null check (length(btrim(reason)) > 0),
  -- copy lineage: the version this one was copied from (any template of the organisation), null for an original
  parent_version_id uuid references newquip_quote_template_versions (id),
  created_by_email text not null,
  created_at   timestamptz not null default clock_timestamp(),
  submitted_by_email text,
  submitted_at timestamptz,
  approved_by_email text,
  approved_at  timestamptz,
  published_by_email text,
  published_at timestamptz,
  retired_at   timestamptz,
  rev          integer not null default 1, -- optimistic-concurrency counter, bumped on every update (see 0138)
  unique (template_id, version),
  check ((status in ('DRAFT')) = (submitted_at is null)),
  check ((status in ('PUBLISHED', 'RETIRED')) = (published_at is not null)),
  check ((status in ('PUBLISHED', 'RETIRED')) = (approved_at is not null)),
  check (status not in ('PUBLISHED', 'RETIRED') or (content_hash is not null and resolved_refs is not null and published_by_email is not null and approved_by_email is not null)),
  check ((status = 'RETIRED') = (retired_at is not null))
);
create index if not exists newquip_quote_template_versions_tpl_idx on newquip_quote_template_versions (template_id, version);

create or replace function newquip_quote_template_versions_guard() returns trigger language plpgsql set search_path = public as $$
declare v_org uuid; v_max integer; v_parent_org uuid;
begin
  if tg_op = 'DELETE' then
    if exists (select 1 from organizations where id = old.org_id) and old.status <> 'DRAFT' then
      raise exception 'newquip_quote_template_versions %: a version that has been submitted, published or retired is never deleted', old.id;
    end if;
    return old;
  end if;
  if tg_op = 'INSERT' then
    if new.status <> 'DRAFT' then raise exception 'newquip_quote_template_versions: a version is created as a DRAFT'; end if;
    select org_id into v_org from newquip_quote_templates where id = new.template_id;
    if v_org is null or v_org is distinct from new.org_id then raise exception 'newquip_quote_template_versions: the version''s organisation must be the template''s organisation'; end if;
    select coalesce(max(version), 0) into v_max from newquip_quote_template_versions where template_id = new.template_id;
    if new.version <> v_max + 1 then raise exception 'newquip_quote_template_versions: the next version must be %', v_max + 1; end if;
    if new.parent_version_id is not null then
      select org_id into v_parent_org from newquip_quote_template_versions where id = new.parent_version_id;
      if v_parent_org is distinct from new.org_id then raise exception 'newquip_quote_template_versions: a copy must come from a version of the same organisation'; end if;
    end if;
    if new.submitted_at is not null or new.approved_at is not null or new.published_at is not null or new.retired_at is not null or new.resolved_refs is not null or new.content_hash is not null then
      raise exception 'newquip_quote_template_versions: a new draft carries no review, publication or hash data';
    end if;
    return new;
  end if;
  -- UPDATE
  if new.org_id is distinct from old.org_id or new.template_id is distinct from old.template_id or new.version is distinct from old.version
     or new.created_by_email is distinct from old.created_by_email or new.created_at is distinct from old.created_at or new.parent_version_id is distinct from old.parent_version_id then
    raise exception 'newquip_quote_template_versions %: identity and lineage are immutable', old.id;
  end if;
  if old.status = 'RETIRED' then raise exception 'newquip_quote_template_versions %: a retired version is final', old.id; end if;
  if old.status = 'PUBLISHED' then
    if new.status <> 'RETIRED' or new.definition is distinct from old.definition or new.resolved_refs is distinct from old.resolved_refs or new.content_hash is distinct from old.content_hash
       or new.reason is distinct from old.reason or new.published_at is distinct from old.published_at or new.published_by_email is distinct from old.published_by_email
       or new.approved_at is distinct from old.approved_at or new.approved_by_email is distinct from old.approved_by_email
       or new.submitted_at is distinct from old.submitted_at or new.submitted_by_email is distinct from old.submitted_by_email then
      raise exception 'newquip_quote_template_versions %: a published version is immutable; copy it into a new draft instead', old.id;
    end if;
    return new;
  end if;
  if old.status = 'REVIEW' then
    -- content is frozen while in review: what is reviewed is exactly what is published
    if new.definition is distinct from old.definition or new.reason is distinct from old.reason then
      raise exception 'newquip_quote_template_versions %: content is frozen while in review; return it to draft to edit', old.id;
    end if;
    if new.status = 'DRAFT' then
      if new.submitted_at is not null or new.submitted_by_email is not null then raise exception 'newquip_quote_template_versions %: returning to draft clears the submission', old.id; end if;
      return new;
    end if;
    if new.status = 'PUBLISHED' then
      if new.submitted_at is distinct from old.submitted_at or new.submitted_by_email is distinct from old.submitted_by_email
         or new.approved_at is null or new.approved_by_email is null or new.published_at is null or new.published_by_email is null or new.content_hash is null or new.resolved_refs is null or new.retired_at is not null then
        raise exception 'newquip_quote_template_versions %: publishing needs the approval, the publication, the resolved references and the content hash', old.id;
      end if;
      return new;
    end if;
    raise exception 'newquip_quote_template_versions %: illegal status change REVIEW->%', old.id, new.status;
  end if;
  -- old.status = 'DRAFT'
  if new.status = 'DRAFT' then
    if new.submitted_at is not null or new.approved_at is not null or new.published_at is not null or new.resolved_refs is not null or new.content_hash is not null then
      raise exception 'newquip_quote_template_versions %: review data may only be set by the review steps', old.id;
    end if;
    return new;
  end if;
  if new.status = 'REVIEW' then
    if new.submitted_at is null or new.submitted_by_email is null or new.approved_at is not null or new.published_at is not null or new.resolved_refs is not null or new.content_hash is not null
       or new.definition is distinct from old.definition or new.reason is distinct from old.reason then
      raise exception 'newquip_quote_template_versions %: submitting for review records who and when, and changes nothing else', old.id;
    end if;
    return new;
  end if;
  raise exception 'newquip_quote_template_versions %: a draft must be reviewed before it is published (DRAFT->%)', old.id, new.status;
end;
$$;
create or replace function newquip_quote_template_versions_rev_bump() returns trigger language plpgsql set search_path = public as $$
begin
  new.rev := old.rev + 1;
  return new;
end;
$$;
revoke all on function newquip_quote_template_versions_rev_bump() from public, anon, authenticated;
create trigger newquip_quote_template_versions_rev_trg before update on newquip_quote_template_versions for each row execute function newquip_quote_template_versions_rev_bump();
revoke all on function newquip_quote_template_versions_guard() from public, anon, authenticated;
create trigger newquip_quote_template_versions_guard_trg before insert or update or delete on newquip_quote_template_versions
  for each row execute function newquip_quote_template_versions_guard();

alter table newquip_quote_templates enable row level security;
alter table newquip_quote_template_versions enable row level security;
revoke all on newquip_quote_templates, newquip_quote_template_versions from anon, authenticated;

-- The pin. Nullable: every existing quotation is legacy (its template is defined in code) and stays so. Once set it never changes, and it can only point at a PUBLISHED version of the same organisation.
alter table newquip_quotes add column if not exists template_version_id uuid references newquip_quote_template_versions (id);
create or replace function newquip_quotes_template_pin_guard() returns trigger language plpgsql set search_path = public as $$
declare v_status text; v_org uuid;
begin
  if tg_op = 'UPDATE' then
    if new.template_version_id is not distinct from old.template_version_id then return new; end if;
    if old.template_version_id is not null then raise exception 'newquip_quotes %: the template version a quotation was created under never changes', old.id; end if;
  end if;
  if new.template_version_id is not null then
    select status, org_id into v_status, v_org from newquip_quote_template_versions where id = new.template_version_id;
    if v_status is distinct from 'PUBLISHED' then raise exception 'newquip_quotes: a quotation can only be pinned to a PUBLISHED template version'; end if;
    if v_org is distinct from new.org_id then raise exception 'newquip_quotes: the template version belongs to another organisation'; end if;
  end if;
  return new;
end;
$$;
revoke all on function newquip_quotes_template_pin_guard() from public, anon, authenticated;
create trigger newquip_quotes_template_pin_guard_trg before insert or update of template_version_id on newquip_quotes
  for each row execute function newquip_quotes_template_pin_guard();
