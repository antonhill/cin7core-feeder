-- ROLLBACK for migrations 0144-0148. NOT a migration: this file lives outside supabase/migrations and is never applied automatically.
-- Run only on the owner's instruction, in ONE transaction, with the application already rolled back to a version that does not use these objects
-- (a build before PR #334, or one with NEWQUIP_PORTAL_DB_MODE unset and the Production write control left OFF, which is the default).
--
-- What it removes: 0148 PDF copies (re-creatable from Storage by the backfill), 0147 portal functions, 0146 write confirmations (single-use codes only),
-- 0145 origin tags (existing rows go back to untagged, which is how they started), 0144 claim-approval lock (restores the previous trigger body).
-- Data lost: the PDF copies, unspent confirmation codes, and the origin tags written after 0145. NOTHING else: no quotation, response, claim or email row is touched.
-- Order matters (reverse of application). After running, delete the five matching rows from supabase_migrations.schema_migrations (names ending
-- claim_approval_serialisation, outbox_origin_environment, newquip_write_confirmations, newquip_portal_scoped_access, newquip_portal_pdf_copies)
-- so a later re-apply is possible. Rehearsed on a production-shaped local database (see docs/newquip-rc3-migration-rehearsal.md).
begin;

-- 0148
drop function if exists portal_link_pdf(uuid, text, text);
drop table if exists newquip_quote_document_pdfs;
drop function if exists newquip_quote_document_pdfs_guard();

-- 0147
drop function if exists portal_record_response(uuid, text, text, jsonb, jsonb);
drop function if exists portal_note_failed_attempt(uuid, text);
drop function if exists portal_link_bundle(uuid, text);

-- 0146
drop table if exists newquip_write_confirmations;
drop function if exists newquip_write_confirmations_guard();

-- 0145 (approval_enqueue is restored to the body it had before 0145; its grants are unchanged by create or replace)
drop trigger if exists approval_notifications_origin_guard_trg on approval_notifications;
drop function if exists approval_notifications_origin_guard();
alter table approval_notifications drop column if exists origin_env;
do $$ begin
  if to_regclass('public.newquip_quote_sends') is not null then execute 'alter table newquip_quote_sends drop column if exists origin_env'; end if;
end $$;
CREATE OR REPLACE FUNCTION public.approval_enqueue(p_org uuid, p_request uuid, p_event uuid, p_notifications jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare n jsonb;
begin
  for n in select * from jsonb_array_elements(coalesce(p_notifications, '[]'::jsonb)) loop
    insert into approval_notifications (org_id, request_id, event_id, kind, recipient_email, channel, subject, body, dedupe_key, status, sent_at)
      values (p_org, p_request, p_event, n->>'kind', lower(n->>'recipient'), 'IN_APP', n->>'subject', n->>'body', (n->>'kind') || ':' || p_request || ':' || lower(n->>'recipient') || ':IN_APP', 'SENT', clock_timestamp())
      on conflict (dedupe_key) do nothing;
    insert into approval_notifications (org_id, request_id, event_id, kind, recipient_email, channel, subject, body, dedupe_key)
      values (p_org, p_request, p_event, n->>'kind', lower(n->>'recipient'), 'EMAIL', n->>'subject', n->>'body', (n->>'kind') || ':' || p_request || ':' || lower(n->>'recipient') || ':EMAIL')
      on conflict (dedupe_key) do nothing;
  end loop;
end;
$function$;

-- 0144 (restores the previous project_claims_guard body)
CREATE OR REPLACE FUNCTION public.project_claims_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare
  v_reserving text[] := array['APPROVED', 'CIN7_PENDING', 'CIN7_CREATED', 'RECONCILED', 'FAILED_UNCERTAIN'];
  v_ok boolean;
begin
  if tg_op = 'INSERT' then
    if new.status <> 'DRAFT' then
      raise exception 'project_claims: a claim must be created as DRAFT';
    end if;
    if not exists (select 1 from projects where id = new.project_id and status = 'ACTIVE') then
      raise exception 'project_claims: project % is not ACTIVE', new.project_id;
    end if;
    if not project_schedule_balanced(new.project_id) then
      raise exception 'project_claims: project % stage values do not reconcile to the contract', new.project_id;
    end if;
    if new.supersedes_claim_id is not null and not exists (
      select 1 from project_claims where id = new.supersedes_claim_id and project_id = new.project_id and org_id = new.org_id
    ) then
      raise exception 'project_claims: supersedes_claim_id must reference a claim of the same project';
    end if;
    return new;
  end if;

  if tg_op = 'DELETE' then
    -- Claims are never deleted while their project exists (cascade from project/org is fine).
    if exists (select 1 from projects where id = old.project_id) and exists (select 1 from organizations where id = old.org_id) then
      raise exception 'project_claims % cannot be deleted; cancel it instead', old.id;
    end if;
    return old;
  end if;

  -- UPDATE
  new.updated_at := clock_timestamp();

  -- Financials/identity are frozen from APPROVED onward.
  if old.status = any (v_reserving) then
    if new.project_id is distinct from old.project_id
       or new.org_id is distinct from old.org_id
       or new.claim_seq is distinct from old.claim_seq
       or new.claim_number is distinct from old.claim_number
       or new.claim_date is distinct from old.claim_date
       or new.tax_rate_bps is distinct from old.tax_rate_bps
       or new.subtotal_cents is distinct from old.subtotal_cents
       or new.tax_cents is distinct from old.tax_cents
       or new.total_cents is distinct from old.total_cents
       or new.snapshot_hash is distinct from old.snapshot_hash
       or new.baseline_hash is distinct from old.baseline_hash
       or new.idempotency_key is distinct from old.idempotency_key
       or new.author_email is distinct from old.author_email
       or new.approver_email is distinct from old.approver_email
       or new.approved_at is distinct from old.approved_at
       or new.supersedes_claim_id is distinct from old.supersedes_claim_id then
      raise exception 'project_claims %: financial values are frozen once the claim is approved', old.id;
    end if;
  end if;

  if new.status is distinct from old.status then
    v_ok := case old.status
      when 'DRAFT'              then new.status in ('READY_FOR_APPROVAL', 'CANCELLED_BEFORE_WRITE')
      when 'READY_FOR_APPROVAL' then new.status in ('DRAFT', 'APPROVED', 'CANCELLED_BEFORE_WRITE')
      when 'APPROVED'           then new.status in ('CIN7_PENDING', 'CANCELLED_BEFORE_WRITE')
      when 'CIN7_PENDING'       then new.status in ('CIN7_CREATED', 'FAILED_UNCERTAIN', 'FAILED_CONFIRMED_NO_WRITE')
      when 'CIN7_CREATED'       then new.status in ('RECONCILED')
      when 'FAILED_UNCERTAIN'   then new.status in ('CIN7_CREATED', 'FAILED_CONFIRMED_NO_WRITE')
      else false
    end;
    if not v_ok then
      raise exception 'project_claims %: illegal status transition % -> %', old.id, old.status, new.status;
    end if;
    -- Giving reserved value back requires positive no-write evidence.
    if old.status = any (v_reserving) and not (new.status = any (v_reserving)) and new.no_write_evidence is null then
      raise exception 'project_claims %: releasing a % claim requires no_write_evidence', old.id, old.status;
    end if;
    -- Approving reserves value: each line's previously-committed amount must equal what OTHER
    -- reserving claims already hold on that stage right now (else the draft is stale -> re-draft).
    if new.status = 'APPROVED' then
      if exists (
        select 1
        from project_claim_lines l
        where l.claim_id = new.id
          and l.previously_committed_cents <> (
            select coalesce(sum(l2.current_claim_cents), 0)
            from project_claim_lines l2
            join project_claims c2 on c2.id = l2.claim_id
            where l2.stage_id = l.stage_id and c2.id <> new.id and c2.status = any (v_reserving)
          ) + coalesce((select o.amount_cents from project_opening_commitments o where o.project_id = l.project_id and o.stage_id = l.stage_id), 0)
      ) then
        raise exception 'project_claims %: previously-committed amounts are stale; re-draft the claim', new.id;
      end if;
    end if;
  elsif old.status in ('FAILED_CONFIRMED_NO_WRITE', 'CANCELLED_BEFORE_WRITE') then
    raise exception 'project_claims %: a released claim is final', old.id;
  end if;

  return new;
end;
$function$;

commit;
