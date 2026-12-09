-- Transactional test for migration 0146 (single-use Production write confirmations). BEGIN/ROLLBACK: leaves no rows.
begin;
do $$
declare o uuid; c uuid; n int;
begin
  insert into organizations (name) values ('write-confirmation-test') returning id into o;
  insert into newquip_write_confirmations (org_id, instance_id, action, payload_hash, confirmed_by_email, reason, expires_at)
    values (o, gen_random_uuid(), 'quote.submit', repeat('a', 64), 'mgr@x.test', 'Approved by the owner for the pilot', clock_timestamp() + interval '10 minutes') returning id into c;
  -- a reason that is too short, a bad hash and a 31-minute lifetime are refused
  begin insert into newquip_write_confirmations (org_id, instance_id, action, payload_hash, confirmed_by_email, reason, expires_at) values (o, gen_random_uuid(), 'quote.submit', repeat('a', 64), 'mgr@x.test', 'short', clock_timestamp() + interval '1 minute'); raise exception 'short reason accepted'; exception when check_violation then null; end;
  begin insert into newquip_write_confirmations (org_id, instance_id, action, payload_hash, confirmed_by_email, reason, expires_at) values (o, gen_random_uuid(), 'quote.submit', 'xyz', 'mgr@x.test', 'a long enough reason', clock_timestamp() + interval '1 minute'); raise exception 'bad hash accepted'; exception when check_violation then null; end;
  begin insert into newquip_write_confirmations (org_id, instance_id, action, payload_hash, confirmed_by_email, reason, expires_at) values (o, gen_random_uuid(), 'quote.submit', repeat('a', 64), 'mgr@x.test', 'a long enough reason', clock_timestamp() + interval '31 minutes'); raise exception 'long life accepted'; exception when check_violation then null; end;
  -- nothing but consumption can change a row
  begin update newquip_write_confirmations set payload_hash = repeat('b', 64) where id = c; raise exception 'payload changed'; exception when raise_exception then if sqlerrm like 'payload changed' then raise; end if; end;
  -- single use: the conditional update succeeds once, then matches nothing
  update newquip_write_confirmations set consumed_at = now(), consumed_by_email = 'rep@x.test' where id = c and consumed_at is null and expires_at > now();
  get diagnostics n = row_count; if n <> 1 then raise exception 'first consumption failed'; end if;
  update newquip_write_confirmations set consumed_at = now(), consumed_by_email = 'rep@x.test' where id = c and consumed_at is null and expires_at > now();
  get diagnostics n = row_count; if n <> 0 then raise exception 'second consumption succeeded'; end if;
  -- a consumed row is final
  begin update newquip_write_confirmations set consumed_by_email = 'other@x.test' where id = c; raise exception 'consumed row changed'; exception when raise_exception then if sqlerrm like 'consumed row changed' then raise; end if; end;
  raise notice 'write confirmations: all checks passed';
end $$;
do $$ declare n int; begin
  select count(*) into n from information_schema.role_table_grants where table_name = 'newquip_write_confirmations' and grantee in ('anon', 'authenticated'); if n <> 0 then raise exception 'client roles hold % grants on the confirmations table', n; end if;
end $$;
rollback;
