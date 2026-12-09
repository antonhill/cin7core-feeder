# NewQuip RC-1: isolated hosted preview and production release checklist

Status: PLAN ONLY. Nothing here was provisioned, deployed or applied. Each step marked APPROVAL needs a separate, explicit owner decision.

## A. Isolated hosted preview of the integrated RC-1 (for UI review)

### Options considered (database)

| Option | Isolation | Cost | Effort | Verdict |
|---|---|---|---|---|
| 1. Reuse the January UAT project (`newquip-uat-test` and Vercel `newquip-uat-jan`) | Isolated from production | none | Applying 0144-0148 and a new build changes the environment the testers are using and risks the in-progress UAT quotation | **No**: do not disturb January UAT |
| 2. A Supabase **branch** of `newquip-uat-test` | Own database and keys, separate from production and from January UAT; inherits that project's schema (0141 already applied); no data copied | Pro plan: branches bill per hour while they exist (small; delete when review ends). Confirm the current rate in the dashboard before approving | Low: apply 0144-0148, run the existing synthetic seed | **Recommended** |
| 3. A new Supabase project | Fully separate | An additional project's compute is billed on the Pro plan (order of tens of dollars a month at most; confirm in the dashboard) | Medium: full bootstrap (previously proven 135/135) | Fallback if branching is unavailable |
| 4. Local only | Total | none | Already works, but Anton cannot review it on a real URL | Not enough for this milestone |

Never point the preview at production (`cin7toolbox`). The organisation id is hard-coded in `src/newquip/access.ts`, so the preview's synthetic organisation reuses it; that is safe only because the database is separate.

### Exact configuration (preview application)

* New Vercel **project** (as `newquip-uat-jan` was set up), Preview deployment of the RC-1 merge commit, `vercel.json` crons removed, so no scheduled job exists. No custom domain.
* Environment: the preview Supabase URL, anon key and service-role key (this project's own, set in Vercel only, never in files or chat); `NEWQUIP_*` UAT settings as in `scripts/newquip-uat-jan/`.
* **Cin7**: none connected, or read-only against the UAT company only (the gateway is read-only for UAT). `CIN7_READ_ONLY` set; no Production write variables; `NEWQUIP_PRODUCTION_CIN7_WRITES_ENABLED` and the allowlist unset. Sale creation and invoice posting stay impossible.
* **Email**: none (no `RESEND_*`), or the existing UAT sender with sign-in codes only to named testers. No application email to customers.
* **Portal**: not deployed; `NEWQUIP_PORTAL_DB_MODE` unset. Customer links are not reviewed in this preview.
* Auth: sign-ups off, 6-digit email code, named reviewers only.
* Data: synthetic only (the existing seed). No copy of production data.

### Migration requirements for the preview

The test project baseline already has everything up to 0141 (including 0134-0140). Apply only **0144, 0145, 0146, 0147, 0148**, in order, then run the SQL test files against it. Rollback: `supabase/rollback/0144-0148_rollback.sql`.

### Verification before inviting Anton

Isolation check (the preview's URL and keys differ from production and January UAT; no production ref anywhere in the deployment's variables); a smoke pass of Quotes, a Grower quote, Settings and the Production write confirmations page (expected: "Production writes are off"); no outbound email; no Cin7 write possible.

## B. Minimum staffing (independence is mandatory)

Independent acceptance verification stays on and cannot be bypassed. The smallest team that can complete the full flow without any override:

| Person | Does | Cannot do |
|---|---|---|
| Rep | Creates the quotation, hands off, sends it, issues the customer link, records any staff acceptance | Verify the acceptance they were involved in |
| Estimator | Costs and signs off | |
| Manager A | Approves the quotation (not the preparer), verifies the customer's acceptance (not involved in creating, handing off, sending, linking or recording it) | Approve what they prepared |
| Manager B or any second person | Needed for Production Cin7 writes: the person who confirms (a Manager) cannot be the one who submits | |

So: **three people minimum** for a quotation through verified acceptance (Rep, Estimator, Manager), **plus a second person** for any Production Cin7 write. A one-person organisation cannot verify its own acceptance and, with the approvals engine off, cannot approve its own documents. Reps see only their own quotations; an absent Rep's quotations need a Manager (there is no reassignment yet).

## C. Production release checklist

1. **Database migration order.** Backup or PITR confirmed. Production has 0001-0130 and 0141, not 0134-0140. Apply 0134-0140 (separate approval), then 0144, 0145, 0146, 0147, 0148 in numeric order, run the post-apply checks in `docs/newquip-rc3-migration-rehearsal.md`, keep the rollback script ready. Never apply 0141 after 0147/0148.
2. **Production write controls (stay OFF).** `NEWQUIP_PRODUCTION_CIN7_WRITES_ENABLED` and `NEWQUIP_PRODUCTION_CIN7_WRITE_ALLOWLIST` unset; `NEWQUIP_TOOLBOX_QUOTE_WRITES_ENABLED` value unknown (write-only in Vercel): owner decides to set it `false` (or confirm it) before deploying; `NEWQUIP_PRODUCTION_EMAIL_ENABLED` unset; crons and `CRON_SECRET` policy decided explicitly; `NEWQUIP_PORTAL_DB_MODE` unset.
3. **Cin7 transaction acceptance.** Not yet done. Needs the controlled live acceptance plan in `docs/newquip-rc2-release-review.md` section 5 on a Cin7 company the owner designates as safe (the connected company is treated as LIVE), the allowlist entry, a Manager confirmation per write, and the owner's go for the first real write. Includes the void/replace designs (sections 3 and 4, reserved 0142/0143).
4. **Portal PDF backfill and credential removal.** After 0148: dry run, owner approves the numbers, apply with `--expect-copy`, verify hashes, preview-test rpc mode, then (separate approval) switch `NEWQUIP_PORTAL_DB_MODE=rpc` and finally remove the service-role key from the portal project. See `docs/newquip-rc3-pdf-backfill-plan.md`.
5. **NewQuip commercial decisions (owner).** Company details and terms (placeholders today), validity and extension policy, freight and markup defaults, exchange-rate policy and source, door/fan/window allowances, charges, supplier mappings, who holds Rep/Estimator/Manager roles, whether to add a verification override for a one-person organisation, what happens to older queued emails.
6. **Security acceptance.** Independent review of the exact release head with no blocking findings (done twice for #334); CI green on that head including the SQL job; the owner's decision on the open items (Toolbox flag, `newquip-uat` hidden Cin7/email variables, advisory kept private); known limits accepted in writing: Projects/claims/variations not Rep-scoped, confirmation screen covers Toolbox quotation submits only, no quotation reassignment; no commercial-security claim beyond `docs/newquip-security-posture.md`.

## D. Preview preparation: decisions applied (2026-12-09)

Status: still PLAN ONLY. No Supabase branch, Vercel project, deployment, migration or setting was created or changed.

### D1. Confirmed cost (Supabase published pricing, Pro plan)

* A Preview branch has no fixed fee; it bills only the usage it incurs. Default Micro compute starts at **US$0.01344 per hour**: about **US$9.81 for a 730-hour month** (about US$0.32 a day), plus any disk above the plan's 8 GB and egress (negligible for a synthetic demo).
* Branch compute is **not covered by the monthly Compute Credits** and **not covered by the Spend Cap**, so it is a genuine extra line ("Branching Compute Hours") on the invoice. Deleting the branch stops the charge.
* Expected cost for a two-week review: about US$4.50; a full month: about US$10. Check the rate once more in the dashboard before approving (published prices can change). Vercel: a Preview deployment in a new project adds no per-project fee on the existing Pro team; confirm usage limits in the dashboard.

### D2. Exact targets

| Item | Target |
|---|---|
| Parent Supabase project | `newquip-uat-test`, ref `bsjxshhpsvdecwtevrer`, organisation Spark, eu-west-1 (already at migration 0141; no production data) |
| New Supabase object | One non-persistent Preview branch of that project. Own database, API URL and keys. January UAT data (including NQ-Q-0001) is not copied and not touched: branches start from the migration history, not from data |
| New Vercel project | New project (suggested name `newquip-preview`) on team `spark18`, Preview deployment of RC-1 (merge `0267565f` or later); never an existing project |
| Not used | Production Supabase `pnzwjqjovxxdikxtfngq`; Vercel projects `cin7core-feeder`, `newquip-uat`, `newquip-uat-jan`, `newquip-customer-portal` |

Code-level isolation that does not depend on configuration: Cin7 writes are only possible when both Supabase URLs point at the production ref (`src/lib/projects/write-flag.ts`). On a branch the ref differs, so writes are refused whatever any variable says. The Production write control additionally requires an unrestricted Production deployment.

### D3. Setup actions (each needs separate authorisation; none done)

1. Authorise and create the Supabase branch (cost D1). Record its URL and keys; keys go only into Vercel.
2. Apply to the branch, in order: **0144, 0145, 0146, 0147, 0148** (the parent history already contains everything through 0141). Run the 60 SQL test files against it. Rollback: `supabase/rollback/0144-0148_rollback.sql`.
3. Seed synthetic data with the existing synthetic seed pattern (UAT Cin7-free): organisation id as hard-coded in `src/newquip/access.ts`, three role users (Rep, Estimator, Manager), quotations in each state (draft, estimator review, manager decision, approved and sent), one Project, placeholder company details. No customer names or prices from real work.
4. Create the Vercel project and variables: the branch's `SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_URL`, anon and service-role keys, `ENCRYPTION_KEY` (new, preview-only), `CIN7_READ_ONLY=true`. Do **not** set: any `RESEND_*`, `CRON_SECRET`, `NEWQUIP_*_WRITES_*`, `NEWQUIP_PRODUCTION_*`, `NEWQUIP_PORTAL_DB_MODE`, `OPENEXCHANGERATES_APP_ID` unless a live rate feed is wanted. Remove `crons` from `vercel.json` in the deploy copy.
5. Turn on Vercel Deployment Protection (Vercel Authentication) for the project so only team members can open any URL.
6. Supabase Auth on the branch: sign-ups off, 6-digit email code. The default mailer only reaches organisation members and is rate-limited; that is enough for Anton alone. Confirm the branch inherits this setting before the first sign-in. Sign-in codes are authentication email, not application email; no quotation or notification email is configured.
7. Deploy (Preview, not Production), then run the checklist D4. Delete the branch and project when the review ends.

### D4. Safety and isolation checklist (run before sharing the URL)

- [ ] Both Supabase URLs in the deployment contain the branch ref, not `pnzwjqjovxxdikxtfngq` and not `bsjxshhpsvdecwtevrer`.
- [ ] No Cin7 credential row exists in the branch database; `CIN7_READ_ONLY=true`.
- [ ] No `RESEND_*` variable; no email can leave the application (Settings and quotation Send show email unavailable).
- [ ] No `crons` in the deployed `vercel.json`; no `CRON_SECRET`.
- [ ] Deployment Protection on; URL not shared outside the team.
- [ ] Only synthetic data; the seed contains no real customer names or prices.
- [ ] `NEWQUIP_PORTAL_DB_MODE` unset and the customer portal not deployed.
- [ ] January UAT: URL, data and NQ-Q-0001 unchanged (compare the January project's quotation checksum before and after).
- [ ] Production Supabase migration ledger unchanged (ends at the 0141 entry).
- [ ] Independent verification stays mandatory: no override exists in the code; sign in as the verifier role to see it refuse the Rep who sent the quotation.

### D5. Expected preview URL and procedure

URL: the Vercel-generated Preview URL of the new project (`https://newquip-preview-<hash>-spark18.vercel.app`, shown after the first deploy; it cannot be known beforehand). Deploy with the same deploy-copy procedure used for `newquip-uat-jan` (copy of RC-1, crons stripped, `vercel deploy` without `--prod`). Pages to review, desktop (1280) and tablet (820): quotation list, Rep builder, Estimator costing, Manager approval, Approvals queue, Projects list and overview, quotation preview (budget quotation preview and the customer document).

### D6. Interface readiness: what was checked, what changed, what remains

Checked locally on RC-1 with synthetic data at desktop and tablet widths: dashboard, quotation list, builder (Estimator and Manager views), approvals, approved quotation, projects list and project overview. Tablet (820 px) screenshots of the project overview and builder were inspected by eye: no broken layout seen; a systematic overflow measurement was not run. The compact SaaS look is in place on the dashboard, lists and builder header.

Changed in PR #336 (wording only, 10 strings): quotations list intro, dashboard subtitle, budget demonstration notice, and eight project-overview notes (Xero, stock, journey footnote, setup, opening commitments, fulfilment, milestones).

**Not yet trimmed** (needs Anton's call after seeing it, because several are honesty notes that say "unknown, not zero"): the project overview is the long page (about 4,400 px at tablet width). Candidates: the "Needs attention" mapping sentence, the Project journey legend and station descriptions, the Commercial and Physical station sub-lines, the Financial reconciliation footers, the executive summary captions, and the Manager approval "Before you decide" explanations. Recommended next step: review the preview first, mark what to cut, then do one wording pass with tests updated.

### D7. `newquip-uat` Vercel project audit (names and types only; values not read, nothing changed)

* Target: Production, wired to the **production** Supabase project (`SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_URL` start `https://pnzwjqjovx…`), `CIN7_CREDENTIAL_STORE=uat`, `NEWQUIP_LINK_ENVIRONMENT=preview`, `NEWQUIP_DEMO_MODE_ENABLED=false`, `NEWQUIP_AUTO_PRICING=on`.
* **Write switch: UNKNOWN.** `NEWQUIP_CIN7_WRITES_ENABLED` is a sensitive (write-only) value, so its value cannot be read by anyone. By the code (`write-flag.ts`) this deployment qualifies for Cin7 writes when the value is exactly `true` (the UAT deployment rule, Supabase ref matches, no `CIN7_READ_ONLY` variable is present). So a `true` value would allow Sale creation and invoice posting against whatever Cin7 company the UAT credential store holds. The Production write control does not apply to it (it is the UAT deployment by design).
* **Email: configured.** `RESEND_API_KEY` and `RESEND_FROM_EMAIL` exist (sensitive) and `NEWQUIP_UAT_TEST_EMAIL_ENABLED=true`, so the UAT test-email path is available; whether other application email can send depends on the email policy for a Production-classified deployment (not Production-unrestricted because of the UAT credential store) and was not tested.
* No `CRON_SECRET` and no read-only variable.
* How to establish the effective state without exposing a secret: the Manager opens the Projects page of `newquip-uat` signed in; the Cin7 panels state "Cin7 writes are switched off" or enabled (it is computed from the real environment). Recommended safe change, **needs authorisation, not done**: set `NEWQUIP_CIN7_WRITES_ENABLED` to `false` (or add `CIN7_READ_ONLY=true`) on `newquip-uat`.
* `NEWQUIP_TOOLBOX_QUOTE_WRITES_ENABLED` (project `cin7core-feeder`, Production): recommendation stands, set to `false`; not changed.
