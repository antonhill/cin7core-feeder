-- 0148: a database copy of each issued customer quotation PDF, and a token-verified function to read it, so the public portal no longer needs a Storage credential.
-- Tracked in the repository; NOT APPLIED ANYWHERE. Applying it to a hosted database needs explicit owner approval. Depends on 0115 (quotation documents) and 0147.
--
-- Why: Supabase Storage has no credential narrower than the service-role key, and the portal's PDF route was the only reason that key stayed in the portal deployment.
-- The application writes this copy at issue time (best effort: it works before this migration is applied, and the Storage file stays the master). The portal, in rpc mode, reads the
-- copy through portal_link_pdf, which authenticates by the link secret exactly like the 0147 functions, and which serves only the document the link is bound to.
-- Documents issued BEFORE this migration have no copy until an owner-approved backfill (backfillDocumentPdfCopies) runs; for those the portal in rpc mode says the PDF is not available online.

create table if not exists newquip_quote_document_pdfs (
  document_id uuid primary key references newquip_quote_documents(id) on delete cascade,
  org_id uuid not null references organizations(id) on delete cascade,
  pdf bytea not null check (octet_length(pdf) between 1 and 15000000),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now()
);
alter table newquip_quote_document_pdfs enable row level security;
revoke all on newquip_quote_document_pdfs from anon, authenticated, public, service_role;   -- 0141's default privileges would otherwise leave service_role DELETE and TRUNCATE on write-once evidence
grant select, insert on newquip_quote_document_pdfs to service_role;

-- the copy is evidence of what was issued: it can be written once and never changed
create or replace function newquip_quote_document_pdfs_guard() returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  if tg_op = 'UPDATE' then raise exception 'newquip_quote_document_pdfs: a stored copy is immutable'; end if;
  if tg_op = 'INSERT' and encode(sha256(new.pdf), 'hex') <> new.sha256 then raise exception 'newquip_quote_document_pdfs: sha256 does not match the file'; end if;
  return coalesce(new, old);
end $$;
drop trigger if exists newquip_quote_document_pdfs_guard_trg on newquip_quote_document_pdfs;
create trigger newquip_quote_document_pdfs_guard_trg before insert or update on newquip_quote_document_pdfs for each row execute function newquip_quote_document_pdfs_guard();

-- The PDF of the document a valid link is bound to. null for every refusal (wrong secret, other environment, revoked, expired, locked, quotation superseded, no copy).
create or replace function portal_link_pdf(p_link_id uuid, p_secret_hash text, p_env text) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare l newquip_response_links; q newquip_quotes; d newquip_quote_documents; c newquip_quote_document_pdfs;
begin
  select * into l from newquip_response_links where id = p_link_id;
  if not found or l.token_hash is distinct from p_secret_hash or l.environment is distinct from p_env then return null; end if;
  if l.revoked_at is not null or l.expires_at <= clock_timestamp() or l.attempts >= 25 then return null; end if;
  select * into q from newquip_quotes where org_id = l.org_id and id = l.quote_id;
  if not found or q.state <> 'MANAGER_APPROVED_FINAL' or q.baseline_hash is distinct from l.baseline_hash or q.revision is distinct from l.revision then return null; end if;
  select * into d from newquip_quote_documents where org_id = l.org_id and id = l.document_id and quote_id = l.quote_id;
  if not found or d.content_hash <> l.document_hash then return null; end if;
  select * into c from newquip_quote_document_pdfs where document_id = d.id and org_id = l.org_id;
  if not found then return null; end if;
  return jsonb_build_object('b64', encode(c.pdf, 'base64'), 'sha256', c.sha256);
end $$;
revoke all on function portal_link_pdf(uuid, text, text) from public;
grant execute on function portal_link_pdf(uuid, text, text) to anon, service_role;
