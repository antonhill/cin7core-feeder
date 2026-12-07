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

## 7. Update 2026-12-07 (C2): boolean-only flag verification, Cin7 identity, verified cost

Owner authorised boolean-only checks. No credential or secret value was printed, stored or returned. The comparison ran in a scratch directory outside the repository; the pulled env file was deleted immediately.

### 7.1 Flags on `newquip-uat` (Production target), boolean-only
| Variable | Result |
|---|---|
| `NEWQUIP_CIN7_WRITES_ENABLED` | Present, **not equal to exactly "true"** (so `cin7WritesEnabled` is false; Cin7 writes are closed on this deployment). Value not shown. |
| `NEWQUIP_TOOLBOX_QUOTE_WRITES_ENABLED` | Absent (default off) |
| `NEWQUIP_PRODUCTION_EMAIL_ENABLED` | Absent (production email off; restricted allowlist mode because `CIN7_CREDENTIAL_STORE=uat`) |
| `CIN7_CREDENTIAL_STORE` | "uat" (plain config) |

Limits: this is a point-in-time check of the Production target of the Vercel project; the Preview target had no NewQuip flags. A later settings change or redeploy invalidates it. Preview deployments and the other Vercel projects were not checked.
Recommendation: keep this as a recorded observation, and have the owner optionally set the variable to an explicit `false` so the closed state is not an accident of an unusual value.

### 7.2 Which Cin7 company is connected to UAT
**NOT VERIFIED.**
- The read-only company tool bound to this assistant session returned "Spark Demo Company". That is the Spark Demo instance's account, **not** evidence about UAT: the NewQuip POC instance's Cin7 account id differs from the Spark Demo instance's (boolean comparison; 6 instances, 6 distinct accounts).
- The `NewQuip POC` instance row holds both a production key and a UAT key against ONE account id, so the UAT application key belongs to the same Cin7 company as the instance's account id. That company's name could only be read by decrypting the stored key (needs the encryption key and the ciphertext), which I did not do without explicit permission for that specific step.
- Cheapest safe confirmations (owner picks one): (a) in Cin7 Core, open Settings > Integrations > API for the account and read the company name against the application's account id (first 4 characters on request); (b) use the app's own UAT-credentials page test-connection if it prints only the company name; (c) explicitly authorise a one-off in-memory GET /me with the UAT key that prints only the company name.
Until confirmed, treat the UAT Cin7 company as possibly a live company. The write flag being not "true" is the control that currently stands between UAT and Cin7 writes.

### 7.3 Verified monthly cost for the dedicated test Supabase project
- Organisation "Spark": plan **Pro** (confirmed through the Supabase tool). Three projects already exist (cin7toolbox, tradingbot-control-plane, Cashflow App), so the Pro plan's USD 10 compute credit is already consumed.
- Supabase published pricing (docs, compute): Micro USD 0.01344/hour, about USD 10/month. A fourth project at Micro costs **about USD 10/month (about USD 9.81 for a 730-hour month)**, billed hourly while it exists; pausing or deleting stops compute billing. Disk and egress within Pro allowances should add nothing at test volumes.
- The figure comes from published list pricing; the tool cannot return a project-specific quote and the creation screen shows the exact price. **No project was created and nothing was charged.** Approval required before creation.
- Vercel: a second project on the existing team adds no seat cost; function usage is minor. About USD 0 incremental (not billable-verified).

### 7.4 UAT accounts and separation of duties
- Seed **two separate Manager accounts** (for example Manager A "submitter" and Manager B "approver") plus one Estimator and one Rep, all on dedicated test email addresses that route to allowlisted Spark mailboxes.
- `NEWQUIP_BUILDER_ALLOW_SELF_APPROVAL` stays **unset** (disabled).
- UAT cases: A submits a template for review and B approves and publishes (passes); A attempts to approve their own submission (refused by the store and by the database trigger); returning to draft and resubmitting as B, then B approving (refused); the approver differing from the author but not the submitter is allowed by design.
- Keep `NEWQUIP_CIN7_WRITES_ENABLED` and `NEWQUIP_TOOLBOX_QUOTE_WRITES_ENABLED` unset or false, production email off, and use a Cin7 demo company or none on this environment.
