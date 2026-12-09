-- NewQuip builder review hardening (additive; NOT applied to any hosted database).
-- 1) Separation of duties on template approval: the approver must not be the person who submitted the version, unless an explicit, reasoned single-Manager override is recorded on the version
--    (enforced here in the database; the store and action add the configuration switch, default ENFORCED).
-- 2) A parent (product, rule set, template) that never received a version can be removed, so a failed "create parent + first draft" can clean up its orphan instead of leaving it behind.

alter table newquip_quote_template_versions add column if not exists sod_override_reason text check (sod_override_reason is null or length(btrim(sod_override_reason)) > 0);

create or replace function newquip_quote_template_versions_sod_guard() returns trigger language plpgsql set search_path = public as $$
begin
  if new.sod_override_reason is distinct from old.sod_override_reason and not (old.status = 'REVIEW' and new.status = 'PUBLISHED') then
    raise exception 'newquip_quote_template_versions %: the self-approval override can only be recorded when publishing', old.id;
  end if;
  if old.status = 'REVIEW' and new.status = 'PUBLISHED' and lower(btrim(new.approved_by_email)) is not distinct from lower(btrim(old.submitted_by_email)) and new.sod_override_reason is null then
    raise exception 'newquip_quote_template_versions %: the approver must be someone other than the submitter (or an explicit override reason must be recorded)', old.id;
  end if;
  return new;
end;
$$;
revoke all on function newquip_quote_template_versions_sod_guard() from public, anon, authenticated;
drop trigger if exists newquip_quote_template_versions_sod_trg on newquip_quote_template_versions;
create trigger newquip_quote_template_versions_sod_trg before update on newquip_quote_template_versions for each row execute function newquip_quote_template_versions_sod_guard();

create or replace function newquip_products_guard() returns trigger language plpgsql set search_path = public as $$
begin
  if tg_op = 'DELETE' then
    if exists (select 1 from organizations where id = old.org_id) and exists (select 1 from newquip_product_versions where product_id = old.id) then
      raise exception 'newquip_products %: products are retired through their versions, never deleted', old.id;
    end if;
    return old;
  end if;
  if new.org_id is distinct from old.org_id or new.key is distinct from old.key or new.kind is distinct from old.kind
     or new.created_by_email is distinct from old.created_by_email or new.created_at is distinct from old.created_at then
    raise exception 'newquip_products %: key, kind and organisation are immutable', old.id;
  end if;
  return new;
end;
$$;
create or replace function newquip_rule_sets_guard() returns trigger language plpgsql set search_path = public as $$
begin
  if tg_op = 'DELETE' then
    if exists (select 1 from organizations where id = old.org_id) and exists (select 1 from newquip_rule_versions where rule_set_id = old.id) then
      raise exception 'newquip_rule_sets %: rule sets are retired through their versions, never deleted', old.id;
    end if;
    return old;
  end if;
  if new.org_id is distinct from old.org_id or new.key is distinct from old.key or new.created_by_email is distinct from old.created_by_email or new.created_at is distinct from old.created_at then
    raise exception 'newquip_rule_sets %: key and organisation are immutable', old.id;
  end if;
  return new;
end;
$$;
create or replace function newquip_quote_templates_guard() returns trigger language plpgsql set search_path = public as $$
begin
  if tg_op = 'DELETE' then
    if exists (select 1 from organizations where id = old.org_id) and exists (select 1 from newquip_quote_template_versions where template_id = old.id) then
      raise exception 'newquip_quote_templates %: templates are retired through their versions, never deleted', old.id;
    end if;
    return old;
  end if;
  if new.org_id is distinct from old.org_id or new.key is distinct from old.key or new.created_by_email is distinct from old.created_by_email or new.created_at is distinct from old.created_at then
    raise exception 'newquip_quote_templates %: key and organisation are immutable', old.id;
  end if;
  return new;
end;
$$;
