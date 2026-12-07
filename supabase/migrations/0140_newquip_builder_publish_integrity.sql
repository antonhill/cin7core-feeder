-- NewQuip builder publish integrity (additive; NOT applied to any hosted database). Review follow-ups to 0139:
-- 1) The separation-of-duties / override trigger now also fires on INSERT, and the recorded override reason must be NULL on every transition except REVIEW -> PUBLISHED (so it cannot be pre-set on a draft
--    or while submitting for review, and is untouched afterwards).
-- 2) At publication the database itself checks, atomically, that the rule set and every product version the template resolved to are STILL PUBLISHED, in the same organisation, with the recorded content
--    hash. The referenced rows are locked FOR SHARE, so a concurrent retirement cannot slip in between this check and the commit: a retire between the application's re-resolution and its update cannot be frozen.

create or replace function newquip_quote_template_versions_sod_guard() returns trigger language plpgsql set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    if new.sod_override_reason is not null then
      raise exception 'newquip_quote_template_versions: a new draft carries no self-approval override';
    end if;
    return new;
  end if;
  if old.status = 'REVIEW' and new.status = 'PUBLISHED' then
    if lower(btrim(new.approved_by_email)) is not distinct from lower(btrim(old.submitted_by_email)) and new.sod_override_reason is null then
      raise exception 'newquip_quote_template_versions %: the approver must be someone other than the submitter (or an explicit override reason must be recorded)', old.id;
    end if;
    return new;
  end if;
  -- every other transition: the override reason is NULL until the publish transition, and unchanged afterwards
  if new.sod_override_reason is distinct from old.sod_override_reason then
    raise exception 'newquip_quote_template_versions %: the self-approval override can only be recorded when publishing', old.id;
  end if;
  if old.status in ('DRAFT', 'REVIEW') and new.sod_override_reason is not null then
    raise exception 'newquip_quote_template_versions %: the self-approval override must be empty until the publish transition', old.id;
  end if;
  return new;
end;
$$;
revoke all on function newquip_quote_template_versions_sod_guard() from public, anon, authenticated;
drop trigger if exists newquip_quote_template_versions_sod_trg on newquip_quote_template_versions;
create trigger newquip_quote_template_versions_sod_trg before insert or update on newquip_quote_template_versions for each row execute function newquip_quote_template_versions_sod_guard();

create or replace function newquip_quote_template_versions_refs_guard() returns trigger language plpgsql set search_path = public as $$
declare
  v_rule uuid; v_rule_hash text; v_item jsonb; v_found integer;
begin
  if not (old.status = 'REVIEW' and new.status = 'PUBLISHED') then return new; end if;
  if jsonb_typeof(new.resolved_refs -> 'ruleSet') is distinct from 'object' or jsonb_typeof(new.resolved_refs -> 'items') is distinct from 'array' then
    raise exception 'newquip_quote_template_versions %: the resolved references must name the rule set and the product list', old.id;
  end if;
  v_rule := (new.resolved_refs -> 'ruleSet' ->> 'versionId')::uuid;
  v_rule_hash := new.resolved_refs -> 'ruleSet' ->> 'contentHash';
  select count(*) into v_found from (
    select 1 from newquip_rule_versions where id = v_rule and org_id = new.org_id and status = 'PUBLISHED' and content_hash = v_rule_hash for share
  ) s;
  if v_found <> 1 then
    raise exception 'newquip_quote_template_versions %: the rule set version it resolved to is no longer published (or its content changed)', old.id;
  end if;
  for v_item in select * from jsonb_array_elements(new.resolved_refs -> 'items') loop
    select count(*) into v_found from (
      select 1 from newquip_product_versions where id = (v_item ->> 'versionId')::uuid and org_id = new.org_id and status = 'PUBLISHED' and content_hash = v_item ->> 'contentHash' for share
    ) s;
    if v_found <> 1 then
      raise exception 'newquip_quote_template_versions %: product version % it resolved to is no longer published (or its content changed)', old.id, v_item ->> 'productKey';
    end if;
  end loop;
  return new;
end;
$$;
revoke all on function newquip_quote_template_versions_refs_guard() from public, anon, authenticated;
create trigger newquip_quote_template_versions_refs_trg before update on newquip_quote_template_versions for each row execute function newquip_quote_template_versions_refs_guard();
