-- LOCAL rehearsal database only (container supabase_db_rehearsal), after 0145 is applied. Creates throwaway rows in org "race-test" (run claim-approval-race.sh first). Never run against a hosted database.
\set ON_ERROR_STOP 1
do $$ declare o uuid; r uuid := gen_random_uuid(); e uuid := gen_random_uuid(); begin
  select id into o from organizations where name='race-test';
  insert into approval_requests (id, org_id, doc_type, doc_id, doc_ref, revision, digest, amount_cents, prepared_by_email) values (r, o, 'CLAIM', gen_random_uuid(), 'C1', 1, 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 1, 'a@x.test');
  insert into approval_events (id, org_id, request_id, doc_type, doc_id, doc_ref, revision, action, actor_email, digest) select e, o, r, 'CLAIM', doc_id, 'C1', 1, 'SUBMITTED', 'a@x.test', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' from approval_requests where id=r;
  perform approval_enqueue(o, r, e, '[{"kind":"SUBMITTED","recipient":"M@x.test","subject":"s","body":"b","origin_env":"preview"},{"kind":"OTHER","recipient":"n@x.test","subject":"s","body":"b"}]'::jsonb);
end $$;
select kind, channel, origin_env from approval_notifications order by kind, channel;
-- the tag is write-once
do $$ begin
  update approval_notifications set origin_env='production' where kind='SUBMITTED' and channel='EMAIL';
  raise exception 'tag change was allowed';
exception when others then raise notice 'refused as expected: %', sqlerrm; end $$;
-- an untagged row may still be tagged once (empty -> value)
update approval_notifications set origin_env='development' where kind='OTHER' and channel='EMAIL';
-- delivery columns still move
update approval_notifications set status='SENT', sent_at=now() where kind='SUBMITTED' and channel='EMAIL';
select 'delivery update ok';
