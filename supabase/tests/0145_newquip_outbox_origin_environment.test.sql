-- Transactional test for migration 0145 (outbox origin tag). BEGIN/ROLLBACK: leaves no rows.
begin;
do $$ declare o uuid; r uuid := gen_random_uuid(); e uuid := gen_random_uuid(); n int; t text; begin
  insert into organizations (name) values ('outbox-origin-test') returning id into o;
  insert into approval_requests (id, org_id, doc_type, doc_id, doc_ref, revision, digest, amount_cents, prepared_by_email) values (r, o, 'CLAIM', gen_random_uuid(), 'C1', 1, repeat('a', 64), 1, 'a@x.test');
  insert into approval_events (id, org_id, request_id, doc_type, doc_id, doc_ref, revision, action, actor_email, digest) select e, o, r, 'CLAIM', doc_id, 'C1', 1, 'SUBMITTED', 'a@x.test', repeat('a', 64) from approval_requests where id = r;
  perform approval_enqueue(o, r, e, '[{"kind":"SUBMITTED","recipient":"M@x.test","subject":"s","body":"b","origin_env":"preview"},{"kind":"OTHER","recipient":"n@x.test","subject":"s","body":"b"}]'::jsonb);
  select count(*) into n from approval_notifications where org_id = o and kind = 'SUBMITTED' and origin_env = 'preview'; if n <> 2 then raise exception 'tagged rows: expected 2 (in-app + email), got %', n; end if;
  select count(*) into n from approval_notifications where org_id = o and kind = 'OTHER' and origin_env is null; if n <> 2 then raise exception 'untagged rows must stay untagged (got %)', n; end if;
  -- the tag is write-once
  begin update approval_notifications set origin_env = 'production' where org_id = o and kind = 'SUBMITTED' and channel = 'EMAIL'; raise exception 'tag change was allowed';
  exception when raise_exception then if sqlerrm like 'tag change was allowed' then raise; end if; end;
  -- an untagged row may be tagged once (empty -> value), then it is final
  update approval_notifications set origin_env = 'development' where org_id = o and kind = 'OTHER' and channel = 'EMAIL';
  begin update approval_notifications set origin_env = 'production' where org_id = o and kind = 'OTHER' and channel = 'EMAIL'; raise exception 'second tag change was allowed';
  exception when raise_exception then if sqlerrm like 'second tag change was allowed' then raise; end if; end;
  -- delivery columns still move
  update approval_notifications set status = 'SENT', sent_at = now() where org_id = o and kind = 'SUBMITTED' and channel = 'EMAIL';
  select status into t from approval_notifications where org_id = o and kind = 'SUBMITTED' and channel = 'EMAIL'; if t <> 'SENT' then raise exception 'delivery update blocked'; end if;
end $$;
rollback;
