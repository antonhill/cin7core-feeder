-- Optimistic-concurrency counter for the builder's version tables (additive; NOT applied to any hosted database). Review finding F1: publishing reads a draft, hashes its content and then
-- updates it; an edit landing in between would leave a content hash that does not match the published content. Every UPDATE now bumps `rev`, and the publish update is conditional on the rev it read.
alter table newquip_product_versions add column if not exists rev integer not null default 1;
alter table newquip_rule_versions add column if not exists rev integer not null default 1;

create or replace function newquip_builder_rev_bump() returns trigger language plpgsql set search_path = public as $$
begin
  new.rev := old.rev + 1;
  return new;
end;
$$;
revoke all on function newquip_builder_rev_bump() from public, anon, authenticated;
create trigger newquip_product_versions_rev_trg before update on newquip_product_versions for each row execute function newquip_builder_rev_bump();
create trigger newquip_rule_versions_rev_trg before update on newquip_rule_versions for each row execute function newquip_builder_rev_bump();
