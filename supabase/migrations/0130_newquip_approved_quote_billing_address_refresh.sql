-- 0130: an APPROVED NewQuip quotation may take a refreshed customer BILLING ADDRESS from Cin7, and nothing else.
--
-- WHY: 0115 forbids any new customer snapshot once a quotation is approved. The billing address is Cin7 master data that is legitimately completed after approval, and the Issue PDF
-- is built from the latest snapshot, so an address added in Cin7 afterwards could never be recognised (NQ-Q-0018). Everything else stays immutable.
--
-- RULE (enforced here, independent of the app): for a MANAGER_APPROVED_FINAL quotation an INSERT is accepted only when the previous snapshot exists, is the SAME Cin7 customer, and the new
-- snapshot equals the previous one in every field except billingAddress and readAt. Customer, contact, confirmation, currency, terms, name and VAT are therefore unchanged by construction.
-- Snapshots stay append-only (UPDATE/DELETE unchanged). Draft and review behaviour is unchanged.
--
-- ADDITIVE/REPLACE ONLY: no data is touched. FORWARD RECOVERY: re-apply the 0115 definition of newquip_quote_customers_guard() to restore the stricter rule.

create or replace function newquip_quote_customers_guard() returns trigger language plpgsql set search_path = public as $$
declare v_state text; v_prev_id text; v_prev_snap jsonb;
begin
  if tg_op in ('UPDATE', 'DELETE') then
    if exists (select 1 from organizations where id = old.org_id) then raise exception 'newquip_quote_customers: snapshots are an audit record and are never updated or deleted'; end if;
    return old;
  end if;
  select state into v_state from newquip_quotes where id = new.quote_id and org_id = new.org_id;
  if v_state = 'REP_DRAFT' or v_state = 'ESTIMATOR_REVIEW' then return new; end if;
  if v_state = 'MANAGER_APPROVED_FINAL' then
    select cin7_customer_id, snapshot into v_prev_id, v_prev_snap from newquip_quote_customers
      where quote_id = new.quote_id and org_id = new.org_id order by seq desc limit 1;
    if v_prev_id is not null and v_prev_id <> '(cleared)' and v_prev_id = new.cin7_customer_id
       and (v_prev_snap - 'billingAddress' - 'readAt') = (new.snapshot - 'billingAddress' - 'readAt') then
      return new;
    end if;
  end if;
  raise exception 'newquip_quote_customers: the customer snapshot of an approved quotation is immutable (only a billing-address refresh of the same customer is allowed)';
end;
$$;
