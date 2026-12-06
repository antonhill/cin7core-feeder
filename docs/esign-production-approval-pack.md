# E-sign: consolidated production-release approval

Status: **proposed. Nothing here has been executed.** Prepared 2026-12-06; updated after DocuSeal's reply (section 0). Supersedes the decision items in
`esign-production-release-plan.md` (which keeps the detail); infrastructure files are in `docs/esign/infra/`.

## 00. Update 2 (second DocuSeal reply, DPA read, EU fix built) - read this first

- **DocuSeal answered the follow-up (13:21 UTC) and sent the EU DPA as a PDF.** Embed script `https://cdn.docuseal.eu/js/form.js`, `data-host="docuseal.eu"`, exact hosts, SOC 2 Type II downloadable with no NDA, custom SMTP for OTP available on Pro on request, signer data only on AWS Ireland (other sub-processors do billing, CRM, error logs and support email). Record: `docs/esign-docuseal-answers.md`.
- **EU compatibility fix: built and independently reviewed** (branch `feature/esign-eu-region-compat`, head `7810f9b8`, 5,816 tests pass). Explicit region setting on the signing app, per-region CSP built only from the chosen region's exact hosts, no US endpoint in EU mode, a region with no entry fails closed. The EU origins are **vendor-stated, not yet observed on a real EU test-mode run**. That run is the remaining technical gate (checklist step 9a) and needs an EU test API key, so it needs the EU account.
- **DPA and Terms read** (`docs/esign-docuseal-dpa-terms-review.md`, ten decisions for counsel with defaults). Headlines:
  - **Creating the EU account accepts the Terms and binds the DPA**: there is no separate signature. Your hold on signing the DPA therefore also holds the account creation.
  - **Liability is capped at 12 months' fees with no carve-outs** (about USD 250-350 at this volume, aggregated across Terms and DPA); one-sided indemnity; Delaware law with arbitration; DocuSeal may change the Terms when posted and suspend without notice.
  - The DPA is GDPR-style (SCC Module 2/3, Irish law) and **never mentions POPIA**; SCC supervisory-authority wording may not fit a South African exporter. Breach notice is "without undue delay" in the DPA (72 hours in a separate policy). Deletion within 60 days; remote access from outside the EEA allowed.
- **Revised sequence (replaces the order in section 0 below):**
  1. Counsel reviews Terms + DPA and answers the ten items (defaults make a quick yes likely).
  2. Owner creates the free EU account (accepts the Terms), gets an EU **test** API key.
  3. Engineer runs the EU test-mode gate (9a) and trims or confirms the origins.
  4. Owner buys Pro EU monthly ($20 + $0.20 per document).
  5. Stage A inert release (one approval, with the final heads, including the EU commit); then Stage B live test.
- **Stage A:** the EU commit sits on its own branch off the #320 tip. I recommend opening it as a draft PR on top of #320 before Stage A so the final heads include it. Nothing in Stage A is otherwise blocked.
- **DB-02:** approved to omit the weekly metadata export for **one** internal production signing test, provided signed-evidence backup and restore are verified (checklist B1-B3); not for customer activation.
- **Decisions still needed from you:** counsel referral (the ten items), naming the primary and backup engineer, when to create the EU account (after counsel), and approval to open the draft PR for the EU branch.

## 0. Update after DocuSeal's written reply (2026-12-06)

Full record: `docs/esign-docuseal-answers.md`. Where this section differs from sections 2-5, this section wins.

**Confirmed in writing:** `api.docuseal.eu`; six-digit single-use email OTP valid 10 minutes (resend 2 per 45 s, lock after 20 wrong attempts in 23 h, permanent lock after 100); `require_email_2fa` works with `send_email=false`; no OTP fee; `DELETE ...?permanently=true` supported, backups kept 30 days, only signed-PDF checksums remain in logs, no auto-delete; EU data in AWS Ireland with EU backups; EU DPA includes SCCs (Module 2), audit rights, deletion or return on termination, 72-hour breach notice; Pro $20/month or $200/year plus $0.20 per completed API document, no minimum, USD invoices, reverse charge (no VAT collected); **no SLA**, no API rate limit (max 5 simultaneous calls recommended).

**Technical blocker found (new): the signing app is not EU-ready.** The API client, webhook verification, reconcile and evidence download all work with the EU host. The signing app's embed policy is pinned to docuseal.com (frame, script and image origins), so an EU signing link would be refused. A small, reviewed, fail-closed region change plus one observed EU test-mode run is needed before anything is trusted. It is a blocker for the EU choice, not new feature work (see answers record).

**Not answered / not readable:** the DPA text itself is behind the DocuSeal EU console login; the trust site (SOC 2) refused automated access; custom SMTP for OTP on Pro; which sub-processors touch signer data; the EU embed origins.

### Decisions for counsel (the DPA text itself still has to be read)
1. **Read the DPA first** (login or PDF): contracting DocuSeal entity and country, governing law, liability cap, general or specific sub-processor authorisation with an objection right, security annex, and whether it can be accepted by click.
2. **POPIA s72:** is a GDPR-style DPA with SCCs (Module 2) a binding agreement giving adequate protection for transfers of South African signer data to an EU-hosted, US-owned processor? *Default: yes, with the EU region; the DPA does not mention POPIA.*
3. **Remote support and engineering access from outside the EU** under the SCCs: acceptable? *Default: yes, disclose in the notice.*
4. **US sub-processors** (mail, error logging, CRM, payments): do any receive signer names or emails (OTP emails go via DocuSeal's mail)? If yes, accept with disclosure or ask DocuSeal for custom SMTP. *Default: ask first; accept with disclosure if unavailable.*
5. **72-hour breach notice from DocuSeal versus POPIA s22 ("as soon as reasonably possible") and our own duty to notify our customers promptly as operator:** accept and adjust our operator terms to give DocuSeal-originated notices without delay once received? *Default: yes, state it.*
6. **Vendor-copy deletion (L6) with the workflow in `docs/esign/infra/vendor-document-deletion-workflow.md`:** keep DocuSeal's copy indefinitely, or delete it N days (recommended 30) after completion once our verified, off-site, held evidence exists? Accept that permanent deletion completes only 30 days later and that checksums remain. *Recommended: delete at 30 days, owner-approved batches, only after the workflow is built and reviewed; until then keep and disclose.*
7. **Retention (L1):** 5-year statutory minimum, 7-year policy, measured from signature; Object Lock mode GOVERNANCE until confirmed, then COMPLIANCE. *Default: as written.*
8. **Operator chain:** Spark as operator for the Toolbox customer and DocuSeal as its sub-operator; flow-down terms in the Toolbox customer terms and signer notice. *Default: yes.*
9. **Tax adviser, not counsel:** DocuSeal invoices in USD without VAT under reverse charge. Does Spark have to account for VAT on imported services? *Refer to the accountant.*
10. **SARS s30(2)** authorisation for tax-relevant records stored outside South Africa. *Counsel to confirm whether quotations qualify.*

### Revised procurement and Stage A recommendation
- **Do not buy DocuSeal Pro yet.** Order of events:
  1. **Free EU account** (owner, no payment; accepts the free-tier terms of service only). It should let the owner read the DPA in the console and may provide an EU test mode. I will not create it; the owner enters the email code.
  2. Engineer makes the EU region change and records the real EU origins in a test-mode run (no purchase, if the free account's test mode allows API use; otherwise the owner's monthly Pro seat at $20 is the cheapest unlock, still before any live use).
  3. Counsel reads the DPA and decides items 1-10.
  4. **Then** buy Pro EU, monthly, and sign the DPA yourself (owner).
  5. Stage B live test.
- **Stage A (inert merge and migrations):** do **not** authorise yet. The EU fix changes the signing-app and adapter heads, and your approvals are pinned to exact heads. I recommend one Stage A approval after the EU change is reviewed, listing the final heads. Nothing in Stage A is blocked by DocuSeal's answers otherwise.
- **Approved already:** D4 (done). **New approvals needed:**
  - **D5:** send DocuSeal the follow-up in the box below.
  - **E1:** approve the small EU region change (signing-app embed policy and adapter descriptor, fail-closed, independent review).
  - **A1:** owner creates the free DocuSeal EU account (or tells me to wait for DocuSeal's written origins and DPA PDF).

> **Draft follow-up to DocuSeal (not sent):** (1) For docuseal.eu, please state the embed script URL, whether `<docuseal-form>` needs a host attribute for docuseal.eu, and the full list of hosts the form loads (script, frame, API, page-image or file storage) so we can write an exact CSP. (2) Please send the EU DPA as a PDF, and access to your trust centre for the SOC 2 Type II report. (3) Does Pro allow OTP emails to be sent through our SMTP? (4) Which sub-processors receive signer names or email addresses?

## 1. Verified now (not repeated tests)

| Item | Result |
|---|---|
| Production state | #319 and #316 live (`084962d3`, `dpl_6EgyjtttBwyCCf4cyP66MLYCnpBJ`). No e-sign code, variables or tables in production. Production migrations stop at the 27 Nov NewQuip migration; **0131, 0132, 0133 are free** (no collision) |
| Whole stack composes | Scratch rehearsal (not pushed): current `main` + stack tip #320 + #318, `webhook-relay/` removed. Migrations 0131, 0132, 0133 present and in order. Lint 0 errors, typecheck clean, **5,760 tests pass**, `next build` succeeds, `npm audit --audit-level=high` passes (6 moderate, 0 high) |
| Stack PRs' own CI | Each shows only "Dependency vulnerability scan" red. That check ran before #319 landed and re-running reuses the old merge commit, so it does not refresh. It clears when each branch is refreshed onto `main` (release step 0). Everything else on every PR is green |
| Security review | PR9 independent review: no blockers, fixes applied. Auth, credential and evidence boundaries were reviewed per PR |
| Infrastructure prepared | `docs/esign/infra/`: CloudFormation for the locked evidence bucket (cfn-lint clean, unapplied), activation runbook, alert rules, recovery and incident runbooks, support model, secrets register |

### Gaps found while preparing (none block approval; each has a handling)
1. **Heartbeat (M4)**: the scheduler only prints counts to the GitHub log, and a disabled schedule sends no failure email. The heartbeat is therefore an absence alert on the Toolbox log line `[esign] reconcile run` through the log drain (specified in `alert-rules.md`).
2. **Backup writer role** needs `GetObject` on `state/*` and `ListBucket`, otherwise a missing watermark is swallowed and the backup silently restarts from 1970. The template grants both.
3. **Weekly logical export of `esign_*` tables** (plan §2.5) is **not built**. Database recovery relies on Supabase backups/PITR; evidence files are covered by the locked bucket.
4. **One integrity mismatch stops all backups** (by design, exit 4) until resolved (runbook R5).
5. **M2 forged-webhook test needs `ESIGN_ENABLED=true`**; with it off the route returns 404 and raises nothing.
6. The backup re-copies the newest row each hour as a new locked version (harmless, accounted for in the lifecycle).

## 2. DocuSeal: what is confirmed and what is not (vendor pages read 2026-12-06)

| Question | Finding | Status |
|---|---|---|
| Live email OTP | `require_email_2fa` is a documented Create Submission option ("requires a one-time code sent to the submitter's email"); works with `send_email=false` at the API level. Source code has no plan or live-mode gate. Code length, expiry, attempt limit and who sends the email are **not documented**; email 2FA is not listed as a charge (SMS 2FA is, 20 free then $0.20) | Documented parameter; **live behaviour proven only on a live account** (check D1) |
| EU region | `api.docuseal.eu`, AWS Ireland, DPA at `console.docuseal.eu/dpa`. Whether accounts are separate, movable, or priced differently is not stated | Confirmed region; details need DocuSeal |
| DPA | DocuSeal is processor, customer is controller, signed electronically by the account admin. Sub-processors: AWS (US/IE), Stripe, Twilio, HubSpot, Rollbar, Google (all US), eID Easy (EE), Veratad (US). SCCs cited on the privacy page; breach, deletion-on-termination and audit terms are only in the DPA text | Sign after account creation; **owner/counsel action** |
| Pricing | Pro **$20/user/month or $200/user/year**; **$0.20 per document completed via API**; webhooks are Pro-only; one seat suffices; test mode free. Currency (shown as "$"), VAT and rate limits not stated. Volume discounts via sales | Confirmed |
| Retention at DocuSeal | No retention period published; kept "as long as necessary". `DELETE /submissions/{id}` is documented as **archive**; `permanently=true` exists in the open-source code but is **not in the vendor docs**. Toolbox never calls it | **Do not rely on permanent deletion until DocuSeal confirms** |
| Assurance | SOC 2 Type II stated on the privacy page (EU not specified); no SLA or official status page found; webhooks retried for 48 hours | Confirmed / not found |

Seven questions to DocuSeal are drafted (Q1-Q7: OTP length/expiry/limits/who sends; permanent delete scope and backups; account separation; DPA text, SCC module, breach timing, SOC 2 scope; SLA, status page, rate limits; currency/VAT/minimums/billing). They are **not sent**; see decision D4.

## 3. Retention: assessment of seven years

- **Confirmed minimum: 5 years** (Tax Administration Act s29, from the return or period end; longer if an audit or dispute is pending). **Seven years is conventional, not found to be required** for these records: it covers the 5-year tax period plus an audit tail and is more than twice the 3-year contract prescription period. It is a defensible policy choice that needs a documented reason.
- POPIA s14: no longer than necessary; destroy or de-identify "as soon as reasonably practicable" after the purpose ends, with no fixed deadline. A signed PDF with its audit trail is identifying by nature, so plan **deletion** at expiry, not de-identification.
- ECTA: a click-to-sign with email OTP is a standard electronic signature, valid for quotations and sales of goods unless a law or the parties require an advanced signature (suretyships and some land agreements are excluded or need one). Evidential weight rests on the audit trail (identity, email, IP, timestamps, document hash, OTP event). No South African case on OTP click-to-sign was found.
- Cross-border: EU hosting is usually argued as adequate under POPIA s72; a US DocuSeal account would need a contractual route. Prefer the EU account. SARS authorisation may be needed for tax records stored outside South Africa (s30(2)); counsel to confirm whether sales quotations qualify.
- Erasure requests: a legal retention requirement or hold can justify refusing in writing, restricting processing and deleting at expiry. **Object Lock compliance mode cannot delete before expiry, even for the account owner**; whether that satisfies s14(5) is untested in South Africa, so disclose it in the privacy notice and operator agreement.
- Deletion at DocuSeal's end: unresolved (see §2). Default recommendation: keep DocuSeal's copy, record that in the notice, and revisit after DocuSeal answers Q3.
- Several legal points above rest on secondary sources and are marked for counsel; this is a briefing, not legal advice.

**Engineering consequence:** compliance-mode Object Lock is irreversible per object. The template therefore takes a `LockMode` parameter, default **GOVERNANCE** until counsel signs off the period, then **COMPLIANCE**. Do not write live evidence to a COMPLIANCE bucket before the period is confirmed. Migration 0133 (2557 days) can be changed before it is applied if counsel chooses 5 years.

## 4. Cost (USD, before VAT; vendor prices; volumes are estimates)

| Item | Minimum launch | Recommended |
|---|---|---|
| DocuSeal Pro, 1 seat (EU) | $20/month (monthly billing until the live test passes; then annual $200/year) | same |
| DocuSeal API completions | $0.20 per signed document (about $8 at 40/month) | same |
| AWS S3 evidence bucket (separate account, Object Lock) | under $1 | under $1 |
| Signing domain (.co.za) | about R110/year | same |
| Alerting (log drain destination) | Better Stack free tier ($0; 3-day retention, 10 monitors) | Better Stack Nano $25-30 |
| Scheduler (GitHub Actions, every 15 min) | $0-6 | $0-6 |
| Supabase PITR (7 days) | not purchased | $100/month |
| Vercel signing-app project, log drain | no incremental cost expected | under $1 |
| **Total** | **about $21-30/month + $0.20/document** | **about $145-160/month + $0.20/document** |

## 5. Decisions needed from you

**Purchases and accounts (owner performs; I never enter payment details or accept terms)**
- **P1.** DocuSeal Cloud Pro, EU account, 1 seat, monthly billing: $20/month plus $0.20 per signed document.
- **P2.** AWS account (separate from existing infrastructure) and the evidence bucket: under $1/month.
- **P3.** Signing domain on a different registrable domain from Toolbox: about R110/year. You choose and register it.
- **P4.** Alerting: Better Stack free tier now (recommended), Nano later if wanted.
- **P5.** Supabase PITR $100/month: **optional**. I recommend it, but it is not needed for the first live test.

**Legal (counsel; defaults given)**
- **L1.** Retention: 5 years is the statutory minimum; keep 7 years as policy, measured from signature. *Default: yes, state the reason.* If counsel chooses another figure, say so before 0133 is applied.
- **L2.** Use the EU DocuSeal account and sign its DPA before the first live submission. *Default: yes.*
- **L3.** Click-to-sign with email OTP for quotations only. *Default: yes; excluded categories use another workflow.*
- **L4.** Erasure requests are refused in writing while retention or a hold applies; disclose Object Lock backups in the privacy notice and operator agreement. *Default: yes.*
- **L5.** SARS s30(2) position on storing tax-relevant records outside South Africa. *Counsel to confirm.*
- **L6.** Signer notice text and DocuSeal-copy deletion (keep indefinitely vs. delete after N days) once DocuSeal answers Q3. *Default: keep, disclose.*

**People**
- **H1.** Name the **primary** and **backup** engineer (support model in `docs/esign/infra/support-and-escalation.md`). Without names the P1 alert has no recipient, and check M2 cannot pass.

**Outbound**
- **D4.** Permission to send the seven drafted questions to DocuSeal sales/support from you or on your behalf. *Recommended before P1: free, and it settles OTP details, permanent deletion and the DPA text.*

**Release authorisation (one decision, two stages; activation for customers is separate)**
- **R1. Stage A, inert release.** Merge, bottom-up, with the stop conditions below: refresh each branch onto `main` and confirm CI green; then #318, #305, #306, #307, #308, #310, #311, #312 (relay removed), #313, #314, #320. Apply **0132**, **0131** and **0133** at the plan's steps, each preceded by a recorded deployment id and backup marker. E-sign stays off in production (`ESIGN_ENABLED` unset), so every e-sign route returns 404 and no customer-visible behaviour changes. **Stop** on any change to `main`, a PR head, CI, a production deployment, or a failed validation, and roll back as in plan §3.2.
- **R2. Stage B, controlled live test** (after P1-P3, L2, H1 and the infrastructure checklist are complete): set the production e-sign variables, enable e-sign for the **Spark Demo** organisation only (opt-in row), send **one** internal quote on the approved "Sale Quote" template to an address you control, and run checks M1-M4, B1-B5, D1 with recorded evidence. Then switch e-sign off again if any check fails.
- **Not requested:** enabling e-sign for any customer. That needs your separate written approval after Stage B passes.

## 6. Sequence and what I do on your approval

1. You complete P1-P3 (accounts, domain), H1, and the DPA signature; I never type payment details, passwords, codes or accept legal terms.
2. I send nothing outward unless you approve D4.
3. I stand up everything that is code, configuration and verification: refresh branches, Stage A under R1, the signing-app project and deployment guard, workflow variables left off, alert rules and drain wiring in the order of `runbook-activation-checklist.md`. Secrets are entered by you through hidden prompts; I never read values.
4. Stage B, then I report PASS/FAIL against M1-M4, B1-B5, D1 and ask for customer enablement.

## 7. Still on hold

Customer activation, DocuSeal purchase and DPA acceptance (until you act), 0131-0133 on production, #318, all e-sign merges, the "CR Sale Quote" template (not approved), seven-year retention (provisional until L1).
