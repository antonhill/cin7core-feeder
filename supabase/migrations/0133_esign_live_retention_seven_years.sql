-- E-sign production enablement (PR9): retention period for LIVE-mode signed evidence.
--
-- Owner decision 2026-12-04: retain signed evidence for SEVEN YEARS, subject to legal and POPIA
-- confirmation. 2557 days = 7 x 365 + 2 leap days (the hold of any request completed in 2027-2033
-- spans at least two 29 Februaries). Until this migration, live_mode_days was null = indefinite.
--
-- Effect: the hold of each LIVE request starts at its first signed PDF or audit log (0131 trigger
-- esign_documents_start_hold) and runs 2557 days; it can never be shortened (0131 guard), legal
-- holds remain independent and indefinite, and test-mode requests keep test_mode_days (30).
-- Changing the period later is a new, approved migration; existing holds are never shortened.
update esign_retention_policy
   set live_mode_days = 2557
 where id;

comment on table esign_retention_policy is
  'Hold length for requests with provider evidence. live_mode_days 2557 (7 years, owner decision 2026-12-04, subject to legal/POPIA confirmation); test_mode_days for sandbox requests.';
