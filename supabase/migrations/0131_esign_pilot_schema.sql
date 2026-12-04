-- 0131: e-sign sandbox pilot schema (design record docs/esign-pilot-design.md §6, §7, §17).
--
-- Adds every e-sign table, the private `esign-documents` bucket, RLS, the request state machine,
-- insert-only evidence and the retention hold (O10). Touches no existing table, function or
-- policy. Nothing here is reachable from the app until PR4+ code ships behind ESIGN_ENABLED and an
-- `esign_org_settings` row with enabled = true (absent for every org, so e-sign is hidden).
--
-- Deletion and retention (§7, owner decision 2026-12-03):
--   * Requests that produced provider evidence carry a time-bound hold (test mode 30 days, live
--     mode indefinite until the production period is set). A held request refuses deletion, so a
--     DELETE on its organisation fails and rolls back as one statement.
--   * Following the 0107/0129 append-only precedent, e-sign rows may only be deleted inside the
--     cascade from a deleted organisation (the organisations row no longer exists), never directly.
--   * src/lib/delete-organization.ts calls esign_org_retention_blockers() before any side effect.
--
-- FORWARD RECOVERY: no destructive down-migration. While no org has an enabled settings row the
-- tables stay empty and are inert. A reviewed sandbox clean-up drops them explicitly.

-- ── Helpers ─────────────────────────────────────────────────────────────────────────────────────

create or replace function esign_is_terminal(p_state text) returns boolean
language sql immutable set search_path = public as $$
  select p_state in ('accepted','declined','expired','archived','superseded',
                     'rejected_api_completion','send_failed','needs_review');
$$;

create or replace function esign_transition_allowed(p_from text, p_to text) returns boolean
language sql immutable set search_path = public as $$
  select case p_from
    when 'claimed' then p_to in ('sent','send_failed','create_unconfirmed','needs_review')
    when 'create_unconfirmed' then p_to in ('sent','send_failed','needs_review')
    when 'sent' then p_to in ('viewed','completed_pending_recheck','rejected_api_completion','declined',
                              'expired','archived','superseded','needs_review')
    when 'viewed' then p_to in ('completed_pending_recheck','rejected_api_completion','declined',
                                'expired','archived','superseded','needs_review')
    when 'completed_pending_recheck' then p_to in ('accepted','rejected_api_completion','needs_review')
    else false
  end;
$$;

-- ── Per-org settings (opt-in; no row = hidden) ──────────────────────────────────────────────────

create table esign_org_settings (
  org_id            uuid primary key references organizations (id) on delete cascade,
  enabled           boolean not null default false,
  otp_mode          text not null default 'email' check (otp_mode in ('email')),
  brand_primary     text check (brand_primary ~ '^#[0-9A-Fa-f]{6}$'),
  brand_primary_text text check (brand_primary_text ~ '^#[0-9A-Fa-f]{6}$'),
  updated_by        uuid,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);
comment on table esign_org_settings is 'E-sign opt-in per org. No row or enabled=false = hidden. Written only by the service role (Spark super-admin action).';

-- ── Retention policy (singleton) ────────────────────────────────────────────────────────────────

create table esign_retention_policy (
  id              boolean primary key default true check (id),
  test_mode_days  integer not null check (test_mode_days between 0 and 3650),
  live_mode_days  integer check (live_mode_days is null or live_mode_days between 1 and 36500), -- null = indefinite
  updated_at      timestamptz not null default now()
);
insert into esign_retention_policy (id, test_mode_days, live_mode_days) values (true, 30, null);
comment on table esign_retention_policy is 'Hold length for requests with provider evidence. live_mode_days null = indefinite until the owner sets the production period.';

-- ── Requests ────────────────────────────────────────────────────────────────────────────────────

create table esign_requests (
  id                   uuid primary key default gen_random_uuid(),
  external_id          uuid generated always as (id) stored,
  org_id               uuid not null references organizations (id) on delete cascade,
  -- NO ACTION: an instance with e-sign history cannot be deleted on its own (deactivate it instead);
  -- inside an organisation deletion both cascades complete within the same statement.
  cin7_instance_id     uuid not null references cin7_instances (id) on delete no action,
  sale_id              text not null check (length(sale_id) between 1 and 64),
  order_number         text not null check (length(order_number) between 1 and 64),
  provider             text not null check (provider ~ '^[a-z][a-z0-9_]{1,31}$'),
  provider_mode        text not null check (provider_mode in ('test','live')),
  provider_envelope_id text check (length(provider_envelope_id) between 1 and 128),
  provider_signer_id   text check (length(provider_signer_id) between 1 and 128),
  state                text not null default 'claimed' check (state in (
                         'claimed','create_unconfirmed','sent','viewed','completed_pending_recheck',
                         'accepted','declined','expired','archived','superseded',
                         'rejected_api_completion','send_failed','needs_review')),
  recipient_email      text not null check (recipient_email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' and length(recipient_email) <= 254),
  recipient_name       text check (length(recipient_name) <= 200),
  recipient_source     text not null check (recipient_source in ('cin7_contact','manual')),
  required_verification text not null default 'email_otp' check (required_verification in ('email_otp')),
  pdf_source           text not null check (pdf_source in ('cin7_attachment','upload')),
  upload_reason        text check (length(upload_reason) <= 1000),
  snapshot             jsonb not null check (jsonb_typeof(snapshot) = 'object'),
  commercial_sha256    text not null check (commercial_sha256 ~ '^[0-9a-f]{64}$'),
  original_pdf_sha256  text not null check (original_pdf_sha256 ~ '^[0-9a-f]{64}$'),
  matcher_report       jsonb not null check (jsonb_typeof(matcher_report) = 'object'),
  expires_at           timestamptz not null,
  created_by           uuid not null,
  late_completion_flag boolean not null default false,
  evidence_retain_until timestamptz,
  legal_hold           boolean not null default false,
  sent_at              timestamptz,
  completed_at         timestamptz,
  terminal_at          timestamptz,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  unique (id, org_id),
  check (pdf_source <> 'upload' or (upload_reason is not null and length(btrim(upload_reason)) > 0)),
  check (state not in ('sent','viewed','completed_pending_recheck','accepted') or provider_envelope_id is not null)
);
create unique index esign_requests_external_id_key on esign_requests (external_id);
create unique index esign_requests_one_active_per_sale on esign_requests (org_id, cin7_instance_id, sale_id)
  where state in ('claimed','create_unconfirmed','sent','viewed','completed_pending_recheck');
create index esign_requests_org_created_idx on esign_requests (org_id, created_at desc);
create index esign_requests_instance_idx on esign_requests (cin7_instance_id);
create index esign_requests_envelope_idx on esign_requests (provider, provider_envelope_id) where provider_envelope_id is not null;
create index esign_requests_open_state_idx on esign_requests (state) where state in ('claimed','create_unconfirmed','sent','viewed','completed_pending_recheck');
comment on table esign_requests is 'One row per e-sign send. State machine, immutability and retention enforced by triggers (design §6, §7).';

-- ── Child tables (composite FK keeps org_id equal to the parent request's) ──────────────────────

create table esign_documents (
  id             uuid primary key default gen_random_uuid(),
  org_id         uuid not null,
  request_id     uuid not null,
  kind           text not null check (kind in ('original_pdf','signed_pdf','audit_log')),
  storage_path   text not null unique,
  sha256         text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  byte_size      bigint not null check (byte_size > 0 and byte_size <= 20971520),
  signature_valid boolean,
  created_at     timestamptz not null default now(),
  foreign key (request_id, org_id) references esign_requests (id, org_id) on delete cascade,
  unique (request_id, kind),
  check (storage_path = org_id::text || '/' || request_id::text || '/' || kind || '.pdf'),
  check ((kind = 'signed_pdf') = (signature_valid is not null))
);
create index esign_documents_org_idx on esign_documents (org_id);
comment on table esign_documents is 'Stored evidence objects (private bucket esign-documents). Insert-only.';

create table esign_review_notes (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null,
  request_id  uuid not null,
  author_id   uuid not null,
  outcome     text check (length(outcome) <= 200),
  note        text not null check (length(btrim(note)) between 1 and 4000),
  created_at  timestamptz not null default now(),
  foreign key (request_id, org_id) references esign_requests (id, org_id) on delete cascade
);
create index esign_review_notes_request_idx on esign_review_notes (request_id, created_at);
comment on table esign_review_notes is 'Reviewer annotations on needs_review requests. Insert-only; the state never leaves needs_review.';

create table esign_create_lookups (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null,
  request_id   uuid not null,
  looked_up_at timestamptz not null default now(),
  match_count  integer not null check (match_count >= 0),
  outcome      text not null check (outcome in ('none','one','many','error')),
  foreign key (request_id, org_id) references esign_requests (id, org_id) on delete cascade,
  check ((outcome = 'none') = (match_count = 0 and outcome <> 'error') or outcome = 'error'),
  check (outcome <> 'one' or match_count = 1),
  check (outcome <> 'many' or match_count > 1)
);
create index esign_create_lookups_request_idx on esign_create_lookups (request_id, looked_up_at);
comment on table esign_create_lookups is 'One row per reconciliation lookup by external_id (§5.1a). Insert-only.';

create table esign_signing_tokens (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null,
  request_id   uuid not null,
  token_sha256 text not null unique check (token_sha256 ~ '^[0-9a-f]{64}$'),
  expires_at   timestamptz not null,
  revoked_at   timestamptz,
  created_at   timestamptz not null default now(),
  foreign key (request_id, org_id) references esign_requests (id, org_id) on delete cascade,
  check (expires_at > created_at)
);
create index esign_signing_tokens_request_idx on esign_signing_tokens (request_id);
comment on table esign_signing_tokens is 'SHA-256 of signing-app link tokens. Issued only for adopted envelopes (state sent/viewed).';

create table esign_webhook_events (
  id                   uuid primary key default gen_random_uuid(),
  provider             text not null check (provider ~ '^[a-z][a-z0-9_]{1,31}$'),
  dedup_key            text not null check (length(dedup_key) between 1 and 512),
  event_type           text not null check (length(event_type) between 1 and 64),
  provider_envelope_id text check (length(provider_envelope_id) <= 128),
  org_id               uuid,
  request_id           uuid,
  processing_state     text not null default 'received' check (processing_state in ('received','processing','done','failed','ignored')),
  attempts             integer not null default 0 check (attempts >= 0),
  last_error_code      text check (length(last_error_code) <= 64),
  received_at          timestamptz not null default now(),
  processed_at         timestamptz,
  unique (provider, dedup_key),
  foreign key (request_id, org_id) references esign_requests (id, org_id) on delete cascade,
  check ((org_id is null) = (request_id is null))
);
create index esign_webhook_events_request_idx on esign_webhook_events (request_id) where request_id is not null;
comment on table esign_webhook_events is 'Verified inbound provider events (no raw bodies, secrets or signing URLs).';

create table esign_hold_events (
  id                     uuid primary key default gen_random_uuid(),
  org_id                 uuid not null,
  request_id             uuid not null,
  action                 text not null check (action in ('release','legal_hold_on','legal_hold_off')),
  reason                 text not null check (length(btrim(reason)) between 3 and 1000),
  actor_id               uuid not null,
  previous_retain_until  timestamptz,
  new_retain_until       timestamptz,
  created_at             timestamptz not null default now(),
  foreign key (request_id, org_id) references esign_requests (id, org_id) on delete cascade
);
comment on table esign_hold_events is 'Audit of every retention-hold change made through esign_release_hold / esign_set_legal_hold. Insert-only.';

-- ── Infrastructure (service role only, global, bounded clean-up) ────────────────────────────────

create table esign_internal_nonces (
  key_id     text not null check (length(key_id) between 1 and 64),
  nonce      text not null check (length(nonce) between 16 and 128),
  expires_at timestamptz not null default now() + interval '10 minutes',
  primary key (key_id, nonce)
);
create index esign_internal_nonces_expiry_idx on esign_internal_nonces (expires_at);

create table esign_reconcile_nonces (
  key_id     text not null check (length(key_id) between 1 and 64),
  nonce      text not null check (length(nonce) between 16 and 128),
  expires_at timestamptz not null default now() + interval '10 minutes',
  primary key (key_id, nonce)
);
create index esign_reconcile_nonces_expiry_idx on esign_reconcile_nonces (expires_at);

create table esign_rate_limits (
  scope        text not null check (scope in ('token','ip','key')),
  subject_hash text not null check (subject_hash ~ '^[0-9a-f]{64}$'),
  window_start timestamptz not null,
  hits         integer not null default 0 check (hits >= 0),
  expires_at   timestamptz not null,
  primary key (scope, subject_hash, window_start)
);
create index esign_rate_limits_expiry_idx on esign_rate_limits (expires_at);

create table esign_reconcile_lease (
  id         boolean primary key default true check (id),
  holder     text check (length(holder) between 1 and 128),
  expires_at timestamptz
);
insert into esign_reconcile_lease (id) values (true);

-- Trigger functions are SECURITY DEFINER (owner postgres, search_path pinned) so their checks never
-- depend on the caller's table grants; they are not callable through the API (execute revoked below).

-- ── Request guard: immutability, state machine, holds ───────────────────────────────────────────

create or replace function esign_requests_guard() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  hold_admin text := coalesce(current_setting('esign.hold_admin', true), '');
  mutable text[];
  n_none integer;
  span interval;
begin
  if tg_op = 'INSERT' then
    if new.state <> 'claimed' then raise exception 'esign_requests: a request must be created in state claimed'; end if;
    if new.provider_envelope_id is not null or new.provider_signer_id is not null
       or new.sent_at is not null or new.completed_at is not null or new.terminal_at is not null
       or new.late_completion_flag or new.legal_hold or new.evidence_retain_until is not null then
      raise exception 'esign_requests: lifecycle columns must be empty at claim';
    end if;
    if new.expires_at <= now() then raise exception 'esign_requests: expires_at must be in the future'; end if;
    if not exists (select 1 from cin7_instances where id = new.cin7_instance_id and org_id = new.org_id) then
      raise exception 'esign_requests: the Cin7 instance does not belong to this organisation';
    end if;
    new.created_at := now();
    new.updated_at := now();
    return new;
  end if;

  -- UPDATE
  if esign_is_terminal(old.state) then
    mutable := array['external_id','late_completion_flag','updated_at','evidence_retain_until','legal_hold'];
  else
    -- external_id is generated (not yet computed in a BEFORE trigger) and derives from the immutable id.
    mutable := array['external_id','state','provider_envelope_id','provider_signer_id','sent_at','completed_at','terminal_at',
                     'late_completion_flag','updated_at','evidence_retain_until','legal_hold'];
  end if;
  if (to_jsonb(new) - mutable) is distinct from (to_jsonb(old) - mutable) then
    raise exception 'esign_requests: immutable column changed (state %)', old.state;
  end if;

  -- lifecycle timestamps are stamped only by this trigger
  if new.sent_at is distinct from old.sent_at or new.completed_at is distinct from old.completed_at
     or new.terminal_at is distinct from old.terminal_at then
    raise exception 'esign_requests: lifecycle timestamps are set by the database';
  end if;

  -- set-once columns
  if old.provider_envelope_id is not null and new.provider_envelope_id is distinct from old.provider_envelope_id then
    raise exception 'esign_requests: provider_envelope_id is set once';
  end if;
  if old.provider_signer_id is not null and new.provider_signer_id is distinct from old.provider_signer_id then
    raise exception 'esign_requests: provider_signer_id is set once';
  end if;
  if old.late_completion_flag and not new.late_completion_flag then
    raise exception 'esign_requests: late_completion_flag cannot be cleared';
  end if;
  if new.late_completion_flag and not old.late_completion_flag and new.state in ('accepted') then
    raise exception 'esign_requests: late_completion_flag applies only to non-accepted terminal requests';
  end if;
  if new.late_completion_flag and not old.late_completion_flag and not esign_is_terminal(new.state) then
    raise exception 'esign_requests: late_completion_flag applies only to terminal requests';
  end if;

  -- state machine (compare-and-set is the caller's WHERE state = <expected>)
  if new.state is distinct from old.state then
    if not esign_transition_allowed(old.state, new.state) then
      raise exception 'esign_requests: transition % -> % is not allowed', old.state, new.state;
    end if;
    if old.state = 'create_unconfirmed' and new.state = 'send_failed' then
      if exists (select 1 from esign_create_lookups where request_id = old.id and outcome in ('one','many')) then
        raise exception 'esign_requests: an envelope was found for this request, so it cannot become send_failed';
      end if;
      select count(*), max(looked_up_at) - min(looked_up_at) into n_none, span
        from esign_create_lookups where request_id = old.id and outcome = 'none';
      if n_none < 3 or span < interval '30 minutes' then
        raise exception 'esign_requests: send_failed needs at least 3 empty lookups spanning 30 minutes (have %, %)', n_none, coalesce(span, interval '0');
      end if;
    end if;
    if new.state = 'sent' and new.sent_at is null then new.sent_at := now(); end if;
    if new.state = 'completed_pending_recheck' and new.completed_at is null then new.completed_at := now(); end if;
    if esign_is_terminal(new.state) and new.terminal_at is null then new.terminal_at := now(); end if;
  end if;

  -- holds: may start or lengthen freely; shortening, clearing or legal-hold changes only through
  -- esign_release_hold / esign_set_legal_hold, which set esign.hold_admin to this request id.
  if hold_admin <> old.id::text then
    if old.evidence_retain_until is not null
       and (new.evidence_retain_until is null or new.evidence_retain_until < old.evidence_retain_until) then
      raise exception 'esign_requests: retention hold cannot be shortened or cleared';
    end if;
    if new.legal_hold is distinct from old.legal_hold then
      raise exception 'esign_requests: legal_hold changes only through esign_set_legal_hold';
    end if;
  end if;

  new.updated_at := now();
  return new;
end $$;

create trigger esign_requests_guard_trg before insert or update on esign_requests
  for each row execute function esign_requests_guard();

create or replace function esign_request_is_held(p_request_id uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select legal_hold or coalesce(evidence_retain_until > now(), false)
                   from esign_requests where id = p_request_id), false);
$$;

-- Deletes only inside the cascade from a deleted organisation (0107/0129 precedent), and never while held.
create or replace function esign_requests_delete_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from organizations where id = old.org_id) then
    raise exception 'esign_requests: e-sign requests are deleted only with their organisation';
  end if;
  if old.legal_hold then
    raise exception 'esign_requests: signed e-sign evidence is under a legal hold'
      using errcode = 'P0001', hint = 'esign_retention_hold';
  end if;
  if coalesce(old.evidence_retain_until > now(), false) then
    raise exception 'esign_requests: signed e-sign evidence is retained until %', old.evidence_retain_until
      using errcode = 'P0001', hint = 'esign_retention_hold';
  end if;
  return old;
end $$;
create trigger esign_requests_delete_guard_trg before delete on esign_requests
  for each row execute function esign_requests_delete_guard();

-- ── Insert-only children ────────────────────────────────────────────────────────────────────────

create or replace function esign_insert_only_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE' then
    raise exception '%: insert-only record', tg_table_name;
  end if;
  if exists (select 1 from organizations where id = old.org_id) then
    raise exception '%: deleted only with its organisation', tg_table_name;
  end if;
  if esign_request_is_held(old.request_id) then
    raise exception '%: parent request is under a retention hold', tg_table_name using hint = 'esign_retention_hold';
  end if;
  return old;
end $$;

create trigger esign_documents_insert_only_trg before update or delete on esign_documents
  for each row execute function esign_insert_only_guard();
create trigger esign_review_notes_insert_only_trg before update or delete on esign_review_notes
  for each row execute function esign_insert_only_guard();
create trigger esign_create_lookups_insert_only_trg before update or delete on esign_create_lookups
  for each row execute function esign_insert_only_guard();
create trigger esign_hold_events_insert_only_trg before update or delete on esign_hold_events
  for each row execute function esign_insert_only_guard();

-- Child insert preconditions.
create or replace function esign_child_insert_guard() returns trigger
language plpgsql security definer set search_path = public as $$
declare st text; env text;
begin
  select state, provider_envelope_id into st, env from esign_requests where id = new.request_id;
  if tg_table_name = 'esign_review_notes' and st <> 'needs_review' then
    raise exception 'esign_review_notes: only needs_review requests take review notes';
  elsif tg_table_name = 'esign_create_lookups' and st not in ('create_unconfirmed','send_failed') then
    raise exception 'esign_create_lookups: only create_unconfirmed or send_failed requests are looked up';
  elsif tg_table_name = 'esign_create_lookups' then
    new.looked_up_at := now();   -- the reconciliation window is measured by the database clock only
  elsif tg_table_name = 'esign_signing_tokens' and (st not in ('sent','viewed') or env is null) then
    raise exception 'esign_signing_tokens: tokens are issued only for adopted envelopes (sent/viewed)';
  end if;
  return new;
end $$;
create trigger esign_review_notes_insert_trg before insert on esign_review_notes
  for each row execute function esign_child_insert_guard();
create trigger esign_create_lookups_insert_trg before insert on esign_create_lookups
  for each row execute function esign_child_insert_guard();
create trigger esign_signing_tokens_insert_trg before insert on esign_signing_tokens
  for each row execute function esign_child_insert_guard();

-- Tokens: only revoked_at may change, once; deleted only with the organisation.
create or replace function esign_signing_tokens_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'DELETE' then
    if exists (select 1 from organizations where id = old.org_id) then
      raise exception 'esign_signing_tokens: deleted only with its organisation (revoke instead)';
    end if;
    return old;
  end if;
  if (to_jsonb(new) - 'revoked_at') is distinct from (to_jsonb(old) - 'revoked_at')
     or old.revoked_at is not null or new.revoked_at is null then
    raise exception 'esign_signing_tokens: only revocation (once) is allowed';
  end if;
  return new;
end $$;
create trigger esign_signing_tokens_guard_trg before update or delete on esign_signing_tokens
  for each row execute function esign_signing_tokens_guard();

-- Evidence starts the retention hold: the first signed PDF or audit log for a request.
create or replace function esign_documents_start_hold() returns trigger
language plpgsql security definer set search_path = public as $$
declare mode text; days integer; until timestamptz;
begin
  if new.kind not in ('signed_pdf','audit_log') then return new; end if;
  select provider_mode into mode from esign_requests where id = new.request_id;
  if not exists (select 1 from esign_retention_policy where id) then
    raise exception 'esign_documents: the retention policy row is missing';
  end if;
  if mode = 'test' then
    select now() + make_interval(days => test_mode_days) into until from esign_retention_policy where id;
  else
    select live_mode_days into days from esign_retention_policy where id;
    until := case when days is null then 'infinity'::timestamptz else now() + make_interval(days => days) end;
  end if;
  -- A later evidence object restarts a released hold on purpose: new evidence is retained again.
  update esign_requests
     set evidence_retain_until = greatest(coalesce(evidence_retain_until, '-infinity'::timestamptz), until)
   where id = new.request_id;
  return new;
end $$;
create trigger esign_documents_start_hold_trg after insert on esign_documents
  for each row execute function esign_documents_start_hold();

-- updated_at on settings
create or replace function esign_touch_updated_at() returns trigger
language plpgsql set search_path = public as $$
begin new.updated_at := now(); return new; end $$;
create trigger esign_org_settings_touch_trg before update on esign_org_settings
  for each row execute function esign_touch_updated_at();
create trigger esign_retention_policy_touch_trg before update on esign_retention_policy
  for each row execute function esign_touch_updated_at();

-- ── Service-role functions ──────────────────────────────────────────────────────────────────────

create or replace function esign_org_retention_blockers(p_org_id uuid)
returns table (request_id uuid, evidence_retain_until timestamptz, legal_hold boolean)
language sql stable security definer set search_path = public as $$
  select r.id, r.evidence_retain_until, r.legal_hold
    from esign_requests r
   where r.org_id = p_org_id
     and (r.legal_hold or coalesce(r.evidence_retain_until > now(), false))
   order by r.evidence_retain_until desc nulls last;
$$;

create or replace function esign_release_hold(p_request_id uuid, p_reason text, p_actor_id uuid,
                                              p_new_retain_until timestamptz default null)
returns void language plpgsql security definer set search_path = public as $$
declare r esign_requests;
begin
  if p_reason is null or length(btrim(p_reason)) < 3 then raise exception 'esign_release_hold: a reason is required'; end if;
  if p_actor_id is null then raise exception 'esign_release_hold: an actor is required'; end if;
  select * into r from esign_requests where id = p_request_id for update;
  if not found then raise exception 'esign_release_hold: no such request'; end if;
  if r.evidence_retain_until is null then raise exception 'esign_release_hold: request has no retention hold'; end if;
  if p_new_retain_until is not null and p_new_retain_until >= r.evidence_retain_until then
    raise exception 'esign_release_hold: the new date must be earlier than the current hold';
  end if;
  perform set_config('esign.hold_admin', p_request_id::text, true);
  update esign_requests set evidence_retain_until = p_new_retain_until where id = p_request_id;
  perform set_config('esign.hold_admin', '', true);
  insert into esign_hold_events (org_id, request_id, action, reason, actor_id, previous_retain_until, new_retain_until)
  values (r.org_id, r.id, 'release', btrim(p_reason), p_actor_id, r.evidence_retain_until, p_new_retain_until);
end $$;

create or replace function esign_set_legal_hold(p_request_id uuid, p_on boolean, p_reason text, p_actor_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare r esign_requests;
begin
  if p_on is null then raise exception 'esign_set_legal_hold: p_on is required'; end if;
  if p_reason is null or length(btrim(p_reason)) < 3 then raise exception 'esign_set_legal_hold: a reason is required'; end if;
  if p_actor_id is null then raise exception 'esign_set_legal_hold: an actor is required'; end if;
  select * into r from esign_requests where id = p_request_id for update;
  if not found then raise exception 'esign_set_legal_hold: no such request'; end if;
  if r.legal_hold = p_on then return; end if;
  perform set_config('esign.hold_admin', p_request_id::text, true);
  update esign_requests set legal_hold = p_on where id = p_request_id;
  perform set_config('esign.hold_admin', '', true);
  insert into esign_hold_events (org_id, request_id, action, reason, actor_id, previous_retain_until, new_retain_until)
  values (r.org_id, r.id, case when p_on then 'legal_hold_on' else 'legal_hold_off' end, btrim(p_reason), p_actor_id,
          r.evidence_retain_until, r.evidence_retain_until);
end $$;

-- Atomic per-window counter. Returns true while hits (after this one) <= p_max.
create or replace function esign_rate_limit_hit(p_scope text, p_subject_hash text, p_window_seconds integer, p_max integer)
returns boolean language plpgsql security definer set search_path = public as $$
declare ws timestamptz; n integer;
begin
  if p_window_seconds < 1 or p_window_seconds > 86400 or p_max < 1 then raise exception 'esign_rate_limit_hit: bad limits'; end if;
  ws := to_timestamp(floor(extract(epoch from now()) / p_window_seconds) * p_window_seconds);
  insert into esign_rate_limits as l (scope, subject_hash, window_start, hits, expires_at)
  values (p_scope, p_subject_hash, ws, 1, ws + make_interval(secs => p_window_seconds))
  on conflict (scope, subject_hash, window_start) do update set hits = l.hits + 1
  returning hits into n;
  return n <= p_max;
end $$;

-- Single-holder lease taken by compare-and-set.
create or replace function esign_take_reconcile_lease(p_holder text, p_ttl_seconds integer)
returns boolean language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  if p_ttl_seconds < 1 or p_ttl_seconds > 900 then raise exception 'esign_take_reconcile_lease: ttl out of range'; end if;
  if p_holder is null or length(btrim(p_holder)) = 0 then raise exception 'esign_take_reconcile_lease: a holder is required'; end if;
  update esign_reconcile_lease
     set holder = p_holder, expires_at = now() + make_interval(secs => p_ttl_seconds)
   where id and (holder is null or expires_at is null or expires_at <= now() or holder = p_holder);
  get diagnostics n = row_count;
  return n = 1;
end $$;

create or replace function esign_release_reconcile_lease(p_holder text)
returns void language sql security definer set search_path = public as $$
  update esign_reconcile_lease set holder = null, expires_at = null where id and holder = p_holder;
$$;

-- Global bounded clean-up of expired nonces and counters (called by resolve, reconcile route and runs).
create or replace function esign_cleanup_expired(p_limit integer default 500)
returns integer language plpgsql security definer set search_path = public as $$
declare total integer := 0; n integer; lim integer := least(greatest(coalesce(p_limit, 500), 1), 5000);
begin
  delete from esign_internal_nonces where ctid in (select ctid from esign_internal_nonces where expires_at < now() limit lim);
  get diagnostics n = row_count; total := total + n;
  delete from esign_reconcile_nonces where ctid in (select ctid from esign_reconcile_nonces where expires_at < now() limit lim);
  get diagnostics n = row_count; total := total + n;
  delete from esign_rate_limits where ctid in (select ctid from esign_rate_limits where expires_at < now() limit lim);
  get diagnostics n = row_count; total := total + n;
  update esign_reconcile_lease set holder = null, expires_at = null where id and expires_at < now();
  return total;
end $$;

-- Objects in the private bucket whose request row no longer exists (left by a failed best-effort
-- removal after an organisation deletion). The server removes them through the storage API.
create or replace function esign_orphan_storage_objects(p_limit integer default 200)
returns table (object_name text) language sql stable security definer set search_path = public, storage as $$
  select o.name
    from storage.objects o
   where o.bucket_id = 'esign-documents'
     and not exists (
       select 1 from public.esign_requests r
        where r.org_id::text = split_part(o.name, '/', 1)
          and r.id::text = split_part(o.name, '/', 2))
   order by o.created_at
   limit least(greatest(coalesce(p_limit, 200), 1), 1000);
$$;

-- ── Private bucket (no anon/authenticated policies at all; the server serves downloads) ─────────

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('esign-documents', 'esign-documents', false, 20971520, array['application/pdf'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit,
                               allowed_mime_types = excluded.allowed_mime_types;

-- Retained evidence FILES are protected like their rows (independent review S2): while a request's
-- hold is active, its objects in the private bucket can be neither removed nor replaced or moved
-- (an upsert changes version/metadata). Applies to the Storage API, which deletes through SQL.
create or replace function esign_storage_hold_guard() returns trigger
language plpgsql security definer set search_path = public as $$
declare rid uuid; nm text := coalesce(old.name, '');
begin
  if old.bucket_id <> 'esign-documents' then return case when tg_op = 'DELETE' then old else new end; end if;
  begin rid := split_part(nm, '/', 2)::uuid; exception when others then rid := null; end;
  if rid is not null and esign_request_is_held(rid) then
    if tg_op = 'DELETE' then
      raise exception 'esign-documents: % is retained evidence (hold active) and cannot be removed', nm using errcode = 'P0001';
    end if;
    if (new.bucket_id, new.name, new.version, new.metadata) is distinct from (old.bucket_id, old.name, old.version, old.metadata) then
      raise exception 'esign-documents: % is retained evidence (hold active) and cannot be replaced or moved', nm using errcode = 'P0001';
    end if;
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end $$;
create trigger esign_storage_hold_trg before update or delete on storage.objects
  for each row execute function esign_storage_hold_guard();

-- ── Privileges and RLS ──────────────────────────────────────────────────────────────────────────

alter table esign_org_settings enable row level security;
alter table esign_retention_policy enable row level security;
alter table esign_requests enable row level security;
alter table esign_documents enable row level security;
alter table esign_review_notes enable row level security;
alter table esign_create_lookups enable row level security;
alter table esign_signing_tokens enable row level security;
alter table esign_webhook_events enable row level security;
alter table esign_hold_events enable row level security;
alter table esign_internal_nonces enable row level security;
alter table esign_reconcile_nonces enable row level security;
alter table esign_rate_limits enable row level security;
alter table esign_reconcile_lease enable row level security;


do $$
declare t text;
begin
  foreach t in array array['esign_org_settings','esign_retention_policy','esign_requests','esign_documents',
                           'esign_review_notes','esign_create_lookups','esign_signing_tokens','esign_webhook_events',
                           'esign_hold_events','esign_internal_nonces','esign_reconcile_nonces','esign_rate_limits',
                           'esign_reconcile_lease'] loop
    execute format('revoke all on table %I from public, anon, authenticated', t);
    execute format('grant select, insert, update, delete on table %I to service_role', t);
    -- TRUNCATE would skip the row triggers that enforce holds and insert-only rules.
    execute format('revoke truncate, trigger, references on table %I from service_role', t);
  end loop;
  -- The policy row is a singleton: it may be updated, never removed or duplicated.
  revoke insert, delete on table esign_retention_policy from service_role;
  -- Hold audit rows are written only by esign_release_hold / esign_set_legal_hold (security definer).
  revoke insert, update, delete on table esign_hold_events from service_role;
  -- Org OWNERS/ADMINS of an org that has opted in may read its request-level rows (no
  -- infrastructure, token or event tables). Independent review S3: plain members, and any reader
  -- while the org's opt-in is off, see nothing (commercial snapshots, recipients, evidence).
  foreach t in array array['esign_requests','esign_documents','esign_review_notes'] loop
    execute format('grant select on table %I to authenticated', t);
    execute format('create policy %I on %I for select to authenticated using (is_org_admin(org_id) and exists '
                   '(select 1 from esign_org_settings s where s.org_id = %I.org_id and s.enabled))', t || '_admin_read', t, t);
  end loop;
  grant select on table esign_org_settings to authenticated;
  create policy esign_org_settings_admin_read on esign_org_settings for select to authenticated using (is_org_admin(org_id));
end $$;

do $$
declare f text;
begin
  foreach f in array array[
    'esign_org_retention_blockers(uuid)',
    'esign_release_hold(uuid, text, uuid, timestamptz)',
    'esign_set_legal_hold(uuid, boolean, text, uuid)',
    'esign_rate_limit_hit(text, text, integer, integer)',
    'esign_take_reconcile_lease(text, integer)',
    'esign_release_reconcile_lease(text)',
    'esign_cleanup_expired(integer)',
    'esign_orphan_storage_objects(integer)'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
  -- Trigger and helper functions are not API surface.
  foreach f in array array[
    'esign_requests_guard()', 'esign_requests_delete_guard()', 'esign_insert_only_guard()',
    'esign_child_insert_guard()', 'esign_signing_tokens_guard()', 'esign_documents_start_hold()',
    'esign_touch_updated_at()', 'esign_request_is_held(uuid)', 'esign_storage_hold_guard()',
    'esign_is_terminal(text)', 'esign_transition_allowed(text, text)'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
