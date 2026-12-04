# E-sign: production infrastructure design and release plan

Status: **proposed, not executed.** Prepared 2026-12-04 after Phase A/B sandbox acceptance and the
release-readiness work (`docs/esign-sandbox-acceptance.md`). Nothing here has been applied to
production. Every step marked **[approval]** needs the owner's explicit approval at the time.

Owner decisions recorded 2026-12-04:
- e-sign access is restricted to organisation owners/admins of an opted-in organisation;
- #316 must not reveal whether an account exists (done, `2336c18d`);
- signed evidence is retained for **seven years**, subject to legal and POPIA confirmation, with legal holds and a defined deletion process;
- production merge, deployment and activation are **not** authorised yet.

## 1. What "merged" means today

The e-sign code is a **sandbox pilot**. Merged as is, it is inert in production:
- `ESIGN_ENABLED` is unset, so every route 404s;
- the send guards refuse a production deployment (`PRODUCTION_DEPLOYMENT`), a provider that is not in test mode, any Cin7 instance other than the configured sandbox one, any recipient not on the allow-list, and a missing owner attestation (`src/esign/send/guards.ts`).

**Going live requires a separate production-enablement change**, which is not written yet (no feature expansion in this round). It is a design-reviewed PR that:
1. replaces the sandbox profile with a production profile: Production deployment and DocuSeal live mode only, any opted-in organisation's own Cin7 instance, and the recipient taken from the Cin7 customer contact with the existing manual-override audit;
2. requires the live-mode test stamp to be **absent** (already enforced at acceptance);
3. sets `esign_retention_policy.live_mode_days` to the approved period;
4. adds the scheduled reconciliation caller (§2.6);
5. updates customer-facing wording (signing email, signing page, consent text) after legal review.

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
- **Job:**
  - runs hourly (scheduled GitHub Actions workflow or Supabase `pg_cron` + Edge Function);
  - lists `esign_documents` rows created since the last high-water mark;
  - downloads each object with a **read-only** credential and verifies its SHA-256 against the row;
  - writes it to `s3://…/<org>/<request>/<kind>.pdf` with the hash as metadata.
  - A mismatch raises the page-immediately alert.
- **Secondary copy:** DocuSeal also keeps the completed submission (indefinite retention on its cloud plans). It is not relied on.
- **Database:** enable Supabase PITR on production **[approval: plan cost]**. Weekly logical export of the `esign_*` tables to the same locked bucket.

### 2.6 Scheduled reconciliation (open decision O17)
- **Why a separate scheduler:** Vercel cron can only send `CRON_SECRET`, which the reconcile route refuses (design §5.4).
- **Recommendation:** Supabase `pg_cron` + `pg_net` every 5 minutes, signing with `ESIGN_RECONCILE_KEYS` held in Supabase Vault.
- **Alternative:** a scheduled GitHub Actions workflow with an environment secret.
- This change is part of the production-enablement PR **[approval]**.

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

## 3. Proposed merge and migration sequence (do not execute)

**Every merge to `main` deploys Toolbox to production automatically**, so each step is a production change **[approval each]**.

Before each step:
- confirm CI is green on the PR and `main` is unchanged since the check;
- export the current production deployment id (for instant rollback);
- before a migration, take a production backup or PITR marker.

| Step | Change | Verification | Rollback |
|---|---|---|---|
| 0 | **Prep, no production effect:** remove `webhook-relay/` from PR6 (commit, propagate); rebase or retarget the stack onto current `main`; renumber 0131/0132 if `main` has moved past them | Full suite and CI green on every PR | n/a |
| 1 | Merge **#319** (dependencies; no app code) | CI green on `main`; production deploy Ready; `/login` 200; one server-action request OK; `npm audit` 0 | Vercel instant rollback to the previous deployment; revert the PR |
| 2 | Merge **#316** (signup and sign-in) | Live on production: an unknown email gets the neutral code step and a wrong code is refused; a new signup completes; an existing user signs in; the auth logs carry no emails | Instant rollback; revert |
| 3 | Apply migration **0132** (#318) to production, then merge #318 | `pg_get_functiondef(create_self_serve_org)` contains `pg_advisory_xact_lock`; signature, return type and grants unchanged; one test signup creates exactly one org | Re-apply 0076's function body (in `supabase/migrations/0076_atomic_self_serve_org.sql`) with the same grants; revert the PR |
| 4 | Apply migration **0131** (e-sign schema) to production | Supabase advisors clean; `supabase/tests/0131_esign_pilot_schema.test.sql` run inside `begin … rollback` passes; bucket `esign-documents` private; trigger `esign_storage_hold_trg` present; no `esign_*` rows | Inert and empty: drop the `esign_*` objects in reverse dependency order (script to be prepared and reviewed). **Never after activation** |
| 5 | Merge **#305** (docs), then **#306 → #307 → #308 → #310 → #311 → #312 → #313 → #314**, bottom-up, each retargeted to `main` after the previous merge | Production deploy Ready after each; with `ESIGN_ENABLED` unset, `/esign`, `/api/esign/*` and `/api/webhooks/esign-docuseal` return 404; existing modules unaffected (spot-check sync, quotes, login) | Instant rollback; revert. Inert because the kill switch is off |
| 6 | Production-enablement PR (§1), reviewed independently | Its own acceptance in a production-like Preview against DocuSeal **live** with an internal signer | Revert |
| 7 | **Activation [approval]:** create the production signing app, domain and secrets (§2), the DocuSeal live webhook, the alert drain, backups, PITR, the scheduler; set `ESIGN_ENABLED=true`; opt in one organisation | A first live quote to an internal recipient: send, sign, accept, evidence stored and backed up off-site, alert test fired, recovery test | Kill switch (`ESIGN_ENABLED` unset); signed evidence remains under hold |

**Never merged:** `feature/esign-sandbox-live` (the integration branch, with sandbox markers) and `investigation/esign-docuseal-poc`.

**Sandbox teardown (after activation, or on the owner's request):**
- delete the Supabase branch `amnfolaqejwbclhuuxgw`, the sandbox signing-app and relay Vercel projects, and the temporary Toolbox bypass tokens;
- archive the DocuSeal test template "webhook-unknown-submission-test" and the test submissions;
- remove the branch-scoped Preview variables.

## 4. DocuSeal live plan: costs and requirements

From `docuseal.com/pricing`, `/docs/api`, `/privacy` (fetched 2026-12-04). Confirm with DocuSeal sales before purchase.

| Item | Fact |
|---|---|
| Plan needed | **Pro**: API keys, embedded signing, webhooks, company logo, HTML email templates |
| Seat | $20 per user per month, or $200 per user per year. One seat is enough for an API-only integration |
| API / embedded documents | **$0.20 per completed submission** in production; test mode free and unlimited. Volume discounts on request |
| Custom domain | Pro, **annual plan** only. Not needed: Toolbox embeds the form in its own signing app |
| Signer verification | The pricing page lists SMS 2FA (Pro, 20 SMS a month then $0.20 each). **Email OTP** (`require_email_2fa`, used and verified in the sandbox) **is not listed: confirm it is available on the live Pro plan** |
| Data residency | `docuseal.com` = AWS US (N. Virginia); `docuseal.eu` = AWS Ireland. The adapter supports both API bases |
| Retention at DocuSeal | Indefinite, no auto-delete control stated |
| DPA | The privacy page says DPAs with SCCs are used; request a signed DPA |
| Support / SLA | Pro: account manager; replies "usually within a few hours"; **no SLA published** |
| Self-host alternative | Pro on-premises $240 per user per year, plus $0.20 per completion |

Indicative cost: 1 seat at $200/year plus $0.20 × completions. For example, 500 signed quotes a year is about $300 a year, before VAT.
