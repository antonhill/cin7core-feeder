# E-sign: production infrastructure design and release plan

Status: **proposed, not executed.** Prepared 2026-12-04 after Phase A/B sandbox acceptance and the
release-readiness work (`docs/esign-sandbox-acceptance.md`). Nothing here has been applied to
production. Every step marked **[approval]** needs the owner's explicit approval at the time.

Owner decisions recorded 2026-12-04:
- e-sign access is restricted to organisation owners/admins of an opted-in organisation;
- #316 must not reveal whether an account exists (done, `2336c18d`);
- signed evidence is retained for **seven years**, subject to legal and POPIA confirmation, with legal holds and a defined deletion process;
- production merge, deployment and activation are **not** authorised yet.

## 1. Production enablement: PR9 #320 (built and tested, not merged)

The sandbox rules are unchanged and remain the default. Production is reached only through explicit settings, all off by default:

| Control | Default | Effect |
|---|---|---|
| `ESIGN_ENABLED` | off | Kill switch: every e-sign route 404s |
| `ESIGN_PROFILE` | unset = sandbox | `production` enables the production rules; any other value refuses everything |
| `ESIGN_PROVIDER_MODE` | live unless `test` | Production requires `live`, and a DocuSeal key showing test markers is refused before any Cin7 read or provider write |
| `ESIGN_PRODUCTION_DRILL` | off | Production rules on a Preview, still limited to Spark Demo and the allow-list |
| `ESIGN_ALLOW_MANUAL_RECIPIENTS` | off | Production sends only to the quote's Cin7 contact |
| Org opt-in row | none | Owner/admin of an opted-in organisation only (0131) |
| Repo variable `ESIGN_RECONCILE_SCHEDULE_ENABLED` | unset | The signed reconcile workflow (every 15 min) does not run |
| `ESIGN_SIGNING_APP_PRODUCTION` (signing app) | unset | A production signing-app build is refused unless the value equals that project's own `VERCEL_PROJECT_ID` (the sandbox project can never opt in) |

More production rules:
- no sandbox-only setting may be present on Production;
- a signing link is served, and an unconfirmed request reconciled, only under the profile, the provider mode and (for manual recipients) the approval it was sent with;
- production refuses a DocuSeal key showing any test-mode signal;
- 0133 sets live retention to 2557 days.

**Independent review:** no blockers. Four should-fix items were fixed in `a4cf5758`: reconcile parity, any test signal, workflow environment guidance, and the signing-app opt-in bound to its project id.

**Tests:**
- Production-profile matrix: flow and resolve.
- Scheduler caller against the real reconcile handler: accept, replay, stale, wrong key, disabled, missing settings.
- Signing-app build guard.
- 0133 SQL test.
- Full suite: 5736+ passed.

**Isolated Preview drill** (`feature/esign-production-drill`, Preview-only, never merged):

| Stage | Configuration | Result |
|---|---|---|
| 1 Cold start | no settings at all | App pages 500 (the whole app needs Supabase; pre-existing, not e-sign). E-sign webhook, resolve and reconcile all 404 |
| 2 Disabled | public settings of the isolated sandbox DB only; no service role, DocuSeal, signing or reconcile secrets | `/`, `/login`, `/signup` 200; `/esign`, `/esign/send` and the evidence download redirect to sign-in; webhook, resolve, reconcile 404 |
| 3 Enabled, production profile, secrets missing | `ESIGN_ENABLED=true`, `ESIGN_PROFILE=production`, a reconcile key nobody holds | Webhook 404 (no provider secret); resolve 404 (no signing keys); reconcile unsigned 401, forged 401, GET 405; pages unchanged; no errors logged |

Not exercised over HTTP, because each needs a live DocuSeal key (a purchase) or an owner session (email code and TOTP): a live send, and the production-profile send refusals in the UI. These are covered by the unit tests through the real send flow.

## 2. Production infrastructure

### 2.1 Signing application and domain
- **Vercel project:** a new production project for `signing-app/`, separate from the sandbox project `esign-signing-app-sandbox`. Git-linked to `main` with root `signing-app/`, or CLI-deployed from a tagged commit (owner's choice).
- **Domain:** must be on a **different registrable domain** from Toolbox (design Option A), so no cookie or origin is shared. Example shape: `sign.<brand-domain>.co.za`, where `<brand-domain>` is not the Toolbox domain. HTTPS only, with HSTS. The owner chooses and registers it **[approval: domain purchase and DNS]**.
- **Before the first deploy** (the CLI first-deploy-to-production gotcha):
  - turn `autoAssignCustomDomains` off until verified;
  - add a firewall rule denying everything except the signing paths;
  - keep the build guard (`check-isolation.mjs`) adapted for production.
- **Toolbox access:** no Vercel bypass token is needed. Production Toolbox is public, and the signing app reaches `POST /api/esign/internal/resolve` with the SA-2 HMAC only. Leave `ESIGN_TOOLBOX_BYPASS` unset in production.
- **Next.js:** 16.4.5 (signing-app lockfile updated in PR5 `d444e7ec`).

### 2.2 DocuSeal webhook (direct, authenticated)
- In the production DocuSeal account, set the webhook URL to `https://<toolbox-production-domain>/api/webhooks/esign-docuseal` with a new webhook secret.
- Subscribe to `form.viewed`, `form.started`, `form.completed` and `form.declined`. Add `submission.archived` and `submission.expired` if wanted; they are handled as hints.
- **The relay is not used in production.** `webhook-relay/` (added in PR6 `81030219`) is sandbox-only. It is removed from PR6 before merge (§3, step 0), and its Vercel project and temporary Toolbox bypass are deleted at sandbox teardown.
- **Controls already in code:** HMAC verified before any write (300 s window, constant time), 1 MB cap, unique dedup key, and the body treated only as a hint (the state is re-read from the API). Live-verified in the sandbox: forged signature → 401, duplicate → no-op, unknown submission → ignored.

### 2.3 Production secrets (Vercel Production scope, type Sensitive; never in Preview)

| Variable | Where | Source | Rotation |
|---|---|---|---|
| `DOCUSEAL_API_KEY` | Toolbox | DocuSeal live account (Pro) | Yearly or on staff change. Create the new key, update env, redeploy, revoke the old one. Zero downtime |
| `DOCUSEAL_API_BASE` | Toolbox | `https://api.docuseal.com` or `.eu` (§5) | n/a |
| `DOCUSEAL_WEBHOOK_SECRET` | Toolbox | DocuSeal webhook settings | Yearly. Change DocuSeal and env together. Deliveries in the gap get 401 and are retried by DocuSeal, and the poller converges |
| `ESIGN_SIGNING_APP_KEYS` (Toolbox) / `ESIGN_SIGNING_APP_KEY_ID` + `ESIGN_SIGNING_APP_KEY` (signing app) | both | 32+ random bytes per key id | Yearly, with overlap: add the new id to the Toolbox key list, switch the signing app, then remove the old id |
| `ESIGN_RECONCILE_KEYS` | Toolbox + scheduler | 32+ random bytes per key id | Yearly, same overlap scheme |
| `ESIGN_SIGNING_APP_ORIGIN` / `ESIGN_TOOLBOX_ORIGIN` | Toolbox / signing app | the production origins | n/a |
| `RESEND_API_KEY`, `RESEND_FROM_EMAIL` | Toolbox | Resend, verified production sending domain | Yearly. Turn **click tracking off** (signing links are bearer tokens) |
| `ESIGN_ENABLED` | Toolbox | `true` only at activation **[approval]** | Kill switch |
| `ESIGN_PROVIDER_MODE` | Toolbox | `live` | n/a |
| `ENCRYPTION_KEY` | Toolbox | existing production key (Cin7 credentials) | unchanged |

Rules:
- **Sandbox-only variables** must not exist in Production: `ESIGN_SANDBOX_ATTESTATION`, `ESIGN_SANDBOX_CIN7_INSTANCE_ID`, `ESIGN_RECIPIENT_ALLOWLIST`, `ESIGN_TOOLBOX_BYPASS`.
- **Ownership:** the owner holds the DocuSeal, Resend and Vercel accounts. Engineering never reads secret values, setting them only through hidden-input commands.
- **Register:** record secret names, creation dates and rotation dates in a register; never the values.

### 2.4 Monitoring and incident alert delivery
- **Transport:** a Vercel log drain from both production projects to an alerting service (for example Better Stack, Datadog or Sentry; owner's choice and cost). The e-sign logs already carry allow-listed fields only.
- **Page someone immediately** on any of these (each is an existing log event):
  - `security_tenancy_mismatch`;
  - `late_evidence_problem`;
  - `late_completion` / `cancel_completed_during_archive`;
  - a transition to `needs_review`;
  - more than 5 `webhook_rejected` in 10 minutes;
  - `webhook_error`;
  - evidence `exists_different`.
- **Daily digest:** `webhook_retry`, `late_evidence_pending`, poller `errors > 0` or `budgetExhausted`, requests in `create_unconfirmed` for more than 1 hour, and the throttles' 429 counts.
- **Heartbeat:** alert if no successful reconciliation run in 30 minutes (§2.6).
- **Uptime:** the signing app `/` and the Toolbox webhook route (expect 405 to GET).
- **Provider:** the DocuSeal status page (`status.docuseal.net`) and DocuSeal's webhook "Failed" log, reviewed weekly.

### 2.5 Independent signed-document backups
- **Why:** Supabase database backups (and PITR) cover the database only, **not Storage objects**. The evidence files need their own copy.
- **Target:** an S3 bucket in a **separate cloud account**, with Object Lock in compliance mode and a 7-year default retention, versioning, and SSE-KMS. Region per the POPIA review (§5).
- **Job (built in PR9, disabled by default):**
  - `scripts/esign-evidence-backup.mjs` plus `.github/workflows/esign-evidence-backup.yml`, hourly, on only when the repository variable `ESIGN_BACKUP_ENABLED=true`;
  - reads `esign_documents` since the watermark, downloads each object and verifies size and SHA-256 against the row;
  - uploads to the Object-Locked bucket through GitHub OIDC (no stored AWS keys), with a `sha256sum -c` manifest per run;
  - a tampered or truncated object is never copied and fails the run (the integrity alert).
- **Secondary copy:** DocuSeal also keeps the completed submission (indefinite retention on its cloud plans). It is not relied on.
- **Database:** enable Supabase PITR on production **[approval: plan cost]**. Weekly logical export of the `esign_*` tables to the same locked bucket.

### 2.6 Scheduled reconciliation (O17, built in PR9)
- **Why a separate scheduler:** Vercel cron can only send `CRON_SECRET`, which the reconcile route refuses (design §5.4).
- **Built:** `.github/workflows/esign-reconcile.yml` runs every 15 minutes, only when the repository variable `ESIGN_RECONCILE_SCHEDULE_ENABLED=true`.
  - It calls `scripts/esign-reconcile-call.mjs`, which uses the route's own HMAC domain, sends no Origin, Cookie or Authorization header, and exits non-zero on failure.
  - Secrets `ESIGN_RECONCILE_KEY_ID` / `ESIGN_RECONCILE_KEY` live in the protected GitHub environment `esign-production`. The same key goes into Toolbox's `ESIGN_RECONCILE_KEYS`.
  - A failed run sends GitHub's failure email, which is the alert.
- **Alternative**, if GitHub minutes become a cost: Supabase `pg_cron` + `pg_net` with the key in Vault (HMAC in SQL; not built).

### 2.7 Retention, legal hold and deletion (7 years, subject to legal/POPIA confirmation)
- **Retention:** set `live_mode_days = 2557` (7 × 365 + 2 leap days) in the production-enablement migration. The hold starts at the first signed PDF or audit log. A later evidence object restarts it, and it can never be shortened (database-enforced; re-verified on the sandbox branch 2026-12-04).
- **Legal hold:**
  - set via `esign_set_legal_hold(request, true, reason, actor)` (service role, audited in `esign_hold_events`);
  - blocks deletion of the request, its evidence rows and (since PR3 `c08e1e14`) its evidence files;
  - procedure: a written request from the owner or legal, then an engineer runs the function with the reason, then the hold is recorded in the register;
  - release is the reverse, also audited.
- **Deletion process (defined, manual, approval-gated):**
  - Today evidence is deleted only with its organisation, and only when no hold is active (database-enforced). There is no per-request purge, deliberately.
  - Procedure on organisation closure: run `esign_org_retention_blockers(org)`. If any request is held, the organisation cannot be deleted until its holds expire or are released by an approved, audited `esign_release_hold`.
  - **Before the first 7-year expiry (≥ 2033):** decide whether a per-request expiry purge is needed. If so it is a new reviewed migration, which also removes the off-site copy when the Object Lock period ends.
  - **DocuSeal's copy:** decide whether to delete DocuSeal's copy after evidence is stored (`DELETE /submissions/{id}?permanently=true`; Toolbox never sends this today). This is a POPIA minimisation decision **[legal]**.
- **POPIA confirmation needed:**
  - lawful basis and retention justification;
  - cross-border transfer (DocuSeal US or EU, Vercel, Supabase region, backup region);
  - an operator agreement with DocuSeal (its privacy page cites DPAs with SCCs; request a signed DPA);
  - signer notice text.

### 2.8 Recovery testing
- **Quarterly:**
  - restore one evidence object from the off-site bucket into a scratch location;
  - verify its SHA-256 against `esign_documents` and its PDF signature with the existing verifier;
  - restore the `esign_*` tables from PITR into a Supabase branch and verify the counts;
  - record the result.
- **Before activation:** one full drill on the sandbox branch, deleting a test object through the Storage API (refused while held), and one PITR restore to a branch.
- **Runbooks:**
  - **Kill switch:** unset `ESIGN_ENABLED` and redeploy. Routes 404; signed evidence is unaffected.
  - **Key compromise:** rotate per §2.3, then review `esign_webhook_events` and the access logs.
  - **DocuSeal outage:** sends refuse with a clear message; the webhook and poller converge afterwards.
  - **Lost webhook:** the poller late sweep and reconcile cover it.

### 2.9 Support ownership
- **Owner:** business owner of e-sign, approves holds, deletions and production changes.
- **Engineering on-call (named person):** responds to page-immediately alerts within 1 business hour; owns the `needs_review` queue (target: triaged within 1 business day); runs the quarterly recovery test.
- **Customer support:** a signer help contact in the signing email and page; a template for "link expired / quote changed" replies.
- **Vendors:**
  - DocuSeal (Pro includes an account manager; support@docuseal.com; no SLA found);
  - Resend;
  - Supabase and Vercel (existing plans).

## 3. Release package (proposed; do not execute)

### 3.1 Dependencies
```
#319 deps ──► (CI audit green for every branch rebased after it)
#316 auth ── independent of e-sign; after #319
#318 0132 ── independent; function compatible with old and new code
#305 docs
#306 ─┐
#307 ─┼─► #310 ─► #311 ─► #312 ─► #313 ─► #314 ─► #320 (PR9)
#308 ─┘   (0131 schema)                         (0133 retention, needs 0131)
```
- **Migration numbers:**
  - `main` holds up to 0125; NewQuip took 0130 (applied).
  - 0131 (e-sign), 0132 (#318) and 0133 (PR9) are free today.
  - Recheck immediately before merge, and renumber if anything else lands first.
- **Stack mechanics:**
  - #306–#313 target `main` with cumulative diffs; #314 targets #313's branch; #320 targets #314's.
  - Merge bottom-up. After each merge, retarget the next PR to `main` and confirm its diff shows only its own commits.
- **Before merging:**
  - remove `webhook-relay/` from PR6 #312 (sandbox-only) and propagate;
  - rebase or merge `main` into the stack after #319, #316 and #318 land, so the audit is green.
- **Never merge:** `feature/esign-sandbox-live`, `feature/esign-production-drill`, `investigation/esign-docuseal-poc`.

### 3.2 Sequence, checkpoints, validation, recovery
**Every merge to `main` deploys Toolbox to production automatically.** Each step is a separate **[approval]**.

Before each step:
- CI is green and `main` is unchanged since the check;
- record the current production deployment id;
- before a migration, record a PITR or backup marker.

| # | Step | Production checkpoint and validation | Rollback / forward recovery |
|---|---|---|---|
| 1 | Merge #319 | Deploy Ready; `/login` 200; one server action OK; `npm audit` 0 on `main` | Vercel instant rollback, then revert |
| 2 | Merge #316 | Unknown email gets the neutral code step and a wrong code is refused; a new signup creates one org; an existing user signs in | Instant rollback, then revert |
| 3 | Merge #318, then apply **0132** | `pg_get_functiondef` shows `pg_advisory_xact_lock`; grants unchanged; a test signup gives exactly one org | Re-apply the 0076 body with its grants (one statement); forward-fix preferred |
| 4 | Merge #305, #306, #307, #308 | Deploy Ready; existing modules spot-checked; e-sign routes 404 (kill switch off) | Instant rollback, then revert (inert) |
| 5 | Apply **0131** | Advisors clean; the 0131 SQL test passes inside `begin … rollback`; bucket private; `esign_storage_hold_trg` present; zero `esign_*` rows | Empty and inert: a reviewed drop script in reverse dependency order. **Never after any evidence exists** |
| 6 | Merge #310, #311, #312 (relay removed), #313, #314 | Each deploy Ready; e-sign routes 404; no new cron in `vercel.json` | Instant rollback, then revert |
| 7 | Merge #320 (PR9), then apply **0133** | `live_mode_days = 2557`; still inert (`ESIGN_ENABLED` unset); the reconcile workflow shows "skipped" runs | Set `live_mode_days` back to its previous value (existing holds are recorded per request and never shortened); revert |
| 8 | **Activation** (separate approval, §2 infrastructure ready) | One internal live quote: send, OTP, sign, accept, evidence stored and copied off-site, alert test fired, scheduled reconcile run green | Kill switch: unset `ESIGN_ENABLED` and redeploy. Evidence stays held |

**Sandbox teardown (after activation, or on the owner's request):**
- delete the Supabase branch `amnfolaqejwbclhuuxgw`, the sandbox signing-app and relay Vercel projects, and the temporary Toolbox bypass tokens;
- archive the DocuSeal test template "webhook-unknown-submission-test" and the test submissions;
- remove the branch-scoped Preview variables.

## 4. Cost estimate (USD per month, before VAT)

Prices are from vendor pages read on 2026-12-04. **CONFIRMED** means stated by the vendor; **ESTIMATE** is my inference.

| Item | Needed? | Price basis | Monthly | Status |
|---|---|---|---|---|
| DocuSeal Cloud Pro, 1 seat | Yes | $20/user/month, or $200/user/year | $16.67 (annual) – $20 | CONFIRMED |
| DocuSeal API completions | Yes | $0.20 per completed document; test mode free | $0.20 × volume (e.g. 40/month = $8) | CONFIRMED price, ESTIMATE volume |
| Vercel production signing-app project | Yes | Pro plan; no per-project or domain fee listed | $0 incremental | ESTIMATE (assumes the team is already on Pro, which Deployment Protection and drains require) |
| Vercel log drain | Yes (alerting) | $0.50/GB; e-sign logs are tiny | < $1 | CONFIRMED price, ESTIMATE volume |
| Supabase Pro | Existing | $25 base | $0 incremental | CONFIRMED (org already on Pro) |
| Supabase storage for evidence | Yes | 100 GB included; about 1 MB per request | $0 | CONFIRMED / ESTIMATE |
| Supabase PITR, 7 days | Recommended | $100/month | $100 | CONFIRMED |
| AWS S3 off-site evidence copy, eu-west-1, Object Lock | Yes | $0.023/GB-month; Object Lock has no feature fee; about 0.5 GB a year | < $1 | CONFIRMED price, ESTIMATE volume |
| Alerting: Better Stack | Yes | Free tier (3 GB logs, 3-day retention, 10 monitors); paid Nano $25 (annual) – $30 | $0 – $30 | CONFIRMED |
| Scheduler: GitHub Actions every 15 min | Yes | About 2,900 Linux minutes a month; $0.006/min beyond the plan's included minutes (~2,000 Free / ~3,000 Team) | $0 – $6 | CONFIRMED price, ESTIMATE minutes |
| Signing domain (.co.za) | Yes | About R110/year | about $0.50 | ESTIMATE |
| Resend (production email) | Yes | Existing account; volume small | not researched | not confirmed |

**Totals, plus $0.20 per signed document:**
- **Minimum:** no PITR, free alerting. About **$18–$27 a month**.
- **Recommended:** PITR 7 days plus Better Stack Nano. About **$145–$160 a month**.

## 5. DocuSeal live plan: OTP, DPA, residency, retention

| Topic | Finding | Decision needed |
|---|---|---|
| **Email OTP on live** | DocuSeal's open-source code checks only the submitter's or template's `require_email_2fa`, with no plan or test-mode gate (`lib/submitters/authorized_for_form.rb`). The API spec documents it; the changelog says email 2FA is configurable per template. Only SMS 2FA is plan-gated. Verified working in our test mode | None. Re-verify on the live account at activation (step 8); the acceptance re-check refuses any signature whose OTP is not evidenced |
| **DPA** | Signed electronically by an account admin in the DocuSeal Console (`console.docuseal.eu/dpa` or `.com/dpa`); one DPA per region account. Sub-processors include AWS, Twilio, Stripe, Google and Rollbar (some US) | **[legal]** review and sign the DPA for the chosen region |
| **Data residency** | `docuseal.com` = AWS US-East; `docuseal.eu` = AWS Dublin, a separate account. Toolbox's database is Supabase `eu-west-1` (Ireland). The adapter supports `api.docuseal.eu` | Recommend **docuseal.eu** (same region as the database). **[legal]** POPIA s72 cross-border transfer basis for the EU and the US sub-processors |
| **Evidence retention at DocuSeal** | Indefinite by default; no auto-delete; `DELETE /submissions/{id}?permanently=true` exists (Toolbox never calls it today) | **[legal]** keep DocuSeal's copy indefinitely (simplest), or delete it permanently N days after Toolbox stores the evidence (POPIA minimisation; a small future job) |
| **Evidence retention at Spark** | 7 years (0133), legal holds, deletion only with the organisation and never while held; off-site copy Object-Locked for 7 years | **[legal]** confirm 7 years and the deletion process (§2.7) |

## 6. Support model (small team)

| Role | Who | Responsibilities |
|---|---|---|
| Business owner | Owner | Approves holds, deletions, production changes and kill-switch use; vendor accounts (DocuSeal, Resend, AWS, Better Stack) |
| Primary on-call | Named Spark engineer **[to name]** | Receives alerts; first response; `needs_review` queue; quarterly recovery test |
| Backup on-call | Owner, or a second named person **[to name]** | Takes over when the primary has not acknowledged within 1 business hour, or on leave |
| Signer support | Spark support mailbox, in the signing email and page | Expired or changed links, "didn't receive the code"; standard replies |

- **Hours:** business hours (SAST), with no 24/7 cover. E-sign isn't time-critical: links last 7 days, webhooks retry, and the poller converges.
- **Out of hours:** the owner can use the kill switch from a phone (Vercel dashboard: unset `ESIGN_ENABLED`, redeploy).

**Alert routing:** Vercel log drain → Better Stack → email and mobile push to both primary and backup. Failed GitHub workflow runs → email to both. DocuSeal status page subscription → both.

| Severity | Triggers (existing log events) | Response |
|---|---|---|
| P1 | `security_tenancy_mismatch`, `late_evidence_problem`, evidence `exists_different`, > 5 `webhook_rejected` in 10 min, backup hash mismatch | Acknowledge within 1 business hour. Consider the kill switch. Escalate primary → backup (1 h) → owner (2 h) |
| P2 | `late_completion`, transition to `needs_review`, `webhook_error`, scheduler failing for more than 1 hour, `create_unconfirmed` older than 1 hour | Same business day |
| P3 | `webhook_retry`, `late_evidence_pending`, throttle 429 counts, poller `budgetExhausted` | Weekly review |

**Escalation to vendors:**
- DocuSeal: account manager on Pro; support@docuseal.com; no published SLA.
- Vercel and Supabase: dashboard support on Pro.
- Record incidents in the repo's incident log; for a security incident, follow the existing incident-record practice.


## 7. Mandatory pre-activation checks (owner directive 2026-12-04)

E-sign stays **disabled in production** (no `ESIGN_*` or DocuSeal variables exist there; `main` has no e-sign code) until separate written activation approval. Held until final approval: #318 and 0132; 0131, 0133 and the e-sign stack #305–#314 and #320. DocuSeal procurement is on hold until live OTP, the DPA and data residency are confirmed. Seven-year retention (0133) is provisional pending legal review.

Activation may be approved only when **every** check below has passed in production. Each needs recorded evidence: screenshot, log line or run URL.

| # | Check | Pass criterion |
|---|---|---|
| M1 | Log drain delivers | A test event from the production Toolbox appears in the alerting service within 5 minutes |
| M2 | P1 alert reaches people | A forged webhook to the production route (expect 401) raises the `webhook_rejected` alert. Primary and backup both receive email and push. Acknowledged within 1 business hour |
| M3 | Scheduler alert | `esign-reconcile` run green with counts. A deliberately wrong key in a manual run fails, and GitHub's failure email reaches both |
| M4 | Heartbeat | Disable the scheduler for 35 minutes; the "no successful reconcile in 30 minutes" alert fires; re-enable |
| B1 | Backup copies | After the first internal live signing, `esign-evidence-backup` copies the 3 objects; the manifest lists them |
| B2 | Object Lock holds | Deleting or overwriting a backed-up object in S3 is refused (compliance mode) |
| B3 | Restore drill | Download from S3; `shasum -a 256 -c` passes; the signed PDF verifies with the PDF-signature checker; hashes equal `esign_documents` |
| B4 | Integrity alert | Backup run against a deliberately mismatched test row (on a Supabase branch, not production) exits 4 and alerts |
| B5 | PITR (if purchased) | Restore to a branch at a time after the first evidence row; counts match |
| D1 | DocuSeal live account | EU account; DPA signed; email OTP proven on one internal live submission (the acceptance re-check records `email_otp` passed) |

## 8. Quotation templates (owner decision 2026-12-04)

Only validated templates may be used for signing.
- **Approved:** Cin7 default "Sale Quote".
- **Not approved:** "CR Sale Quote", until it is corrected (VAT-label mismatch, no payment terms, another company's details) and re-validated.

The matcher refuses non-conforming prints regardless, so this is an operating rule for users, not a code change.
