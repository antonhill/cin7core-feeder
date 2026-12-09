-- 0145: tag each queued email with the environment that queued it, so one environment cannot send another's queue.
-- Tracked in the repository; NOT APPLIED ANYWHERE. Applying it to any hosted database needs explicit owner approval.
-- Depends on 0110 only (and newquip_quote_sends from 0117 when present). Adds a NULLABLE column: existing rows stay untagged (NULL) and are NOT changed.
-- The application treats an untagged row as unproven: an unrestricted Production deployment will not send it. Clearing or re-tagging old rows is a separate,
-- owner-approved data step (see docs/newquip-rc2-release-review.md); nothing here updates a row.
-- Deploy order: the application works with or without this column (it retries an insert without the tag if the column is missing).
-- approval_enqueue is 0110's function with ONE addition: it stores the origin_env key of each notification spec. The function keeps its existing grants.

alter table approval_notifications add column if not exists origin_env text check (origin_env is null or origin_env in ('production', 'preview', 'uat', 'development'));
do $$ begin
  if to_regclass('public.newquip_quote_sends') is not null then
    execute 'alter table newquip_quote_sends add column if not exists origin_env text check (origin_env is null or origin_env in (''production'', ''preview'', ''uat'', ''development''))';
  end if;
end $$;

-- A row's tag is write-once: it can be set when empty, never changed afterwards (the delivery columns remain the only ones that move).
create or replace function approval_notifications_origin_guard() returns trigger language plpgsql set search_path = public as $$
begin
  if old.origin_env is not null and new.origin_env is distinct from old.origin_env then
    raise exception 'approval_notifications %: the environment tag cannot be changed', old.id;
  end if;
  return new;
end;
$$;
drop trigger if exists approval_notifications_origin_guard_trg on approval_notifications;
create trigger approval_notifications_origin_guard_trg before update on approval_notifications for each row execute function approval_notifications_origin_guard();

create or replace function approval_enqueue(p_org uuid, p_request uuid, p_event uuid, p_notifications jsonb) returns void language plpgsql set search_path = public as $$
declare n jsonb;
begin
  for n in select * from jsonb_array_elements(coalesce(p_notifications, '[]'::jsonb)) loop
    insert into approval_notifications (org_id, request_id, event_id, kind, recipient_email, channel, subject, body, dedupe_key, status, sent_at, origin_env)
      values (p_org, p_request, p_event, n->>'kind', lower(n->>'recipient'), 'IN_APP', n->>'subject', n->>'body', (n->>'kind') || ':' || p_request || ':' || lower(n->>'recipient') || ':IN_APP', 'SENT', clock_timestamp(), nullif(n->>'origin_env', ''))
      on conflict (dedupe_key) do nothing;
    insert into approval_notifications (org_id, request_id, event_id, kind, recipient_email, channel, subject, body, dedupe_key, origin_env)
      values (p_org, p_request, p_event, n->>'kind', lower(n->>'recipient'), 'EMAIL', n->>'subject', n->>'body', (n->>'kind') || ':' || p_request || ':' || lower(n->>'recipient') || ':EMAIL', nullif(n->>'origin_env', ''))
      on conflict (dedupe_key) do nothing;
  end loop;
end;
$$;
