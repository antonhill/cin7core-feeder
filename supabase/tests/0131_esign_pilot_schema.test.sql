-- Tests for migration 0131: e-sign pilot schema (RLS, cross-org isolation, state machine,
-- immutability, insert-only evidence, retention hold and organisation deletion, private bucket).
-- BEGIN/ROLLBACK, leaves no rows. Prints "ALL 0131 ESIGN TESTS PASSED".

begin;

create or replace function pg_temp.act_as(uid uuid) returns void language plpgsql as $$
begin
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', uid, 'role', 'authenticated')::text, true);
end $$;
create or replace function pg_temp.act_as_anon() returns void language plpgsql as $$
begin
  perform set_config('role', 'anon', true);
  perform set_config('request.jwt.claims', '', true);
end $$;
create or replace function pg_temp.act_as_service() returns void language plpgsql as $$
begin
  perform set_config('role', 'service_role', true);
  perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
end $$;

-- Expect a statement to fail; optionally require the message to contain a fragment.
create or replace function pg_temp.expect_error(sql text, label text, fragment text default null) returns void language plpgsql as $$
declare msg text;
begin
  begin
    execute sql;
  exception when others then
    get stacked diagnostics msg = message_text;
    if fragment is not null and position(fragment in msg) = 0 then
      raise exception 'EXPECTED error containing "%" for % but got: %', fragment, label, msg;
    end if;
    return;
  end;
  raise exception 'EXPECTED ERROR but succeeded: %', label;
end $$;

create or replace function pg_temp.req(p_org uuid, p_inst uuid, p_sale text, p_mode text default 'test') returns uuid language plpgsql as $$
declare id uuid;
begin
  insert into esign_requests (org_id, cin7_instance_id, sale_id, order_number, provider, provider_mode,
      recipient_email, recipient_source, pdf_source, snapshot, commercial_sha256, original_pdf_sha256,
      matcher_report, expires_at, created_by)
  values (p_org, p_inst, p_sale, 'SO-' || p_sale, 'docuseal', p_mode, 'signer@example.test', 'cin7_contact',
      'cin7_attachment', '{"t":1}', repeat('a', 64), repeat('b', 64), '{"ok":true}', now() + interval '7 days',
      '00000000-0000-0000-0000-0000000131ff')
  returning esign_requests.id into id;
  return id;
end $$;

create or replace function pg_temp.doc(p_org uuid, p_req uuid, p_kind text) returns void language plpgsql as $$
begin
  insert into esign_documents (org_id, request_id, kind, storage_path, sha256, byte_size, signature_valid)
  values (p_org, p_req, p_kind, p_org::text || '/' || p_req::text || '/' || p_kind || '.pdf', repeat('c', 64), 1000,
          case when p_kind = 'signed_pdf' then true end);
end $$;

-- ── Fixtures (as the migration/test owner) ──────────────────────────────────────────────────────
insert into organizations (id, name) values
  ('00000000-0000-0000-0000-0000000131a1', 'Esign Org A'),
  ('00000000-0000-0000-0000-0000000131a2', 'Esign Org B'),
  ('00000000-0000-0000-0000-0000000131a3', 'Esign Org C no esign'),
  ('00000000-0000-0000-0000-0000000131a4', 'Esign Org D held'),
  ('00000000-0000-0000-0000-0000000131a5', 'Esign Org E unheld');
insert into cin7_instances (id, org_id, name, account_id, application_key_encrypted) values
  ('00000000-0000-0000-0000-0000000131c1', '00000000-0000-0000-0000-0000000131a1', 'Inst A', 'acct', 'enc'),
  ('00000000-0000-0000-0000-0000000131c2', '00000000-0000-0000-0000-0000000131a2', 'Inst B', 'acct', 'enc'),
  ('00000000-0000-0000-0000-0000000131c3', '00000000-0000-0000-0000-0000000131a3', 'Inst C', 'acct', 'enc'),
  ('00000000-0000-0000-0000-0000000131c4', '00000000-0000-0000-0000-0000000131a4', 'Inst D', 'acct', 'enc'),
  ('00000000-0000-0000-0000-0000000131c5', '00000000-0000-0000-0000-0000000131a5', 'Inst E', 'acct', 'enc');
insert into auth.users (id) values
  ('00000000-0000-0000-0000-0000000131b1'), ('00000000-0000-0000-0000-0000000131b2');
insert into org_members (org_id, user_id, role) values
  ('00000000-0000-0000-0000-0000000131a1', '00000000-0000-0000-0000-0000000131b1', 'owner'),
  ('00000000-0000-0000-0000-0000000131a2', '00000000-0000-0000-0000-0000000131b2', 'owner');

create temp table ids (k text primary key, v uuid) on commit drop;
grant all on ids to public;

-- ── 1. Service role writes; state machine, immutability, set-once, active-sale uniqueness ──────
do $$
declare
  oA uuid := '00000000-0000-0000-0000-0000000131a1'; iA uuid := '00000000-0000-0000-0000-0000000131c1';
  oB uuid := '00000000-0000-0000-0000-0000000131a2'; iB uuid := '00000000-0000-0000-0000-0000000131c2';
  r1 uuid; r2 uuid; r3 uuid; r4 uuid; rB uuid; st text; ext uuid;
begin
  perform pg_temp.act_as_service();

  r1 := pg_temp.req(oA, iA, 'sale-1');
  select external_id into ext from esign_requests where id = r1;
  if ext <> r1 then raise exception 'external_id must equal id'; end if;
  insert into ids values ('r1', r1);

  -- created only in claimed, lifecycle empty, future expiry
  perform pg_temp.expect_error(format($q$insert into esign_requests (org_id, cin7_instance_id, sale_id, order_number, provider, provider_mode, recipient_email, recipient_source, pdf_source, snapshot, commercial_sha256, original_pdf_sha256, matcher_report, expires_at, created_by, state) values (%L,%L,'x','SO-x','docuseal','test','a@b.cd','manual','cin7_attachment','{}',repeat('a',64),repeat('b',64),'{}',now()+interval '1 day',%L,'sent')$q$, oA, iA, oA), 'insert in sent', 'created in state claimed');
  perform pg_temp.expect_error(format($q$insert into esign_requests (org_id, cin7_instance_id, sale_id, order_number, provider, provider_mode, recipient_email, recipient_source, pdf_source, snapshot, commercial_sha256, original_pdf_sha256, matcher_report, expires_at, created_by, legal_hold) values (%L,%L,'x','SO-x','docuseal','test','a@b.cd','manual','cin7_attachment','{}',repeat('a',64),repeat('b',64),'{}',now()+interval '1 day',%L,true)$q$, oA, iA, oA), 'insert with legal hold', 'lifecycle columns');
  perform pg_temp.expect_error(format($q$insert into esign_requests (org_id, cin7_instance_id, sale_id, order_number, provider, provider_mode, recipient_email, recipient_source, pdf_source, snapshot, commercial_sha256, original_pdf_sha256, matcher_report, expires_at, created_by) values (%L,%L,'x','SO-x','docuseal','test','a@b.cd','manual','upload','{}',repeat('a',64),repeat('b',64),'{}',now()+interval '1 day',%L)$q$, oA, iA, oA), 'upload without reason');
  perform pg_temp.expect_error(format($q$insert into esign_requests (org_id, cin7_instance_id, sale_id, order_number, provider, provider_mode, recipient_email, recipient_source, pdf_source, snapshot, commercial_sha256, original_pdf_sha256, matcher_report, expires_at, created_by) values (%L,%L,'x','SO-x','docuseal','test','a@b.cd','manual','cin7_attachment','{}',repeat('A',64),repeat('b',64),'{}',now()+interval '1 day',%L)$q$, oA, iA, oA), 'uppercase hash');
  -- org B's Cin7 instance under an org A request is refused (it would block org B's deletion)
  perform pg_temp.expect_error(format('select pg_temp.req(%L::uuid, %L::uuid, %L)', oA, iB, 'sale-x'), 'cross-org instance', 'does not belong');

  -- one active request per (org, instance, sale)
  perform pg_temp.expect_error(format('select pg_temp.req(%L::uuid, %L::uuid, %L)', oA, iA, 'sale-1'), 'second active request for same sale', 'esign_requests_one_active_per_sale');

  -- sent requires an envelope id; disallowed jumps refused
  perform pg_temp.expect_error(format('update esign_requests set state = %L where id = %L', 'sent', r1), 'sent without envelope');
  perform pg_temp.expect_error(format('update esign_requests set state = %L where id = %L', 'accepted', r1), 'claimed -> accepted', 'not allowed');
  perform pg_temp.expect_error(format('update esign_requests set state = %L where id = %L', 'viewed', r1), 'claimed -> viewed', 'not allowed');

  update esign_requests set state = 'sent', provider_envelope_id = 'env-1', provider_signer_id = 'sig-1' where id = r1 and state = 'claimed';
  select state into st from esign_requests where id = r1;
  if st <> 'sent' then raise exception 'claimed -> sent failed'; end if;
  if (select sent_at from esign_requests where id = r1) is null then raise exception 'sent_at not stamped'; end if;
  perform pg_temp.expect_error(format('update esign_requests set provider_envelope_id = %L where id = %L', 'env-2', r1), 'envelope id re-set', 'set once');
  perform pg_temp.expect_error(format('update esign_requests set snapshot = %L where id = %L', '{"t":2}', r1), 'snapshot change', 'immutable');
  perform pg_temp.expect_error(format('update esign_requests set commercial_sha256 = repeat(%L, 64) where id = %L', 'd', r1), 'hash change', 'immutable');
  perform pg_temp.expect_error(format('update esign_requests set recipient_email = %L where id = %L', 'x@y.zz', r1), 'recipient change', 'immutable');
  perform pg_temp.expect_error(format('update esign_requests set org_id = %L where id = %L', oB, r1), 'org change', 'immutable');
  perform pg_temp.expect_error(format('update esign_requests set late_completion_flag = true where id = %L', r1), 'late flag on non-terminal', 'only to terminal');

  update esign_requests set state = 'viewed' where id = r1;
  update esign_requests set state = 'completed_pending_recheck' where id = r1;
  perform pg_temp.expect_error(format('update esign_requests set state = %L where id = %L', 'declined', r1), 'completed_pending_recheck -> declined', 'not allowed');
  update esign_requests set state = 'accepted' where id = r1;
  if (select terminal_at from esign_requests where id = r1) is null then raise exception 'terminal_at not stamped'; end if;
  perform pg_temp.expect_error(format('update esign_requests set state = %L where id = %L', 'needs_review', r1), 'terminal state change', 'immutable');
  perform pg_temp.expect_error(format('update esign_requests set late_completion_flag = true where id = %L', r1), 'late flag on accepted', 'non-accepted');

  -- a new request for the same sale is allowed once the previous one is terminal
  r2 := pg_temp.req(oA, iA, 'sale-1');
  insert into ids values ('r2', r2);
  update esign_requests set state = 'sent', provider_envelope_id = 'env-r2' where id = r2;
  update esign_requests set state = 'declined' where id = r2;
  update esign_requests set late_completion_flag = true where id = r2;
  perform pg_temp.expect_error(format('update esign_requests set late_completion_flag = false where id = %L', r2), 'clear late flag', 'cannot be cleared');

  -- needs_review has no exit
  r3 := pg_temp.req(oA, iA, 'sale-3');
  insert into ids values ('r3', r3);
  update esign_requests set state = 'needs_review' where id = r3;
  perform pg_temp.expect_error(format('update esign_requests set state = %L where id = %L', 'accepted', r3), 'needs_review exit', 'immutable');

  -- create_unconfirmed -> send_failed needs >= 3 empty lookups spanning >= 30 minutes
  r4 := pg_temp.req(oA, iA, 'sale-4');
  insert into ids values ('r4', r4);
  update esign_requests set state = 'create_unconfirmed' where id = r4;
  perform pg_temp.expect_error(format('update esign_requests set state = %L where id = %L', 'send_failed', r4), 'send_failed with no lookups', 'at least 3');
  -- caller-supplied times are ignored: the database clock stamps every lookup
  insert into esign_create_lookups (org_id, request_id, looked_up_at, match_count, outcome) values
    (oA, r4, now() - interval '2 hours', 0, 'none'), (oA, r4, now() - interval '1 hour', 0, 'none'), (oA, r4, now(), 0, 'none');
  if exists (select 1 from esign_create_lookups where request_id = r4 and looked_up_at <> now()) then
    raise exception 'backdated looked_up_at was accepted';
  end if;
  perform pg_temp.expect_error(format('update esign_requests set state = %L where id = %L', 'send_failed', r4), 'send_failed with backdated lookups', 'at least 3');
  insert into esign_create_lookups (org_id, request_id, match_count, outcome) values (oA, r4, 0, 'error');
  perform pg_temp.expect_error(format('update esign_requests set state = %L where id = %L', 'send_failed', r4), 'errors do not count', 'at least 3');
  perform pg_temp.expect_error(format('update esign_requests set sent_at = now() - interval %L where id = %L', '1 day', r4), 'caller-set timestamp', 'set by the database');
  perform pg_temp.expect_error(format('insert into esign_create_lookups (org_id, request_id, match_count, outcome) values (%L, %L, 0, %L)', oA, r4, 'one'), 'lookup outcome/count mismatch');
  perform pg_temp.expect_error(format('update esign_create_lookups set match_count = 5 where request_id = %L', r4), 'lookup update', 'insert-only');
  perform pg_temp.expect_error(format('delete from esign_create_lookups where request_id = %L', r4), 'lookup delete', 'deleted only with');
  perform pg_temp.expect_error(format('insert into esign_create_lookups (org_id, request_id, match_count, outcome) values (%L, %L, 1, %L)', oA, r1, 'one'), 'lookup on accepted request', 'only create_unconfirmed');

  -- review notes only for needs_review
  insert into esign_review_notes (org_id, request_id, author_id, note) values (oA, r3, '00000000-0000-0000-0000-0000000131b1', 'Checked with customer');
  perform pg_temp.expect_error(format('insert into esign_review_notes (org_id, request_id, author_id, note) values (%L, %L, %L, %L)', oA, r1, oA, 'x'), 'note on accepted', 'only needs_review');

  -- org B request
  rB := pg_temp.req(oB, iB, 'sale-1');
  insert into ids values ('rB', rB);
  update esign_requests set state = 'sent', provider_envelope_id = 'env-B' where id = rB;
end $$;
reset role;

-- Simulate the passage of 30 minutes (test owner only): one lookup stamped 31 minutes ago.
alter table esign_create_lookups disable trigger esign_create_lookups_insert_trg;
insert into esign_create_lookups (org_id, request_id, looked_up_at, match_count, outcome)
  select org_id, id, now() - interval '31 minutes', 0, 'none' from esign_requests where id = (select v from ids where k = 'r4');
alter table esign_create_lookups enable trigger esign_create_lookups_insert_trg;

do $$
declare oA uuid := '00000000-0000-0000-0000-0000000131a1'; iA uuid := '00000000-0000-0000-0000-0000000131c1';
  r4 uuid := (select v from ids where k = 'r4'); r7 uuid;
begin
  perform pg_temp.act_as_service();
  update esign_requests set state = 'send_failed' where id = r4;
  if (select state from esign_requests where id = r4) <> 'send_failed' then raise exception 'send_failed after the full window failed'; end if;
  -- a lookup that found an envelope forbids send_failed, whatever the window
  r7 := pg_temp.req(oA, iA, 'sale-7');
  update esign_requests set state = 'create_unconfirmed' where id = r7;
  insert into esign_create_lookups (org_id, request_id, match_count, outcome) values (oA, r7, 1, 'one');
  perform pg_temp.expect_error(format('update esign_requests set state = %L where id = %L', 'send_failed', r7), 'send_failed after a match', 'envelope was found');
  -- service role cannot bypass row triggers, forge hold audit, or remove the policy row
  perform pg_temp.expect_error('truncate esign_documents', 'service truncate', 'permission denied');
  perform pg_temp.expect_error(format('insert into esign_hold_events (org_id, request_id, action, reason, actor_id) values (%L, %L, %L, %L, %L)', oA, r7, 'release', 'forged', oA), 'service forges hold audit', 'permission denied');
  perform pg_temp.expect_error('delete from esign_retention_policy', 'service deletes policy', 'permission denied');
  perform pg_temp.expect_error('insert into esign_retention_policy (id, test_mode_days) values (true, 0)', 'service inserts policy', 'permission denied');
  perform pg_temp.expect_error('select esign_take_reconcile_lease(null, 60)', 'null lease holder', 'holder is required');
  insert into esign_org_settings (org_id, enabled) values (oA, true);
end $$;
reset role;

-- A missing policy row refuses evidence instead of silently skipping the hold (owner, rolled back).
do $$
declare msg text; r3 uuid := (select v from ids where k = 'r3');
begin
  begin
    delete from esign_retention_policy;
    perform pg_temp.doc('00000000-0000-0000-0000-0000000131a1', r3, 'audit_log');
    raise exception 'EXPECTED missing policy to refuse evidence';
  exception when others then
    get stacked diagnostics msg = message_text;
    if position('retention policy row is missing' in msg) = 0 then raise exception 'missing policy: %', msg; end if;
  end;
  if not exists (select 1 from esign_retention_policy) then raise exception 'policy row not restored'; end if;
end $$;

-- ── 2. Tokens, documents, composite org FK, holds ─────────────────────────────────────────────
do $$
declare
  oA uuid := '00000000-0000-0000-0000-0000000131a1'; iA uuid := '00000000-0000-0000-0000-0000000131c1';
  oB uuid := '00000000-0000-0000-0000-0000000131a2';
  r1 uuid := (select v from ids where k = 'r1'); r3 uuid := (select v from ids where k = 'r3');
  rB uuid := (select v from ids where k = 'rB');
  r5 uuid; r6 uuid; t uuid; until timestamptz; n integer;
begin
  perform pg_temp.act_as_service();

  -- tokens only for adopted envelopes; only revocation, once
  r5 := pg_temp.req(oA, iA, 'sale-5');
  insert into ids values ('r5', r5);
  perform pg_temp.expect_error(format('insert into esign_signing_tokens (org_id, request_id, token_sha256, expires_at) values (%L, %L, repeat(%L, 64), now() + interval %L)', oA, r5, 'e', '1 day'), 'token for claimed', 'adopted envelopes');
  update esign_requests set state = 'create_unconfirmed' where id = r5;
  perform pg_temp.expect_error(format('insert into esign_signing_tokens (org_id, request_id, token_sha256, expires_at) values (%L, %L, repeat(%L, 64), now() + interval %L)', oA, r5, 'e', '1 day'), 'token for create_unconfirmed', 'adopted envelopes');
  insert into esign_signing_tokens (org_id, request_id, token_sha256, expires_at) values (oB, rB, repeat('f', 64), now() + interval '1 day') returning id into t;
  perform pg_temp.expect_error(format('update esign_signing_tokens set expires_at = now() + interval %L where id = %L', '30 days', t), 'token extend', 'only revocation');
  update esign_signing_tokens set revoked_at = now() where id = t;
  perform pg_temp.expect_error(format('update esign_signing_tokens set revoked_at = now() + interval %L where id = %L', '1 hour', t), 'token re-revoke', 'only revocation');
  perform pg_temp.expect_error(format('delete from esign_signing_tokens where id = %L', t), 'token delete', 'deleted only with');

  -- documents: path, kind/signature rules, composite FK, insert-only
  perform pg_temp.expect_error(format('insert into esign_documents (org_id, request_id, kind, storage_path, sha256, byte_size) values (%L, %L, %L, %L, repeat(%L, 64), 10)', oA, r1, 'original_pdf', 'elsewhere/x.pdf', 'c'), 'bad storage path');
  perform pg_temp.expect_error(format('insert into esign_documents (org_id, request_id, kind, storage_path, sha256, byte_size) values (%L, %L, %L, %L, repeat(%L, 64), 10)', oA, r1, 'signed_pdf', oA::text || '/' || r1::text || '/signed_pdf.pdf', 'c'), 'signed pdf without signature result');
  perform pg_temp.expect_error(format('insert into esign_documents (org_id, request_id, kind, storage_path, sha256, byte_size) values (%L, %L, %L, %L, repeat(%L, 64), 10)', oB, r1, 'original_pdf', oB::text || '/' || r1::text || '/original_pdf.pdf', 'c'), 'cross-org document', 'foreign key');

  -- original PDF alone starts no hold
  perform pg_temp.doc(oA, r1, 'original_pdf');
  if (select evidence_retain_until from esign_requests where id = r1) is not null then raise exception 'original_pdf must not start a hold'; end if;
  -- signed PDF starts the 30-day test-mode hold
  perform pg_temp.doc(oA, r1, 'signed_pdf');
  select evidence_retain_until into until from esign_requests where id = r1;
  if until is null or abs(extract(epoch from until - (now() + interval '30 days'))) > 5 then raise exception 'test-mode hold should be 30 days, got %', until; end if;
  perform pg_temp.doc(oA, r1, 'audit_log');
  if (select evidence_retain_until from esign_requests where id = r1) <> until then raise exception 'a second evidence object must not move the hold'; end if;
  perform pg_temp.expect_error(format('select pg_temp.doc(%L::uuid, %L::uuid, %L)', oA, r1, 'signed_pdf'), 'second signed pdf', 'duplicate key');
  perform pg_temp.expect_error(format('update esign_documents set sha256 = repeat(%L, 64) where request_id = %L', 'd', r1), 'document update', 'insert-only');
  perform pg_temp.expect_error(format('delete from esign_documents where request_id = %L', r1), 'document delete', 'deleted only with');

  -- hold may lengthen but never shorten or clear outside the release function; legal hold only via its function
  update esign_requests set evidence_retain_until = until + interval '1 day' where id = r1;
  perform pg_temp.expect_error(format('update esign_requests set evidence_retain_until = now() where id = %L', r1), 'shorten hold', 'cannot be shortened');
  perform pg_temp.expect_error(format('update esign_requests set evidence_retain_until = null where id = %L', r1), 'clear hold', 'cannot be shortened');
  perform pg_temp.expect_error(format('update esign_requests set legal_hold = true where id = %L', r1), 'direct legal hold', 'esign_set_legal_hold');
  perform set_config('esign.hold_admin', r3::text, true);   -- a GUC naming another request grants nothing
  perform pg_temp.expect_error(format('update esign_requests set evidence_retain_until = now() where id = %L', r1), 'hold_admin for another request', 'cannot be shortened');
  perform set_config('esign.hold_admin', '', true);

  -- live mode: indefinite hold (0131's own default; later migrations such as 0133 set a period, so
  -- this section pins live_mode_days to null inside the test transaction)
  update esign_retention_policy set live_mode_days = null where id;
  r6 := pg_temp.req(oA, iA, 'sale-6', 'live');
  insert into ids values ('r6', r6);
  update esign_requests set state = 'sent', provider_envelope_id = 'env-6' where id = r6;
  -- token for org A's adopted request filed under org B: composite FK refuses
  perform pg_temp.expect_error(format('insert into esign_signing_tokens (org_id, request_id, token_sha256, expires_at) values (%L, %L, repeat(%L, 64), now() + interval %L)', oB, r6, '9', '1 day'), 'cross-org token', 'foreign key');
  perform pg_temp.doc(oA, r6, 'audit_log');
  if (select evidence_retain_until from esign_requests where id = r6) <> 'infinity'::timestamptz then raise exception 'live-mode hold must be indefinite'; end if;

  -- release function: reason required, only earlier, audited
  perform pg_temp.expect_error(format('select esign_release_hold(%L, %L, %L)', r6, '', oA), 'release without reason', 'reason');
  perform pg_temp.expect_error(format('select esign_release_hold(%L, %L, %L, %L::timestamptz)', r6, 'later date', oA, 'infinity'), 'release to same/later', 'earlier');
  perform esign_release_hold(r6, 'Stored in error during pilot', '00000000-0000-0000-0000-0000000131b1');
  if (select evidence_retain_until from esign_requests where id = r6) is not null then raise exception 'release did not clear the hold'; end if;
  select count(*) into n from esign_hold_events where request_id = r6 and action = 'release' and previous_retain_until = 'infinity';
  if n <> 1 then raise exception 'release must be audited'; end if;
  perform pg_temp.expect_error(format('update esign_hold_events set reason = %L where request_id = %L', 'edited', r6), 'hold event edit', 'permission denied');
  -- new evidence after a release restarts the hold (documented behaviour)
  perform pg_temp.doc(oA, r6, 'signed_pdf');
  if (select evidence_retain_until from esign_requests where id = r6) <> 'infinity'::timestamptz then raise exception 'new evidence must restart the hold'; end if;

  perform esign_set_legal_hold(r6, true, 'Dispute raised by customer', '00000000-0000-0000-0000-0000000131b1');
  if not (select legal_hold from esign_requests where id = r6) then raise exception 'legal hold not set'; end if;
  perform pg_temp.expect_error(format('update esign_requests set legal_hold = false where id = %L', r6), 'direct legal hold clear', 'esign_set_legal_hold');
end $$;
reset role;

-- ── 3. RLS: cross-org isolation for members, anon denied, no member writes ─────────────────────
do $$
declare n integer;
  oA uuid := '00000000-0000-0000-0000-0000000131a1'; oB uuid := '00000000-0000-0000-0000-0000000131a2';
  r1 uuid := (select v from ids where k = 'r1');
begin
  perform pg_temp.act_as('00000000-0000-0000-0000-0000000131b1');   -- member of A
  select count(*) into n from esign_requests where org_id <> oA;
  if n <> 0 then raise exception 'member A sees % foreign requests', n; end if;
  select count(*) into n from esign_requests where org_id = oA;
  if n < 5 then raise exception 'member A should see its own requests, got %', n; end if;
  select count(*) into n from esign_documents where org_id <> oA;
  if n <> 0 then raise exception 'member A sees foreign documents'; end if;
  select count(*) into n from esign_documents where org_id = oA;
  if n < 3 then raise exception 'member A should see its own document rows, got %', n; end if;
  select count(*) into n from esign_review_notes; if n <> 1 then raise exception 'member A review notes %', n; end if;
  perform pg_temp.expect_error('select 1 from esign_create_lookups', 'member reads lookups', 'permission denied');
  select count(*) into n from esign_org_settings; if n <> 1 then raise exception 'member A should see its own settings row, got %', n; end if;

  -- no member writes anywhere
  perform pg_temp.expect_error(format('update esign_requests set late_completion_flag = true where id = %L', r1), 'member update', 'permission denied');
  perform pg_temp.expect_error(format('delete from esign_requests where id = %L', r1), 'member delete', 'permission denied');
  perform pg_temp.expect_error(format('insert into esign_org_settings (org_id, enabled) values (%L, true)', oA), 'member self-enable', 'permission denied');
  perform pg_temp.expect_error(format('insert into esign_review_notes (org_id, request_id, author_id, note) values (%L, %L, %L, %L)', oA, r1, oA, 'x'), 'member note', 'permission denied');
  -- service-only tables are not readable at all
  perform pg_temp.expect_error('select 1 from esign_signing_tokens', 'member reads tokens', 'permission denied');
  perform pg_temp.expect_error('select 1 from esign_webhook_events', 'member reads events', 'permission denied');
  perform pg_temp.expect_error('select 1 from esign_hold_events', 'member reads hold events', 'permission denied');
  perform pg_temp.expect_error('select 1 from esign_internal_nonces', 'member reads nonces', 'permission denied');
  perform pg_temp.expect_error('select 1 from esign_reconcile_nonces', 'member reads reconcile nonces', 'permission denied');
  perform pg_temp.expect_error('select 1 from esign_rate_limits', 'member reads rate limits', 'permission denied');
  perform pg_temp.expect_error('select 1 from esign_reconcile_lease', 'member reads lease', 'permission denied');
  perform pg_temp.expect_error('select 1 from esign_retention_policy', 'member reads policy', 'permission denied');
  -- service functions are not callable
  perform pg_temp.expect_error(format('select * from esign_org_retention_blockers(%L)', oA), 'member blockers()', 'permission denied');
  perform pg_temp.expect_error(format('select esign_release_hold(%L, %L, %L)', r1, 'member release', oA), 'member release_hold()', 'permission denied');
  perform pg_temp.expect_error(format('select esign_set_legal_hold(%L, false, %L, %L)', r1, 'member clear', oA), 'member set_legal_hold()', 'permission denied');
  perform pg_temp.expect_error('select esign_take_reconcile_lease(''m'', 60)', 'member lease()', 'permission denied');
  perform pg_temp.expect_error('select esign_cleanup_expired(10)', 'member cleanup()', 'permission denied');
  perform pg_temp.expect_error('select * from esign_orphan_storage_objects(10)', 'member orphan()', 'permission denied');
  perform pg_temp.expect_error(format('select esign_rate_limit_hit(%L, repeat(%L, 64), 60, 5)', 'ip', 'a'), 'member rate_limit()', 'permission denied');
end $$;
reset role;

-- Org B has not opted in: its owner sees none of its own request rows (review S3), then opts in.
do $$
declare n integer;
begin
  perform pg_temp.act_as('00000000-0000-0000-0000-0000000131b2');
  select count(*) into n from esign_requests; if n <> 0 then raise exception 'owner B without opt-in sees % requests', n; end if;
end $$;
reset role;
insert into esign_org_settings (org_id, enabled) values ('00000000-0000-0000-0000-0000000131a2', true);

do $$
declare n integer; oB uuid := '00000000-0000-0000-0000-0000000131a2';
begin
  perform pg_temp.act_as('00000000-0000-0000-0000-0000000131b2');   -- owner of B, opted in
  select count(*) into n from esign_requests; if n <> 1 then raise exception 'member B should see exactly its 1 request, got %', n; end if;
  select count(*) into n from esign_requests where org_id <> oB; if n <> 0 then raise exception 'member B sees foreign rows'; end if;
  select count(*) into n from esign_documents; if n <> 0 then raise exception 'member B sees A documents'; end if;
  select count(*) into n from esign_review_notes; if n <> 0 then raise exception 'member B sees A review notes'; end if;
  select count(*) into n from esign_org_settings where org_id <> oB; if n <> 0 then raise exception 'member B sees A settings'; end if;
  perform pg_temp.expect_error('select 1 from esign_create_lookups', 'member B reads lookups', 'permission denied');
end $$;
reset role;

do $$
declare t text;
begin
  perform pg_temp.act_as_anon();
  for t in select tablename from pg_tables where schemaname = 'public' and tablename like 'esign\_%' loop
    perform pg_temp.expect_error(format('select 1 from %I', t), 'anon reads ' || t, 'permission denied');
  end loop;
  perform pg_temp.expect_error('select * from esign_org_retention_blockers(''00000000-0000-0000-0000-0000000131a1'')', 'anon blockers()', 'permission denied');
end $$;
reset role;

-- Catalog: no esign function or table is reachable by anon/authenticated beyond the 4 member-read tables.
do $$
declare n integer; bad text;
begin
  select string_agg(p.proname, ',') into bad from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
   where ns.nspname = 'public' and p.proname like 'esign\_%'
     and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'));
  if bad is not null then raise exception 'esign functions executable by anon/authenticated: %', bad; end if;
  select count(*) into n from pg_tables where schemaname = 'public' and tablename like 'esign\_%';
  if n <> 13 then raise exception 'expected 13 esign tables, found %', n; end if;
  select count(*) into n from pg_tables where schemaname = 'public' and tablename like 'esign\_%' and not rowsecurity;
  if n <> 0 then raise exception '% esign tables without RLS', n; end if;
  select string_agg(tablename, ',' order by tablename) into bad from pg_tables where schemaname = 'public' and tablename like 'esign\_%'
     and (has_table_privilege('anon', 'public.' || tablename, 'select,insert,update,delete,truncate')
       or has_table_privilege('authenticated', 'public.' || tablename, 'insert,update,delete,truncate'));
  if bad is not null then raise exception 'browser roles can write esign tables: %', bad; end if;
  select string_agg(tablename, ',' order by tablename) into bad from pg_tables where schemaname = 'public' and tablename like 'esign\_%'
     and has_table_privilege('authenticated', 'public.' || tablename, 'select');
  if bad <> 'esign_documents,esign_org_settings,esign_requests,esign_review_notes' then raise exception 'member-readable esign tables: %', bad; end if;
  select string_agg(tablename, ',' order by tablename) into bad from pg_tables where schemaname = 'public' and tablename like 'esign\_%'
     and has_table_privilege('service_role', 'public.' || tablename, 'truncate');
  if bad is not null then raise exception 'service_role can truncate: %', bad; end if;
end $$;

-- An authenticated user with no membership sees nothing.
insert into auth.users (id) values ('00000000-0000-0000-0000-0000000131b9');
do $$
declare n integer;
begin
  perform pg_temp.act_as('00000000-0000-0000-0000-0000000131b9');
  select (select count(*) from esign_requests) + (select count(*) from esign_documents) + (select count(*) from esign_org_settings) into n;
  if n <> 0 then raise exception 'non-member sees % e-sign rows', n; end if;
end $$;
reset role;

-- Independent review S3: a plain (non-admin) member sees nothing; an owner sees nothing while the
-- org's opt-in is off (the settings row itself stays visible to the owner).
insert into auth.users (id) values ('00000000-0000-0000-0000-0000000131b8');
insert into org_members (org_id, user_id, role) values ('00000000-0000-0000-0000-0000000131a1', '00000000-0000-0000-0000-0000000131b8', 'member');
do $$
declare n integer;
begin
  perform pg_temp.act_as('00000000-0000-0000-0000-0000000131b8');
  select (select count(*) from esign_requests) + (select count(*) from esign_documents) + (select count(*) from esign_review_notes) + (select count(*) from esign_org_settings) into n;
  if n <> 0 then raise exception 'a plain member sees % e-sign rows', n; end if;
end $$;
reset role;
update esign_org_settings set enabled = false where org_id = '00000000-0000-0000-0000-0000000131a1';
do $$
declare n integer;
begin
  perform pg_temp.act_as('00000000-0000-0000-0000-0000000131b1');
  select (select count(*) from esign_requests) + (select count(*) from esign_documents) + (select count(*) from esign_review_notes) into n;
  if n <> 0 then raise exception 'owner sees % e-sign rows while the opt-in is off', n; end if;
  select count(*) into n from esign_org_settings; if n <> 1 then raise exception 'owner should still see its settings row, got %', n; end if;
end $$;
reset role;
update esign_org_settings set enabled = true where org_id = '00000000-0000-0000-0000-0000000131a1';

-- Independent review S2: held evidence FILES can be neither removed nor replaced (also through the
-- Storage API path, which sets storage.allow_delete_query); unheld objects still can be.
do $$
declare oA uuid := '00000000-0000-0000-0000-0000000131a1'; r1 uuid := (select v from ids where k = 'r1');
  held text; loose text := '00000000-0000-0000-0000-0000000131a1/00000000-0000-4000-8000-0000000131ff/original_pdf.pdf';
begin
  if not esign_request_is_held(r1) then raise exception 'fixture: r1 should be held here'; end if;
  held := oA::text || '/' || r1::text || '/s2-probe.pdf';  -- the guard keys on the request id
  insert into storage.objects (bucket_id, name, version, metadata) values ('esign-documents', held, 'v1', '{"eTag":"a"}'), ('esign-documents', loose, 'v1', '{"eTag":"b"}');
  perform set_config('storage.allow_delete_query', 'true', true);
  perform pg_temp.expect_error(format('delete from storage.objects where bucket_id = %L and name = %L', 'esign-documents', held), 'remove held evidence file', 'retained evidence');
  perform pg_temp.expect_error(format('update storage.objects set version = %L, metadata = %L where bucket_id = %L and name = %L', 'v2', '{"eTag":"z"}', 'esign-documents', held), 'replace held evidence file', 'retained evidence');
  perform pg_temp.expect_error(format('update storage.objects set name = %L where bucket_id = %L and name = %L', held || '.moved', 'esign-documents', held), 'move held evidence file', 'retained evidence');
  update storage.objects set last_accessed_at = now() where bucket_id = 'esign-documents' and name = held;
  delete from storage.objects where bucket_id = 'esign-documents' and name = loose;
  if exists (select 1 from storage.objects where name = loose) then raise exception 'an unheld object should be removable'; end if;
  perform set_config('storage.allow_delete_query', 'false', true);
end $$;
reset role;

-- ── 4. Private bucket: no anon/authenticated access to esign-documents objects ─────────────────
do $$
declare b record; n integer;
begin
  select public, file_size_limit, allowed_mime_types into b from storage.buckets where id = 'esign-documents';
  if b.public is distinct from false then raise exception 'esign-documents must be private'; end if;
  if b.allowed_mime_types <> array['application/pdf'] then raise exception 'bucket must accept PDFs only'; end if;
  select count(*) into n from pg_policies where schemaname = 'storage' and tablename = 'objects'
    and (coalesce(qual, '') ilike '%esign%' or coalesce(with_check, '') ilike '%esign%');
  if n <> 0 then raise exception 'no storage policy may mention esign-documents (found %)', n; end if;
  -- no storage.objects policy for anon/authenticated without a bucket restriction (would expose every bucket)
  select count(*) into n from pg_policies where schemaname = 'storage' and tablename = 'objects'
    and (roles && array['public','anon','authenticated']::name[])
    and coalesce(qual, '') not ilike '%bucket_id%' and coalesce(with_check, '') not ilike '%bucket_id%';
  if n <> 0 then raise exception 'a storage.objects policy without a bucket_id restriction exists (%)', n; end if;
end $$;

insert into storage.objects (bucket_id, name) values
  ('esign-documents', '00000000-0000-0000-0000-0000000131a1/' || (select v from ids where k = 'r1') || '/signed_pdf.pdf'),
  ('esign-documents', '00000000-0000-0000-0000-0000000131a1/00000000-0000-0000-0000-00000000dead/signed_pdf.pdf');

do $$
declare n integer;
begin
  perform pg_temp.act_as('00000000-0000-0000-0000-0000000131b1');   -- member of the owning org
  select count(*) into n from storage.objects where bucket_id = 'esign-documents';
  if n <> 0 then raise exception 'authenticated member can see % esign objects', n; end if;
  perform pg_temp.expect_error($q$insert into storage.objects (bucket_id, name) values ('esign-documents', '00000000-0000-0000-0000-0000000131a1/x/signed_pdf.pdf')$q$, 'member upload');
  select count(*) into n from storage.objects where bucket_id = 'esign-documents'; -- still none visible
  if n <> 0 then raise exception 'member upload became visible'; end if;
end $$;
reset role;
do $$
declare n integer;
begin
  perform pg_temp.act_as_anon();
  select count(*) into n from storage.objects where bucket_id = 'esign-documents';
  if n <> 0 then raise exception 'anon can see % esign objects', n; end if;
end $$;
reset role;

do $$
declare names text;
begin
  perform pg_temp.act_as_service();
  select string_agg(object_name, ',') into names from esign_orphan_storage_objects(50);
  if names is null or position('00000000-0000-0000-0000-00000000dead' in names) = 0 then raise exception 'orphan object not reported'; end if;
  if position((select v from ids where k = 'r1')::text in names) > 0 then raise exception 'live object reported as orphan'; end if;
end $$;
reset role;

-- ── 5. Infrastructure functions ─────────────────────────────────────────────────────────────────
do $$
declare a boolean; b boolean; c boolean; n integer; h text := repeat('1', 64);
begin
  perform pg_temp.act_as_service();
  a := esign_rate_limit_hit('ip', h, 3600, 2); b := esign_rate_limit_hit('ip', h, 3600, 2); c := esign_rate_limit_hit('ip', h, 3600, 2);
  if not (a and b and not c) then raise exception 'rate limit should allow 2 then refuse (% % %)', a, b, c; end if;
  if not esign_take_reconcile_lease('run-1', 60) then raise exception 'lease should be free'; end if;
  if esign_take_reconcile_lease('run-2', 60) then raise exception 'lease must be exclusive'; end if;
  perform esign_release_reconcile_lease('run-2');               -- not the holder: no effect
  if esign_take_reconcile_lease('run-2', 60) then raise exception 'non-holder released the lease'; end if;
  perform esign_release_reconcile_lease('run-1');
  if not esign_take_reconcile_lease('run-2', 60) then raise exception 'lease not released'; end if;
  insert into esign_internal_nonces (key_id, nonce) values ('k1', repeat('n', 32));
  perform pg_temp.expect_error($q$insert into esign_internal_nonces (key_id, nonce) values ('k1', repeat('n', 32))$q$, 'nonce replay', 'duplicate key');
  insert into esign_internal_nonces (key_id, nonce, expires_at) values ('k1', repeat('o', 32), now() - interval '1 minute');
  insert into esign_reconcile_nonces (key_id, nonce, expires_at) values ('k1', repeat('o', 32), now() - interval '1 minute');
  n := esign_cleanup_expired(100);
  if n < 2 then raise exception 'cleanup should remove expired nonces, removed %', n; end if;
  select count(*) into n from esign_internal_nonces where key_id = 'k1';
  if n <> 1 then raise exception 'cleanup removed a live nonce'; end if;
end $$;
reset role;

-- ── 6. Organisation and instance deletion with retention ──────────────────────────────────────
do $$
declare
  oA uuid := '00000000-0000-0000-0000-0000000131a1';
  oC uuid := '00000000-0000-0000-0000-0000000131a3';
  oD uuid := '00000000-0000-0000-0000-0000000131a4'; instD uuid := '00000000-0000-0000-0000-0000000131c4';
  oE uuid := '00000000-0000-0000-0000-0000000131a5'; instE uuid := '00000000-0000-0000-0000-0000000131c5';
  rD uuid; rE1 uuid; rE2 uuid; n integer; blocked boolean;
begin
  perform pg_temp.act_as_service();

  -- D: a held request (test-mode evidence)
  rD := pg_temp.req(oD, instD, 'sale-d');
  update esign_requests set state = 'sent', provider_envelope_id = 'env-d' where id = rD;
  perform pg_temp.doc(oD, rD, 'original_pdf');
  perform pg_temp.doc(oD, rD, 'signed_pdf');
  insert into esign_signing_tokens (org_id, request_id, token_sha256, expires_at) values (oD, rD, repeat('2', 64), now() + interval '1 day');

  -- E: e-sign rows but no hold (one never produced evidence; one released), plus settings
  rE1 := pg_temp.req(oE, instE, 'sale-e1');
  update esign_requests set state = 'create_unconfirmed' where id = rE1;
  insert into esign_create_lookups (org_id, request_id, match_count, outcome) values (oE, rE1, 0, 'none');
  rE2 := pg_temp.req(oE, instE, 'sale-e2');
  update esign_requests set state = 'sent', provider_envelope_id = 'env-e2' where id = rE2;
  perform pg_temp.doc(oE, rE2, 'original_pdf');
  perform pg_temp.doc(oE, rE2, 'audit_log');
  perform esign_release_hold(rE2, 'Pilot clean-up approved', '00000000-0000-0000-0000-0000000131b1');
  insert into esign_signing_tokens (org_id, request_id, token_sha256, expires_at) values (oE, rE2, repeat('3', 64), now() + interval '1 day');
  insert into esign_webhook_events (provider, dedup_key, event_type, org_id, request_id) values ('docuseal', 'evt-e2', 'form.viewed', oE, rE2);
  insert into esign_org_settings (org_id, enabled) values (oE, true);

  -- blockers()
  select count(*) into n from esign_org_retention_blockers(oD); if n <> 1 then raise exception 'D should have 1 blocker, got %', n; end if;
  select count(*) into n from esign_org_retention_blockers(oE); if n <> 0 then raise exception 'E should have no blockers, got %', n; end if;
  select count(*) into n from esign_org_retention_blockers(oC); if n <> 0 then raise exception 'C should have no blockers'; end if;

  -- direct deletes refused while the org exists, held or not
  perform pg_temp.expect_error(format('delete from esign_requests where id = %L', rE1), 'direct request delete', 'only with their organisation');

  -- an instance with e-sign history cannot be deleted on its own
  perform pg_temp.expect_error(format('delete from cin7_instances where id = %L', instE), 'instance delete with e-sign rows', 'foreign key');
end $$;
reset role;

-- C: an org with no e-sign rows deletes exactly as before.
delete from organizations where id = '00000000-0000-0000-0000-0000000131a3';
do $$ begin
  if exists (select 1 from organizations where id = '00000000-0000-0000-0000-0000000131a3') then raise exception 'C not deleted'; end if;
  if exists (select 1 from cin7_instances where id = '00000000-0000-0000-0000-0000000131c3') then raise exception 'C instance not cascaded'; end if;
end $$;

-- D: held -> the whole organisation delete fails and nothing is removed.
do $$
declare msg text; n integer;
begin
  begin
    delete from organizations where id = '00000000-0000-0000-0000-0000000131a4';
    raise exception 'EXPECTED held org delete to fail';
  exception when others then
    get stacked diagnostics msg = message_text;
    if position('retained until' in msg) = 0 then raise exception 'held org delete failed for the wrong reason: %', msg; end if;
  end;
  select (select count(*) from organizations where id = '00000000-0000-0000-0000-0000000131a4')
       + (select count(*) from cin7_instances where org_id = '00000000-0000-0000-0000-0000000131a4')
       + (select count(*) from esign_requests where org_id = '00000000-0000-0000-0000-0000000131a4')
       + (select count(*) from esign_documents where org_id = '00000000-0000-0000-0000-0000000131a4')
       + (select count(*) from esign_signing_tokens where org_id = '00000000-0000-0000-0000-0000000131a4') into n;
  if n <> 6 then raise exception 'held org delete was not fully rolled back (% rows remain of 6: org, instance, request, 2 documents, token)', n; end if;
end $$;

-- E: no hold -> full cascade through every e-sign table and the NO ACTION instance FK.
delete from organizations where id = '00000000-0000-0000-0000-0000000131a5';
do $$
declare n integer; oE uuid := '00000000-0000-0000-0000-0000000131a5';
begin
  select (select count(*) from organizations where id = oE) + (select count(*) from cin7_instances where org_id = oE)
       + (select count(*) from esign_requests where org_id = oE) + (select count(*) from esign_documents where org_id = oE)
       + (select count(*) from esign_create_lookups where org_id = oE) + (select count(*) from esign_signing_tokens where org_id = oE)
       + (select count(*) from esign_webhook_events where org_id = oE) + (select count(*) from esign_hold_events where org_id = oE)
       + (select count(*) from esign_org_settings where org_id = oE) into n;
  if n <> 0 then raise exception 'unheld org delete left % rows', n; end if;
end $$;

-- D after its hold lapses: deletes normally. Release through the function (the only way to shorten).
do $$
declare rD uuid := (select id from esign_requests where org_id = '00000000-0000-0000-0000-0000000131a4');
begin
  perform esign_release_hold(rD, 'Hold lapsed (test)', '00000000-0000-0000-0000-0000000131b1', now() - interval '1 second');
end $$;
delete from organizations where id = '00000000-0000-0000-0000-0000000131a4';
do $$ begin
  if exists (select 1 from esign_requests where org_id = '00000000-0000-0000-0000-0000000131a4') then raise exception 'lapsed hold org not deleted'; end if;
end $$;

-- A legal hold blocks regardless of date: org A holds r6 under legal hold and r1 under a time hold.
do $$
declare msg text; r1 uuid := (select v from ids where k = 'r1');
begin
  perform esign_release_hold(r1, 'Testing legal hold alone', '00000000-0000-0000-0000-0000000131b1', now() - interval '1 second');
  begin
    delete from organizations where id = '00000000-0000-0000-0000-0000000131a1';
    raise exception 'EXPECTED legal hold to block deletion';
  exception when others then
    get stacked diagnostics msg = message_text;
    if position('under a legal hold' in msg) = 0 then raise exception 'legal hold blocked for the wrong reason: %', msg; end if;
  end;
end $$;

do $$ begin raise notice 'ALL 0131 ESIGN TESTS PASSED'; end $$;

rollback;
