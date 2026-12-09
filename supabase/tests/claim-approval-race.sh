# Two-session race: two claims on one stage approved at the same moment. LOCAL rehearsal database only (container supabase_db_rehearsal); never point this at a hosted database.
# Expected with migration 0144: exactly one claim ends APPROVED and the second is refused as stale. Without 0144 both are approved.
export PATH=/opt/homebrew/bin:$PATH
P() { docker exec -i supabase_db_rehearsal psql -U postgres -d postgres -v ON_ERROR_STOP=1 -Atq "$@"; }
P <<'SQL'
delete from organizations where name='race-test';
insert into organizations (name) values ('race-test');
SQL
ORG=$(P -c "select id from organizations where name='race-test'")
P <<SQL
insert into projects (org_id, project_reference, name, customer_name, original_contract_cents) values ('$ORG','RACE-1','race','race',100000);
SQL
PRJ=$(P -c "select id from projects where project_reference='RACE-1' and org_id='$ORG'")
P <<SQL
insert into project_stages (org_id, project_id, sort_order, name, value_cents) values ('$ORG','$PRJ',1,'S1',100000);
SQL
STG=$(P -c "select id from project_stages where project_id='$PRJ'")
P -c "update projects set status='ACTIVE' where id='$PRJ'"
for n in 1 2; do
P <<SQL
insert into project_claims (org_id, project_id, claim_seq, claim_number, claim_date, tax_rate_bps, subtotal_cents, tax_cents, total_cents, snapshot_hash, baseline_hash, idempotency_key, author_email)
 values ('$ORG','$PRJ',$n,'C$n',current_date,1500,60000,9000,69000,'h$n','b','k$n','a@x.test');
insert into project_claim_lines (org_id, project_id, claim_id, stage_id, stage_name, stage_value_cents, approved_bps, earned_to_date_cents, previously_committed_cents, current_claim_cents, tax_cents)
 select '$ORG','$PRJ', id, '$STG','S1',100000,6000,60000,0,60000,9000 from project_claims where project_id='$PRJ' and claim_seq=$n;
update project_claims set status='READY_FOR_APPROVAL' where project_id='$PRJ' and claim_seq=$n;
SQL
done
echo "fixture ready: org=$ORG"
# session 1 approves claim 1 and holds its transaction open; session 2 approves claim 2 meanwhile
( P <<SQL > /tmp/race-s1.out 2>&1
begin; update project_claims set status='APPROVED', approver_email='m@x.test', approved_at=now() where project_id='$PRJ' and claim_seq=1; select pg_sleep(3); commit;
SQL
) &
sleep 1
P <<SQL > /tmp/race-s2.out 2>&1
update project_claims set status='APPROVED', approver_email='m2@x.test', approved_at=now() where project_id='$PRJ' and claim_seq=2;
SQL
wait
echo "s1: $(tr '\n' ' ' < /tmp/race-s1.out)"; echo "s2: $(tr '\n' ' ' < /tmp/race-s2.out)"
echo "approved claims: $(P -c "select count(*) from project_claims where project_id='$PRJ' and status='APPROVED'")"
