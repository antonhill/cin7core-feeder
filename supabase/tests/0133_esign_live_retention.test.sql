-- Tests for migration 0133: seven-year live retention. BEGIN/ROLLBACK, leaves no rows.
begin;
do $$
declare d integer; t integer;
begin
  select live_mode_days, test_mode_days into d, t from esign_retention_policy where id;
  if d is distinct from 2557 then raise exception 'live_mode_days should be 2557, got %', d; end if;
  if t is distinct from 30 then raise exception 'test_mode_days should stay 30, got %', t; end if;
end $$;
-- a live request's first evidence starts a 2557-day hold
insert into organizations (id, name) values ('00000000-0000-0000-0000-0000000133a1', 'Esign 0133 Org');
insert into cin7_instances (id, org_id, name, account_id, application_key_encrypted) values
  ('00000000-0000-0000-0000-0000000133c1', '00000000-0000-0000-0000-0000000133a1', 'Inst', 'acct', 'enc');
do $$
declare oA uuid := '00000000-0000-0000-0000-0000000133a1'; r uuid; until timestamptz;
begin
  insert into esign_requests (org_id, cin7_instance_id, sale_id, order_number, provider, provider_mode, recipient_email, recipient_source, pdf_source, snapshot, commercial_sha256, original_pdf_sha256, matcher_report, expires_at, created_by)
  values (oA, '00000000-0000-0000-0000-0000000133c1', 'sale-0133', 'SO-0133', 'docuseal', 'live', 'a@b.cd', 'cin7_contact', 'cin7_attachment', '{}', repeat('a',64), repeat('b',64), '{}', now() + interval '1 day', oA)
  returning id into r;
  update esign_requests set state = 'sent', provider_envelope_id = 'env-0133' where id = r;
  insert into esign_documents (org_id, request_id, kind, storage_path, sha256, byte_size)
  values (oA, r, 'audit_log', oA::text || '/' || r::text || '/audit_log.pdf', repeat('c', 64), 10);
  select evidence_retain_until into until from esign_requests where id = r;
  if until < now() + interval '2556 days' or until > now() + interval '2558 days' then raise exception 'live hold should be ~2557 days, got %', until; end if;
end $$;
do $$ begin raise notice 'ALL 0133 ESIGN RETENTION TESTS PASSED'; end $$;
rollback;
