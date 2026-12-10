-- 0147: scoped, token-verified database access for the public customer portal.
-- Tracked in the repository; NOT APPLIED ANYWHERE. Applying it to any hosted database needs explicit owner approval, and the portal does not use it until its deployment is
-- switched over (NEWQUIP_PORTAL_DB_MODE=rpc, a separate owner-approved configuration change). Until then the portal behaves exactly as before.
-- Depends on 0117 (response links, responses, reviews, evidence), 0110 (approval_notifications) and 0145 (origin_env on approval_notifications); standalone otherwise.
--
-- ORDER: apply in numeric order. 0141 revokes anon EXECUTE on every function that exists when it runs, so if 0141 is applied AFTER 0147/0148 the portal functions stop working (they fail closed, never open).
--
-- Why: the portal used the service-role key, which can read and write every table in every organisation. These three functions are the ONLY database operations the portal needs. Each:
--   * is SECURITY DEFINER with a fixed search_path, executable by anon and service_role only (PUBLIC revoked);
--   * authenticates by the SHA-256 of the emailed secret (the same value the link row stores) and answers "no such link" for any mismatch, so it reveals nothing about other links;
--   * is scoped by that link to ONE organisation and ONE quotation: nothing a caller passes can select another organisation, quotation or document;
--   * returns or writes only the columns listed here (no internal costs, no staff emails other than the sender's own address already on the link, no tokens).
-- portal_record_response ALSO enforces the business rules itself (quotation still approved at the link's revision and baseline, current document, validity, no existing acceptance, contact details) and
-- builds recipients, audit text, kind, dedupe key and environment tag in SQL, because it is the public boundary: a caller who skips the application gets no extra power.

create or replace function portal_link_bundle(p_link_id uuid, p_secret_hash text) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare l newquip_response_links;
begin
  select * into l from newquip_response_links where id = p_link_id;
  if not found or l.token_hash is distinct from p_secret_hash then return null; end if;
  return jsonb_build_object(
    'link', to_jsonb(l) - 'token_hash',
    'quote', (select jsonb_build_object('id', q.id, 'state', q.state, 'baseline_hash', q.baseline_hash, 'revision', q.revision, 'created_by_email', q.created_by_email, 'handoff_by_email', q.handoff_by_email)
              from newquip_quotes q where q.org_id = l.org_id and q.id = l.quote_id),
    'docs', coalesce((select jsonb_agg(jsonb_build_object('id', d.id, 'org_id', d.org_id, 'quote_id', d.quote_id, 'quote_ref', d.quote_ref, 'revision', d.revision, 'baseline_hash', d.baseline_hash,
                       'content_hash', d.content_hash, 'storage_path', d.storage_path, 'content', d.content) order by d.version desc)
              from newquip_quote_documents d where d.org_id = l.org_id and d.quote_id = l.quote_id), '[]'::jsonb),
    'responses', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'document_id', r.document_id, 'response', r.response, 'origin', r.origin, 'link_id', r.link_id, 'contact_source', r.contact_source))
              from newquip_quote_responses r where r.org_id = l.org_id and r.quote_id = l.quote_id), '[]'::jsonb),
    'reviews', coalesce((select jsonb_agg(jsonb_build_object('response_id', v.response_id, 'decision', v.decision))
              from newquip_response_reviews v where v.org_id = l.org_id and v.quote_id = l.quote_id), '[]'::jsonb),
    'evidence', coalesce((select jsonb_agg(e.response_id) from newquip_response_evidence e where e.org_id = l.org_id and e.quote_id = l.quote_id), '[]'::jsonb),
    'profile', (select p.profile from newquip_company_profiles p where p.org_id = l.org_id order by p.version desc limit 1)
  );
end;
$$;

-- A failed submission is counted against the link, and only for a caller who holds its valid secret (a stranger who knows only the id cannot lock the real customer out).
create or replace function portal_note_failed_attempt(p_link_id uuid, p_secret_hash text) returns void
language sql security definer set search_path = public, pg_temp as $$
  update newquip_response_links set attempts = attempts + 1 where id = p_link_id and token_hash = p_secret_hash and attempts < 1000;
$$;

-- Records ONE customer response for the link's own quotation and document, with its audit entry and staff notifications, atomically.
-- Everything that decides WHO is told, WHAT the audit says and WHETHER the response is allowed is computed here, not taken from the caller:
--   * org, quotation, document, origin, link and environment come from the link; the response must be one the link allows;
--   * the quotation must still be approved at the link's revision and baseline, the link's document must be the current one with the link's hash,
--     the link must be unrevoked, unexpired, under its attempt cap and unused, and an ACCEPTANCE is refused when the quotation is already accepted, an acceptance (of any response kind) is
--     waiting for verification, or, for an ACCEPTED response, the validity date (with any Manager extension) has passed;
--   * recipients are only the staff on the quotation (creator, hand-off Rep) and the link's issuer; the notification kind is one of three fixed events (ACCEPTED_PENDING, DECLINED, CHANGES_REQUESTED); the dedupe key,
--     environment tag and audit entry are built here. The caller supplies only the event name and the human-readable subject and body (capped).
create or replace function portal_record_response(p_link_id uuid, p_secret_hash text, p_env text, p_response jsonb, p_notification jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  l newquip_response_links; q newquip_quotes; d newquip_quote_documents; new_row newquip_quote_responses; v_request uuid; v_event text; v_rec text; v_channel text;
  v_printed text; v_until text; v_profile jsonb; v_today text := to_char((clock_timestamp() at time zone 'Africa/Johannesburg')::date, 'YYYY-MM-DD');
  v_name text := left(btrim(coalesce(p_response->>'contact_name', '')), 120); v_company text := left(btrim(coalesce(p_response->>'contact_company', '')), 160);
  v_email text := left(lower(btrim(coalesce(p_response->>'contact_email', ''))), 254); v_note text := left(coalesce(p_response->>'note', ''), 6000);
begin
  select * into l from newquip_response_links where id = p_link_id for update;
  if not found or l.token_hash is distinct from p_secret_hash then raise exception 'portal: invalid link' using errcode = 'P0001'; end if;
  if l.environment is distinct from p_env then raise exception 'portal: invalid link' using errcode = 'P0001'; end if;
  if l.revoked_at is not null or l.expires_at <= clock_timestamp() or l.attempts >= 25 then raise exception 'portal: link not usable' using errcode = 'P0001'; end if;
  if p_response->>'response' is null or not ((p_response->>'response') = any (l.allowed_actions)) then raise exception 'portal: response not allowed for this link' using errcode = 'P0001'; end if;
  if (p_response->>'document_id')::uuid is distinct from l.document_id then raise exception 'portal: wrong document' using errcode = 'P0001'; end if;
  if length(v_name) < 2 or length(v_company) < 2 or v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'portal: invalid contact details' using errcode = 'P0001'; end if;

  -- the quotation and document must still be the ones the link was issued for
  select * into q from newquip_quotes where org_id = l.org_id and id = l.quote_id;
  if not found or q.state <> 'MANAGER_APPROVED_FINAL' or q.baseline_hash is distinct from l.baseline_hash or q.revision is distinct from l.revision then raise exception 'portal: quotation superseded' using errcode = 'P0001'; end if;
  -- current document = the newest one (a UAT test document's own flow) or the latest REAL one (a test document never supersedes it): the application's isCurrentDocument
  select * into d from newquip_quote_documents x where x.org_id = l.org_id and x.quote_id = l.quote_id and x.id = l.document_id
    and (x.id = (select n.id from newquip_quote_documents n where n.org_id = l.org_id and n.quote_id = l.quote_id order by n.version desc limit 1)
      or x.id = (select n.id from newquip_quote_documents n where n.org_id = l.org_id and n.quote_id = l.quote_id order by (coalesce(n.content->>'testOnly', 'false') = 'true'), n.version desc limit 1));
  if not found or d.id <> l.document_id or d.content_hash <> l.document_hash or d.revision <> l.revision or d.baseline_hash <> l.baseline_hash then raise exception 'portal: quotation superseded' using errcode = 'P0001'; end if;
  if exists (select 1 from newquip_quote_responses r where r.link_id = l.id) then raise exception 'portal: link already used' using errcode = '23505'; end if;

  if exists (select 1 from newquip_quote_responses r where r.org_id = l.org_id and r.quote_id = l.quote_id and r.response = 'ACCEPTED' and (
          (coalesce(r.origin, 'STAFF') = 'STAFF' and (r.contact_source is null or exists (select 1 from newquip_response_evidence e where e.response_id = r.id)))
       or (r.origin = 'CUSTOMER_LINK' and exists (select 1 from newquip_response_reviews v where v.response_id = r.id and v.decision = 'VERIFIED')))) then
    raise exception 'portal: already accepted' using errcode = 'P0001';
  end if;
  if exists (select 1 from newquip_quote_responses r where r.org_id = l.org_id and r.quote_id = l.quote_id and r.document_id = d.id and r.response = 'ACCEPTED' and r.origin = 'CUSTOMER_LINK'
        and not exists (select 1 from newquip_response_reviews v where v.response_id = r.id)) then
    raise exception 'portal: acceptance pending' using errcode = 'P0001';
  end if;
  if p_response->>'response' = 'ACCEPTED' then
    select profile into v_profile from newquip_company_profiles where org_id = l.org_id order by version desc limit 1;
    v_printed := d.content->'quote'->>'validUntil';
    select max(x->>'until') into v_until from jsonb_array_elements(case when jsonb_typeof(v_profile->'validityExtensions') = 'array' then v_profile->'validityExtensions' else '[]'::jsonb end) x where x->>'documentId' = d.id::text and (x->>'until') ~ '^\d{4}-\d{2}-\d{2}$';
    if v_printed is not null and v_today > greatest(v_printed, coalesce(v_until, v_printed)) then raise exception 'portal: quotation expired' using errcode = 'P0001'; end if;
  end if;

  insert into newquip_quote_responses (id, org_id, quote_id, document_id, response, contact_name, responded_on, evidence_ref, note, recorded_by_email, recorded_by_owner_email,
      origin, link_id, contact_email, contact_source, contact_company, authority_confirmed, document_hash, origin_hint)
    values (coalesce(nullif(p_response->>'id', '')::uuid, gen_random_uuid()), l.org_id, l.quote_id, l.document_id, p_response->>'response', v_name, v_today::date, 'Customer response link', v_note,
      v_email, null, 'CUSTOMER_LINK', l.id, v_email, 'CUSTOMER_PROVIDED', v_company,
      (p_response->>'response' = 'ACCEPTED' and coalesce((p_response->>'authority_confirmed')::boolean, false)), d.content_hash, left(coalesce(p_response->>'origin_hint', ''), 40))
    returning * into new_row;

  insert into activity_log (org_id, instance_id, actor_user_id, actor_email, action, summary, detail)
    values (l.org_id, null, null, 'Customer response link (' || v_email || ')', 'newquip.customer_link_' || lower(new_row.response),
      'A customer responded through the emailed link: ' || new_row.response || ' (recorded for internal verification; no project or Cin7 Sale is created)',
      jsonb_build_object('quoteId', l.quote_id, 'responseId', new_row.id, 'linkId', l.id, 'documentId', d.id, 'documentHash', d.content_hash, 'revision', d.revision,
        'origin', 'CUSTOMER_LINK', 'tokenValidation', 'VALID', 'environment', l.environment, 'linkExpiresAt', l.expires_at));

  -- Notifications must never undo a recorded response (the application treated them as best effort, too); a failure is reported, not silent.
  v_event := p_notification->>'event';
  if v_event in ('ACCEPTED_PENDING', 'DECLINED', 'CHANGES_REQUESTED') then
    begin
      select id into v_request from approval_requests where org_id = l.org_id and doc_type = 'QUOTE' and doc_id = l.quote_id order by revision desc limit 1;
      for v_rec in select distinct lower(btrim(e)) from unnest(array[l.created_by_email, q.handoff_by_email, q.created_by_email]) e where e is not null and position('@' in e) > 1 loop
        foreach v_channel in array array['IN_APP', 'EMAIL'] loop
          insert into approval_notifications (org_id, request_id, quote_id, kind, recipient_email, channel, subject, body, dedupe_key, status, sent_at, origin_env)
            values (l.org_id, v_request, l.quote_id, 'CUSTOMER_' || v_event, v_rec, v_channel, left(coalesce(p_notification->>'subject', 'NewQuip customer response'), 300), left(coalesce(p_notification->>'body', ''), 4000),
                    'CUSTOMER_' || v_event || ':' || coalesce(v_request::text, l.quote_id::text) || ':' || v_rec || ':' || v_channel || ':' || new_row.id::text,
                    case when v_channel = 'IN_APP' then 'SENT' else 'PENDING' end, case when v_channel = 'IN_APP' then clock_timestamp() end, l.environment)
            on conflict (dedupe_key) do nothing;
        end loop;
      end loop;
    exception when others then
      raise warning 'portal_record_response: notifications for response % were not queued: %', new_row.id, sqlerrm;
    end;
  end if;
  return to_jsonb(new_row);
end;
$$;

revoke all on function portal_link_bundle(uuid, text) from public;
revoke all on function portal_note_failed_attempt(uuid, text) from public;
revoke all on function portal_record_response(uuid, text, text, jsonb, jsonb) from public;
grant execute on function portal_link_bundle(uuid, text) to anon, service_role;
grant execute on function portal_note_failed_attempt(uuid, text) to anon, service_role;
grant execute on function portal_record_response(uuid, text, text, jsonb, jsonb) to anon, service_role;
