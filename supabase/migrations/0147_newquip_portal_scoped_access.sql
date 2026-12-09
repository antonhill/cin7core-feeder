-- 0147: scoped, token-verified database access for the public customer portal.
-- Tracked in the repository; NOT APPLIED ANYWHERE. Applying it to any hosted database needs explicit owner approval, and the portal does not use it until its deployment is
-- switched over (NEWQUIP_PORTAL_DB_MODE=rpc, a separate owner-approved configuration change). Until then the portal behaves exactly as before.
-- Depends on 0117 (response links, responses, reviews, evidence), 0110 (approval_notifications) and 0145 (origin_env on approval_notifications); standalone otherwise.
--
-- Why: the portal used the service-role key, which can read and write every table in every organisation. These three functions are the ONLY database operations the portal needs. Each:
--   * is SECURITY DEFINER with a fixed search_path, executable by anon and service_role only (PUBLIC revoked);
--   * authenticates by the SHA-256 of the emailed secret (the same value the link row stores) and answers "no such link" for any mismatch, so it reveals nothing about other links;
--   * is scoped by that link to ONE organisation and ONE quotation: nothing a caller passes can select another organisation, quotation or document;
--   * returns or writes only the columns listed here (no internal costs, no staff emails other than the sender's own address already on the link, no tokens).
-- The business rules (state, revision, expiry, who may respond) stay in application code, which is unchanged; SQL only authenticates, scopes and enforces the invariants below.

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

-- Records ONE customer response for the link's own quotation and document, with its audit entry and in-app/outbox notifications, atomically.
-- Invariants enforced here whatever the caller sends: org, quotation and document come from the link; origin is CUSTOMER_LINK; the response must be one the link allows;
-- the link must be unrevoked, unexpired, under its attempt cap and belong to the environment the portal says it serves; notification kinds must start CUSTOMER_.
create or replace function portal_record_response(p_link_id uuid, p_secret_hash text, p_env text, p_response jsonb, p_activity jsonb, p_notifications jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare l newquip_response_links; new_row newquip_quote_responses; n jsonb; v_channel text; v_request uuid;
begin
  select * into l from newquip_response_links where id = p_link_id for update;
  if not found or l.token_hash is distinct from p_secret_hash then raise exception 'portal: invalid link' using errcode = 'P0001'; end if;
  if l.environment is distinct from p_env then raise exception 'portal: invalid link' using errcode = 'P0001'; end if;
  if l.revoked_at is not null or l.expires_at <= clock_timestamp() or l.attempts >= 25 then raise exception 'portal: link not usable' using errcode = 'P0001'; end if;
  if not ((p_response->>'response') = any (l.allowed_actions)) then raise exception 'portal: response not allowed for this link' using errcode = 'P0001'; end if;
  if (p_response->>'document_id')::uuid is distinct from l.document_id then raise exception 'portal: wrong document' using errcode = 'P0001'; end if;

  insert into newquip_quote_responses (id, org_id, quote_id, document_id, response, contact_name, responded_on, evidence_ref, note, recorded_by_email, recorded_by_owner_email,
      origin, link_id, contact_email, contact_source, contact_company, authority_confirmed, document_hash, origin_hint)
    values (coalesce(nullif(p_response->>'id', '')::uuid, gen_random_uuid()), l.org_id, l.quote_id, l.document_id, p_response->>'response', p_response->>'contact_name', (p_response->>'responded_on')::date, p_response->>'evidence_ref', p_response->>'note',
      p_response->>'recorded_by_email', null, 'CUSTOMER_LINK', l.id, p_response->>'contact_email', 'CUSTOMER_PROVIDED', p_response->>'contact_company',
      coalesce((p_response->>'authority_confirmed')::boolean, false), p_response->>'document_hash', p_response->>'origin_hint')
    returning * into new_row;

  insert into activity_log (org_id, instance_id, actor_user_id, actor_email, action, summary, detail)
    values (l.org_id, null, null, left(coalesce(p_activity->>'actor_email', 'Customer response link'), 200), 'newquip.customer_link_' || lower(new_row.response),
      left(coalesce(p_activity->>'summary', 'A customer responded through the emailed link'), 500), p_activity->'detail');

  -- Notifications must never undo a recorded response (the application treated them as best effort, too).
  begin
    select id into v_request from approval_requests where org_id = l.org_id and doc_type = 'QUOTE' and doc_id = l.quote_id order by revision desc limit 1;
    for n in select * from jsonb_array_elements(coalesce(p_notifications, '[]'::jsonb)) loop
      v_channel := n->>'channel';
      if v_channel not in ('IN_APP', 'EMAIL') or (n->>'kind') not like 'CUSTOMER\_%' then continue; end if;
      insert into approval_notifications (org_id, request_id, quote_id, kind, recipient_email, channel, subject, body, dedupe_key, status, sent_at, origin_env)
        values (l.org_id, v_request, l.quote_id, n->>'kind', lower(n->>'recipient'), v_channel, n->>'subject', n->>'body', n->>'dedupe_key',
                case when v_channel = 'IN_APP' then 'SENT' else 'PENDING' end, case when v_channel = 'IN_APP' then clock_timestamp() end, nullif(n->>'origin_env', ''))
        on conflict (dedupe_key) do nothing;
    end loop;
  exception when others then null;
  end;
  return to_jsonb(new_row);
end;
$$;

revoke all on function portal_link_bundle(uuid, text) from public;
revoke all on function portal_note_failed_attempt(uuid, text) from public;
revoke all on function portal_record_response(uuid, text, text, jsonb, jsonb, jsonb) from public;
grant execute on function portal_link_bundle(uuid, text) to anon, service_role;
grant execute on function portal_note_failed_attempt(uuid, text) to anon, service_role;
grant execute on function portal_record_response(uuid, text, text, jsonb, jsonb, jsonb) to anon, service_role;
