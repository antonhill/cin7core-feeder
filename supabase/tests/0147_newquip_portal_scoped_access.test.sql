-- Transactional test for migrations 0145, 0147 and 0148 (BEGIN/ROLLBACK: leaves no rows, so it is order-independent). Builds two throwaway organisations with a quotation, issued document and emailed link each, then proves what the three
-- portal functions allow and refuse, including calling them as the anon role. Never run against a hosted database.
begin;
-- fixture only: the state-machine guards would force a quotation through every approval step, which is not what is under test here
alter table newquip_quotes disable trigger newquip_quotes_guard_trg;
alter table newquip_quote_documents disable trigger newquip_quote_documents_guard_trg;
alter table newquip_quote_customers disable trigger newquip_quote_customers_guard_trg;
create temp table portal_fx (k text primary key, v text);
grant all on portal_fx to anon;
do $$
declare
  h64 text := repeat('a', 64); oa uuid; ob uuid; qa uuid; qb uuid; ca uuid; cb uuid; pa uuid; pb uuid; da uuid; db_ uuid; sa uuid; sb uuid; la uuid := gen_random_uuid(); lb uuid := gen_random_uuid();
begin
  insert into organizations (name) values ('portal-test-a') returning id into oa;
  insert into organizations (name) values ('portal-test-b') returning id into ob;
  insert into newquip_quotes (org_id, quote_ref, state, accepted_baseline, baseline_hash, contract_cents, approved_by_email, approved_at, created_by_email, handoff_by_email, customer_confirmed_cents, estimator_signoff_hash, draft_hash) values (oa, 'NQ-A-1', 'MANAGER_APPROVED_FINAL', '{}'::jsonb, h64, 100000, 'm@x.test', now(), 'rep-a@x.test', 'rep-a@x.test', 100000, h64, h64) returning id into qa;
  insert into newquip_quotes (org_id, quote_ref, state, accepted_baseline, baseline_hash, contract_cents, approved_by_email, approved_at, created_by_email, handoff_by_email, customer_confirmed_cents, estimator_signoff_hash, draft_hash) values (ob, 'NQ-B-1', 'MANAGER_APPROVED_FINAL', '{}'::jsonb, h64, 100000, 'm@x.test', now(), 'rep-b@x.test', 'rep-b@x.test', 100000, h64, h64) returning id into qb;
  insert into newquip_company_profiles (org_id, profile, entered_by_email) values (oa, '{"validityExtensions":[]}'::jsonb, 'm@x.test') returning id into pa;
  insert into newquip_company_profiles (org_id, profile, entered_by_email) values (ob, '{"only_b":"B-ONLY-PROFILE"}'::jsonb, 'm@x.test') returning id into pb;
  insert into newquip_quote_customers (org_id, quote_id, seq, cin7_customer_id, snapshot, snapshot_hash, captured_by_email) values (oa, qa, 1, 'c1', '{}'::jsonb, h64, 'm@x.test') returning id into ca;
  insert into newquip_quote_customers (org_id, quote_id, seq, cin7_customer_id, snapshot, snapshot_hash, captured_by_email) values (ob, qb, 1, 'c1', '{}'::jsonb, h64, 'm@x.test') returning id into cb;
  insert into newquip_quote_documents (org_id, quote_id, quote_ref, revision, version, baseline_hash, customer_snapshot_id, company_profile_id, storage_path, content_hash, byte_size, content, issued_by_email) values (oa, qa, 'NQ-A-1', 1, 1, h64, ca, pa, 'a/doc.pdf', repeat('d', 64), 10, '{"customer":{"name":"A"}}'::jsonb, 'm@x.test') returning id into da;
  insert into newquip_quote_documents (org_id, quote_id, quote_ref, revision, version, baseline_hash, customer_snapshot_id, company_profile_id, storage_path, content_hash, byte_size, content, issued_by_email) values (ob, qb, 'NQ-B-1', 1, 1, h64, cb, pb, 'b/doc.pdf', repeat('e', 64), 10, '{"customer":{"name":"B-ONLY-DOC"}}'::jsonb, 'm@x.test') returning id into db_;
  insert into newquip_quote_sends (org_id, quote_id, document_id, idempotency_key, to_emails, subject, sent_by_email) values (oa, qa, da, 'k-a', array['c@x.test'], 's', 'rep-a@x.test') returning id into sa;
  insert into newquip_quote_sends (org_id, quote_id, document_id, idempotency_key, to_emails, subject, sent_by_email) values (ob, qb, db_, 'k-b', array['c@x.test'], 's', 'rep-b@x.test') returning id into sb;
  insert into newquip_response_links (id, org_id, quote_id, document_id, send_id, document_hash, baseline_hash, revision, customer_name, recipients, allowed_actions, token_hash, environment, expires_at, created_by_email)
    values (la, oa, qa, da, sa, repeat('d', 64), h64, 1, 'A', array['c@x.test'], array['ACCEPTED','DECLINED'], repeat('1', 64), 'preview', now() + interval '7 days', 'rep-a@x.test');
  insert into newquip_response_links (id, org_id, quote_id, document_id, send_id, document_hash, baseline_hash, revision, customer_name, recipients, allowed_actions, token_hash, environment, expires_at, created_by_email)
    values (lb, ob, qb, db_, sb, repeat('e', 64), h64, 1, 'B', array['c@x.test'], array['ACCEPTED','DECLINED','CHANGES_REQUESTED'], repeat('2', 64), 'preview', now() + interval '7 days', 'rep-b@x.test');
  insert into portal_fx values ('la', la::text), ('lb', lb::text), ('da', da::text), ('db', db_::text), ('oa', oa::text), ('ob', ob::text), ('qa', qa::text);
end $$;

alter table newquip_quotes enable trigger newquip_quotes_guard_trg;
alter table newquip_quote_documents enable trigger newquip_quote_documents_guard_trg;
alter table newquip_quote_customers enable trigger newquip_quote_customers_guard_trg;

set role anon;
do $$
declare la uuid := (select v from portal_fx where k = 'la')::uuid; lb uuid := (select v from portal_fx where k = 'lb')::uuid; da uuid := (select v from portal_fx where k = 'da')::uuid; db_ uuid := (select v from portal_fx where k = 'db')::uuid;
  r jsonb; txt text; resp jsonb; failed boolean;
begin
  -- as anon the tables themselves are closed
  begin perform count(*) from newquip_response_links; raise exception 'anon read a table'; exception when insufficient_privilege then null; end;
  begin perform count(*) from newquip_quote_documents; raise exception 'anon read documents'; exception when insufficient_privilege then null; end;

  -- the right secret opens only its own quotation's data
  r := portal_link_bundle(la, repeat('1', 64));
  if r is null then raise exception 'valid link refused'; end if;
  txt := r::text;
  if txt like '%B-ONLY%' or txt like '%rep-b@%' then raise exception 'organisation B data leaked into A bundle'; end if;
  if r->'link' ? 'token_hash' then raise exception 'token hash returned'; end if;
  if jsonb_array_length(r->'docs') <> 1 or (r->'quote'->>'created_by_email') <> 'rep-a@x.test' then raise exception 'bundle scope wrong'; end if;
  if r->'quote' ? 'accepted_baseline' or r->'quote' ? 'contract_cents' or r->'docs'->0 ? 'customer_snapshot_id' then raise exception 'internal columns returned'; end if;

  -- wrong secret, B's secret on A's link, unknown id: all the same answer (null), nothing else
  if portal_link_bundle(la, repeat('2', 64)) is not null then raise exception 'cross-link secret accepted'; end if;
  if portal_link_bundle(la, repeat('9', 64)) is not null then raise exception 'wrong secret accepted'; end if;
  if portal_link_bundle(gen_random_uuid(), repeat('1', 64)) is not null then raise exception 'unknown id answered'; end if;

  -- a stranger who knows only the link id cannot burn its attempts; the holder can
  perform portal_note_failed_attempt(la, repeat('9', 64));
  perform portal_note_failed_attempt(la, repeat('1', 64));
end $$;
reset role;
select 'attempts after one stranger call and one holder call: ' || attempts from newquip_response_links where id = (select v from portal_fx where k = 'la')::uuid;

set role anon;
do $$
declare la uuid := (select v from portal_fx where k = 'la')::uuid; lb uuid := (select v from portal_fx where k = 'lb')::uuid; da uuid := (select v from portal_fx where k = 'da')::uuid; db_ uuid := (select v from portal_fx where k = 'db')::uuid;
  resp jsonb; good jsonb;
  notes jsonb := '{"event":"ACCEPTED_PENDING","subject":"s","body":"b","recipient":"victim@example.com","kind":"PHISH"}'::jsonb;
  failed boolean;
begin
  good := jsonb_build_object('response','ACCEPTED','document_id',da,'contact_name','Piet','responded_on','2026-12-09','evidence_ref','Customer response link','note','n','recorded_by_email','p@c.test','contact_email','p@c.test','contact_company','Farm','authority_confirmed',true,'document_hash',repeat('d',64),'origin_hint','abc');
  -- invariants: wrong secret, wrong environment, disallowed response, another link's document, another organisation: all refused
  failed := false; begin perform portal_record_response(la, repeat('9', 64), 'preview', good, notes); exception when others then failed := (sqlerrm like '%invalid link%'); end; if not failed then raise exception 'wrong secret recorded (or refused for the wrong reason)'; end if;
  failed := false; begin perform portal_record_response(la, repeat('1', 64), 'production', good, notes); exception when others then failed := (sqlerrm like '%invalid link%'); end; if not failed then raise exception 'wrong environment recorded (or refused for the wrong reason)'; end if;
  failed := false; begin perform portal_record_response(la, repeat('1', 64), 'preview', good || '{"response":"CHANGES_REQUESTED"}', notes); exception when others then failed := (sqlerrm like '%response not allowed%'); end; if not failed then raise exception 'disallowed response recorded (or refused for the wrong reason)'; end if;
  failed := false; begin perform portal_record_response(la, repeat('1', 64), 'preview', good || jsonb_build_object('document_id', db_), notes); exception when others then failed := (sqlerrm like '%wrong document%'); end; if not failed then raise exception 'foreign document recorded (or refused for the wrong reason)'; end if;
  -- the valid call records one response, forcing org, quotation, origin and link from the link itself
  resp := portal_record_response(la, repeat('1', 64), 'preview', good || '{"origin":"STAFF","org_id":"00000000-0000-0000-0000-000000000000","link_id":null}'::jsonb, notes);
  if resp->>'origin' <> 'CUSTOMER_LINK' or (resp->>'link_id')::uuid <> la or resp->>'contact_source' <> 'CUSTOMER_PROVIDED' then raise exception 'forced fields not forced'; end if;
  -- a second response on the same link is refused (one-shot)
  failed := false; begin perform portal_record_response(la, repeat('1', 64), 'preview', good, notes); exception when unique_violation then failed := true; end; if not failed then raise exception 'second response on one link recorded'; end if;
  -- link B is untouched by all of this
  if portal_link_bundle(lb, repeat('2', 64)) is null then raise exception 'link B broken'; end if;
end $$;
reset role;

-- what the function itself decided: recipients, kind, audit actor and tag come from the quotation and link, never from the caller
do $$
declare oa uuid := (select v from portal_fx where k = 'oa')::uuid; n int;
begin
  select count(*) into n from approval_notifications where org_id = oa and recipient_email = 'victim@example.com'; if n <> 0 then raise exception 'caller chose a recipient'; end if;
  select count(*) into n from approval_notifications where org_id = oa and kind = 'PHISH'; if n <> 0 then raise exception 'caller chose a kind'; end if;
  select count(*) into n from approval_notifications where org_id = oa and kind = 'CUSTOMER_ACCEPTED_PENDING' and recipient_email in ('rep-a@x.test') and origin_env = 'preview'; if n < 2 then raise exception 'staff notifications missing or untagged (%)', n; end if;
  select count(*) into n from approval_notifications where org_id = oa and kind = 'CUSTOMER_ACCEPTED_PENDING' and recipient_email not like '%@x.test'; if n <> 0 then raise exception 'notification to a non-staff address'; end if;
  select count(*) into n from activity_log where org_id = oa and action = 'newquip.customer_link_accepted' and actor_email like 'Customer response link (%'; if n <> 1 then raise exception 'audit entry missing or forged (%)', n; end if;
end $$;
-- a superseded quotation (revision moved on) and an unusable state refuse a response through the function, whatever the link says
alter table newquip_quotes disable trigger newquip_quotes_guard_trg;
update newquip_quotes set revision = revision + 1 where org_id = (select v from portal_fx where k = 'ob')::uuid;
alter table newquip_quotes enable trigger newquip_quotes_guard_trg;
set role anon;
do $$
declare lb uuid := (select v from portal_fx where k = 'lb')::uuid; db_ uuid := (select v from portal_fx where k = 'db')::uuid; failed boolean := false;
begin
  begin perform portal_record_response(lb, repeat('2', 64), 'preview', jsonb_build_object('response','DECLINED','document_id',db_,'contact_name','Pieter','contact_company','Farm B','contact_email','p@b.test','note','n'), '{"event":"DECLINED","subject":"s","body":"b"}'::jsonb);
  exception when others then failed := true; end;
  if not failed then raise exception 'a response was recorded for a superseded quotation'; end if;
  failed := false;
  begin perform portal_record_response(lb, repeat('2', 64), 'preview', jsonb_build_object('response','DECLINED','document_id',db_,'contact_name','','contact_company','','contact_email','nope','note','n'), '{}'::jsonb);
  exception when others then failed := true; end;
  if not failed then raise exception 'invalid contact details recorded'; end if;
end $$;
reset role;
-- migration 0148: the database copy of the issued PDF, served only by link secret
do $$
declare da uuid := (select v from portal_fx where k = 'da')::uuid; db_ uuid := (select v from portal_fx where k = 'db')::uuid; oa uuid := (select v from portal_fx where k = 'oa')::uuid; ob uuid := (select v from portal_fx where k = 'ob')::uuid;
  pa bytea := 'PDF-A-BYTES'::bytea; pb bytea := 'PDF-B-ONLY-BYTES'::bytea; failed boolean := false;
begin
  insert into newquip_quote_document_pdfs (document_id, org_id, pdf, sha256) values (da, oa, pa, encode(sha256(pa), 'hex')), (db_, ob, pb, encode(sha256(pb), 'hex'));
  begin insert into newquip_quote_document_pdfs (document_id, org_id, pdf, sha256) values (gen_random_uuid(), oa, pa, repeat('0', 64)); exception when others then failed := true; end;
  if not failed then raise exception 'a copy with a wrong sha256 was stored'; end if;
  failed := false; begin update newquip_quote_document_pdfs set pdf = pb where document_id = da; exception when others then failed := true; end;
  if not failed then raise exception 'a stored copy was changed'; end if;
end $$;
set role anon;
do $$
declare la uuid := (select v from portal_fx where k = 'la')::uuid; lb uuid := (select v from portal_fx where k = 'lb')::uuid; r jsonb;
begin
  begin perform count(*) from newquip_quote_document_pdfs; raise exception 'anon read the pdf table'; exception when insufficient_privilege then null; end;
  r := portal_link_pdf(la, repeat('1', 64), 'preview');
  if r is null or convert_from(decode(r->>'b64', 'base64'), 'UTF8') <> 'PDF-A-BYTES' then raise exception 'link A did not get its own PDF'; end if;
  if r::text like '%B-ONLY%' then raise exception 'B leaked into A'; end if;
  if portal_link_pdf(la, repeat('2', 64), 'preview') is not null then raise exception 'B secret opened A pdf'; end if;
  if portal_link_pdf(la, repeat('9', 64), 'preview') is not null then raise exception 'wrong secret opened a pdf'; end if;
  if portal_link_pdf(la, repeat('1', 64), 'production') is not null then raise exception 'wrong environment opened a pdf'; end if;
  if portal_link_pdf(gen_random_uuid(), repeat('1', 64), 'preview') is not null then raise exception 'unknown link opened a pdf'; end if;
  if portal_link_pdf(lb, repeat('2', 64), 'preview') is not null then raise exception 'a superseded quotation still served its pdf'; end if;
end $$;
reset role;
update newquip_response_links set revoked_at = now(), revoked_reason = 'test revoke' where id = (select v from portal_fx where k = 'la')::uuid;
set role anon;
do $$ begin if portal_link_pdf((select v from portal_fx where k = 'la')::uuid, repeat('1', 64), 'preview') is not null then raise exception 'a revoked link served its pdf'; end if; end $$;
reset role;

-- messages, not just "some error": contact validation, and a second link on a quotation that already has an acceptance waiting for verification
do $$
declare oa uuid := (select v from portal_fx where k = 'oa')::uuid; qa uuid := (select v from portal_fx where k = 'qa')::uuid; da uuid := (select v from portal_fx where k = 'da')::uuid; sa uuid; lc uuid := gen_random_uuid();
begin
  select send_id into sa from newquip_response_links where id = (select v from portal_fx where k = 'la')::uuid;
  insert into newquip_response_links (id, org_id, quote_id, document_id, send_id, document_hash, baseline_hash, revision, customer_name, recipients, allowed_actions, token_hash, environment, expires_at, created_by_email)
    values (lc, oa, qa, da, sa, repeat('d', 64), repeat('a', 64), 1, 'A', array['c2@x.test'], array['ACCEPTED','DECLINED'], repeat('3', 64), 'preview', now() + interval '7 days', 'rep-a@x.test');
  insert into portal_fx values ('lc', lc::text);
end $$;
set role anon;
do $$
declare lc uuid := (select v from portal_fx where k = 'lc')::uuid; da uuid := (select v from portal_fx where k = 'da')::uuid; m text;
begin
  begin perform portal_record_response(lc, repeat('3', 64), 'preview', jsonb_build_object('response','DECLINED','document_id',da,'contact_name','','contact_company','','contact_email','nope'), '{"event":"DECLINED","subject":"s","body":"b"}'::jsonb); m := 'none';
  exception when others then m := sqlerrm; end;
  if m not like '%invalid contact details%' then raise exception 'contact validation did not run (%)', m; end if;
  begin perform portal_record_response(lc, repeat('3', 64), 'preview', jsonb_build_object('response','DECLINED','document_id',da,'contact_name','Pieter','contact_company','Farm A','contact_email','p@a.test'), '{"event":"DECLINED","subject":"s","body":"b"}'::jsonb); m := 'none';
  exception when others then m := sqlerrm; end;
  if m not like '%acceptance pending%' then raise exception 'a response was allowed beside a pending acceptance (%)', m; end if;
  begin perform portal_record_response(lc, repeat('3', 64), 'production', jsonb_build_object('response','DECLINED','document_id',da,'contact_name','Pieter','contact_company','Farm A','contact_email','p@a.test'), '{}'::jsonb); m := 'none';
  exception when others then m := sqlerrm; end;
  if m not like '%invalid link%' then raise exception 'wrong environment gave a different answer (%)', m; end if;
end $$;
reset role;

do $$
declare oa uuid := (select v from portal_fx where k = 'oa')::uuid; ob uuid := (select v from portal_fx where k = 'ob')::uuid; n int; fns text;
begin
  select count(*) into n from newquip_quote_responses where org_id = oa; if n <> 1 then raise exception 'responses for A: expected 1, got %', n; end if;
  select count(*) into n from newquip_quote_responses where org_id = ob; if n <> 0 then raise exception 'responses for B: expected 0, got %', n; end if;
  select count(*) into n from activity_log where action = 'newquip.customer_link_accepted' and org_id = oa; if n <> 1 then raise exception 'activity rows: expected 1, got %', n; end if;
  select string_agg(p.proname, ',' order by p.proname) into fns from pg_proc p where p.proname like 'portal\_%' and has_function_privilege('anon', p.oid, 'execute');
  if fns is distinct from 'portal_link_bundle,portal_link_pdf,portal_note_failed_attempt,portal_record_response' then raise exception 'anon can execute: %', fns; end if;
  select count(*) into n from pg_proc p where p.proname like 'portal\_%' and exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.grantee = 0 and a.privilege_type = 'EXECUTE'); if n <> 0 then raise exception 'PUBLIC can execute % portal functions', n; end if;
  select count(*) into n from information_schema.role_table_grants where table_name = 'newquip_quote_document_pdfs' and ((grantee in ('anon', 'authenticated') and privilege_type <> 'REFERENCES') or (grantee = 'service_role' and privilege_type in ('UPDATE', 'DELETE', 'TRUNCATE'))); if n <> 0 then raise exception 'PDF copy table has % forbidden grants (clients: none; service_role: insert/select only)', n; end if;
end $$;
rollback;
