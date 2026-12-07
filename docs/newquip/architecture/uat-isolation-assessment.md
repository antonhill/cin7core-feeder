# NewQuip UAT isolation assessment (D3), 2026-12-07

Read-only. Nothing created, purchased, changed or deployed. No secret value was read, printed or stored.

## 1. Vercel `newquip-uat` settings (names, type, targets only)

| Setting | Present | Type | Targets | Result |
|---|---|---|---|---|
| NEWQUIP_CIN7_WRITES_ENABLED | yes | Hidden Secret | Production | **NOT VERIFIED**: value cannot be read without decrypting a hidden secret. Owner reads it in the Vercel dashboard (expected: absent or not exactly "true"). |
| NEWQUIP_TOOLBOX_QUOTE_WRITES_ENABLED | no | n/a | none | Absent on all targets, so the default (off) applies |
| NEWQUIP_PRODUCTION_EMAIL_ENABLED | no | n/a | none | Absent on all targets, so production email is off |
| CIN7_CREDENTIAL_STORE | yes | plain config | Production | equals "uat" (selects the separate UAT credential column) |
| NEWQUIP_UAT_TEST_EMAIL_ENABLED | yes | plain config | Production | equals "true" |
| Preview target | no NEWQUIP/CIN7/EMAIL settings | | | |

The deployment runs as the Vercel Production target, so `cin7WritesEnabled` (Preview, or Production with store=uat) can be satisfied by the CIN7 store setting. The write flag is the only remaining barrier, and its value is unverified.
Email: not production-enabled, so the restricted 5-mailbox allowlist policy applies.

## 2. Is the UAT Cin7 credential a test company?
**NOT VERIFIED.** Establishing company identity needs the decrypted credential, which is not permitted. Non-secret route: the owner confirms the company name/ID attached to the UAT API application in Cin7 Core, or approves a read-only company lookup through the existing UAT credential path. Until then treat it as possibly a live company.

## 3. Isolation verdict
SUPABASE_URL and NEXT_PUBLIC_SUPABASE_URL point at the production project (ref pnzwjqjovx…). Current UAT is **not isolated**. Staff UAT must not start on it.

## 4. Cost for option U1 (dedicated test Supabase + Vercel project)
Exact figures could NOT be confirmed with the tools available in this session. These are published list prices, to be confirmed at the purchase screen:
- Supabase: a new project in a Pro organisation is billed as compute: Micro about US$10 per month plus usage above quota. The org's compute credit is already used by the production project, so expect **about US$10/month** for one test project. A free-plan project is paused after inactivity and has no backups, so it is unsuitable for UAT evidence.
- Vercel: no per-project charge on the existing Pro team; **about US$0 incremental**.
- Approval requested: about US$10/month for one Supabase project; owner confirms the exact quote on the creation screen.

## 5. U1 runbook (not executed)
1. Owner approves purchase. Create Supabase project `newquip-uat-test` (eu-west-1, same Postgres version as production).
2. Bootstrap by replaying the full migration history except 0095, in byte order (scripts/newquip-db-rehearsal), then 0134 as validation. The migration owner confirms the ledger.
3. Seed synthetic NewQuip data only (transfer/synthetic-seed.mjs). No production data.
4. Create Vercel project `newquip-uat-2` from the RC tag (not a moving branch), Production target.
5. Env: new Supabase URL/anon/service-role of the test project; new test-only ENCRYPTION_KEY; `NEWQUIP_CIN7_WRITES_ENABLED`, `NEWQUIP_TOOLBOX_QUOTE_WRITES_ENABLED`, `NEWQUIP_PRODUCTION_EMAIL_ENABLED` unset; `CIN7_CREDENTIAL_STORE=uat`; restricted email allowlist; no Cin7 credential, or a confirmed demo company only, stored in the test DB.
6. Verify: write gate returns false; email policy restricted; service-role key differs from production (compare project ref only); a quote submit makes no Cin7 call; Supabase API logs show no traffic to production.
7. Only then open staff UAT; set the old UAT deployment to maintenance.

## 6. Interim controls for the current deployment
No staff invited. Owner reads the write flag in the dashboard and removes it or sets it to anything other than "true". Confirm the Cin7 company identity. Consider password-protecting the deployment.
