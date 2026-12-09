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
