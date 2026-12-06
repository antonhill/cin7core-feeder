# E-sign production activation runbook (NOT EXECUTED)

Status: template. Nothing here is authorised until the owner approves each step in writing. Source of truth for
what and why: `docs/esign-production-release-plan.md` (sections 2, 3, 7). Variable names below were checked against the
PR9 workflows and scripts (`esign-evidence-backup.yml`, `esign-reconcile.yml`).

**Who:** O = owner (holds the accounts, enters secrets). E = engineer (prepares, verifies, records evidence).
**Secrets rule:** O enters every secret value through a hidden prompt (`vercel env add NAME production --sensitive`,
`gh secret set NAME --env esign-production`, vendor dashboards). E never sees, pastes, logs or screenshots a value. Evidence
is a name, a timestamp, a run URL or a screenshot with values masked.
**Evidence log:** one dated entry per step in the incident/activation log (name, who, what was seen, link).
Mandatory checks: M1-M4 alerting/scheduler, B1-B5 backup, D1 DocuSeal (release plan section 7). Activation (step 15) needs all of them.

## Readiness gates (status 2026-12-06)

| Gate | Status | Owner of next move |
|---|---|---|
| G1 DocuSeal written answers (OTP, deletion, EU, DPA text, SLA, costs) | **Questions sent 2026-12-06 12:47 UTC** to support@ and sales@docuseal.com from the owner's mailbox; no reply yet | Engineer records replies in `docs/esign-docuseal-answers.md` |
| G2 Legal decisions L1-L6 (approval pack section 5) | Open; defaults proposed; L1 and L6 depend on G1 | Owner / counsel |
| G3 Purchases P1-P3 (DocuSeal Pro EU, AWS account, signing domain) | **Not purchased**; held until G1 and G2 | Owner |
| G4 Primary and backup engineer named (H1) | Open | Owner |
| G5 Weekly database export (DB-02) | **Formally addressed below; owner to accept** | Owner |
| G6 Stage A inert release (R1) | Not authorised | Owner |

### DB-02: weekly `esign_*` database export (not built)
- **Finding:** the plan listed a weekly logical export of the `esign_*` tables to the locked bucket; neither the script nor the workflow does it.
- **What is already protected off-site:** every request's three PDFs (original, signed, audit log) are copied hourly to the locked bucket with SHA-256 manifests. Those files are self-contained evidence: the signed document, its signatures and the signer/timestamp/IP audit trail.
- **What is not copied off-site:** operational metadata (request status, recipient mapping, event and hold tables). Loss of that data would not destroy legal evidence, but would require rebuilding the request index from the PDFs and DocuSeal's records.
- **Compensating controls:** Supabase automated database backups (Pro plan; owner to confirm the retention shown in the dashboard) and optional PITR (P5, $100/month); object paths embed organisation and request ids; legal holds are recorded in `esign_hold_events` in the database.
- **Decision requested (default: accept):** do not build the export for Stage B (one internal quote). **Before any customer enablement**, either buy PITR (P5) or approve a small reviewed addition to the backup script (metadata JSONL per run, same locked bucket, about one day including independent review). Reassess at the earlier of the first customer enablement or 100 signed requests. Until then B5 is satisfied by a restore of the Supabase daily backup to a branch if PITR is not bought.

| # | Who | Step | Evidence to record | Satisfies |
|---|---|---|---|---|
| 0 | O | Written approval to start infrastructure work; gates G1-G5 closed (answers received, L1-L6 decided, names, DB-02 accepted) before step 1 | Approval note, legal sign-off reference | gate for 1, 9 |
| 1 | O | Create a **separate AWS account** (own billing/root MFA, not shared with other workloads). Enable MFA on root; create an SSO/IAM admin with MFA | Account id (not credentials), MFA confirmed | B2 prerequisite |
| 2 | E | Run `cfn-lint docs/esign/infra/evidence-backup-bucket.cfn.yaml` (clean today). Review parameters with O: BucketName, RetentionDays=2557, GitHubRepo, GitHubEnvironment=`esign-production`, optional access-log bucket | Lint output, agreed parameter sheet | B1, B2 |
| 3 | O | Deploy the stack in **eu-west-1** (console or `aws cloudformation deploy`). Re-read: compliance retention is irreversible. Copy the Outputs | Stack id, Outputs (BucketName, RoleArn, Region) | B1, B2 |
| 4 | E | Verify (read-only): Object Lock enabled; mode GOVERNANCE until counsel signs off the retention period, then COMPLIANCE; days as approved (2557 provisional), versioning on, SSE-KMS default, public access blocked, key rotation on, role trust equals `repo:antonhill/cin7core-feeder:environment:esign-production` | CLI/console output screenshots | B2 |
| 5 | O | GitHub: create environment `esign-production`; deployment branch rule = `main` only; **no required reviewers** (scheduled runs would block forever) | Environment settings screenshot | M3, B1 |
| 6 | O | GitHub environment variables/secrets (names only): vars `ESIGN_BACKUP_BUCKET`, `ESIGN_BACKUP_ROLE_ARN`, `ESIGN_BACKUP_REGION`, `ESIGN_BACKUP_SUPABASE_URL`, `ESIGN_RECONCILE_URL`; secrets `ESIGN_BACKUP_SUPABASE_SERVICE_ROLE_KEY`, `ESIGN_RECONCILE_KEY_ID`, `ESIGN_RECONCILE_KEY`. **Leave repo vars `ESIGN_BACKUP_ENABLED` and `ESIGN_RECONCILE_SCHEDULE_ENABLED` unset/false** | `gh variable list` names; register entries | M3, B1 |
| 7 | O | Vercel: new Production project for `signing-app/` (separate from `esign-signing-app-sandbox`). Turn `autoAssignCustomDomains` off; deny-all-except-signing-paths firewall rule before first deploy; no `ESIGN_TOOLBOX_BYPASS` | Project id, firewall rule screenshot | - |
| 8 | O | Domain on a different registrable domain from Toolbox; buy/DNS; HTTPS + HSTS; verify, then assign | Domain, `get_domain_config` ok, HSTS header | - |
| 9 | O | DocuSeal **EU** account (docuseal.eu), Pro seat. **Creating the account accepts the Terms and therefore binds the DPA** (it needs no separate signature), so do this only after counsel has accepted both (`docs/esign-docuseal-dpa-terms-review.md`). Create the live API key (hidden prompt) | Acceptance date, region = EU | D1 |
| 9a | E+O | **E1 gate: one real EU test-mode run.** With an EU test API key (hidden prompt, never a live key), run the contract check and the signing page against the EU Preview signing app (`ESIGN_DOCUSEAL_REGION=eu`); record the hosts the form actually loads (browser network log) and the evidence download host, and confirm they are all inside the EU policy (trim anything unused, add nothing without DocuSeal confirming). Watch the host page console and network log for: CSP violations (especially worker-src, blob:, media-src, manifest-src), blocked fetches to docuseal.eu, cdn.docuseal.eu or the docuseal-eu bucket, the form rendering with page images, **no request to any docuseal.com host and none to eideasy**. If a violation appears add only the exact origin and directive, in both region tables (pinned by test). The EU origins in the code are VENDOR-STATED only until this passes | Network log summary, contract-check output | D1 |
| 10 | O | Resend production sending domain verified (SPF/DKIM/DMARC); **click tracking OFF**; API key via hidden prompt | DNS verification screenshot, tracking-off screenshot | - |
| 11 | O | Toolbox Production secrets per release plan 2.3 (`DOCUSEAL_API_KEY`, `DOCUSEAL_API_BASE=https://api.docuseal.eu`, `DOCUSEAL_WEBHOOK_SECRET`, `ESIGN_SIGNING_APP_KEYS`, `ESIGN_RECONCILE_KEYS`, origins, Resend vars, `ESIGN_PROVIDER_MODE=live`, `ESIGN_PROFILE=production`, `ESIGN_SIGNING_APP_PRODUCTION`=signing project id). On the **signing-app** project also set `ESIGN_DOCUSEAL_REGION=eu` (explicit; unset or any other value makes the signing pages show "unavailable"; existing sandbox signing projects need `ESIGN_DOCUSEAL_REGION=com`). **`ESIGN_ENABLED` stays UNSET.** None of the sandbox-only variables | `vercel env ls --project` names only; register | - |
| 12 | O | DocuSeal webhook -> `https://<toolbox-prod>/api/webhooks/esign-docuseal`; events form.viewed/started/completed/declined (+ submission.archived/expired optional); secret = step 11 value | Webhook config screenshot (secret hidden) | D1 |
| 13 | O+E | Log drain from **both** production projects to the alerting service; create alert rules from `alert-rules.md`; subscribe primary and backup | Drain id; rules list; M1 test event seen in <= 5 min | M1 |
| 14a | E | M2: send a forged webhook to the prod route (expect 401; needs ESIGN_ENABLED, so run in the activation window or on the drill preview per owner). Both people receive email + push and acknowledge | Alert screenshots, ack times | M2 |
| 14b | O | Set `ESIGN_RECONCILE_SCHEDULE_ENABLED=true` for the M3/M4 window; run `esign-reconcile` via workflow_dispatch (green, counts). Run once with a deliberately wrong `ESIGN_RECONCILE_KEY` (expect exit 1 / HTTP 401, failure email to both). Disable scheduler 35 min; heartbeat alert fires; re-enable | Run URLs, emails, alert | M3, M4 |
| 14c | O | Supabase PITR purchase (optional, P5; approval: plan cost). If not bought, B5 uses a restore of the daily backup to a branch (DB-02) | Plan screenshot or backup restore record | B5 |
| 15 | O | **Activation approval (separate, written).** Pre-requisites: step 3 of release plan 3.2 complete, all M/B/D evidence present, M-checks green | Approval note | all |
| 16 | O | Set `ESIGN_ENABLED=true`, redeploy; set `ESIGN_BACKUP_ENABLED=true` | Deployment id, var list | - |
| 17 | E+O | One internal live quote: send, OTP, sign, accept. Record `email_otp` passed | Request id, acceptance re-check output | D1 |
| 18 | E | B1: next hourly (minute :17) backup run copies the 3 objects; manifest lists them. B2: attempt delete/overwrite of one version (refused). B3: restore drill (see recovery runbook R6). B4: backup run against a mismatched row on a Supabase **branch** exits 4 and alerts. B5: PITR restore to a branch, counts match | Run URL, refusal message, drill record | B1-B5 |

If any step fails: stop, do not improvise; the kill switch (R1) is always safe. Rollback of infrastructure steps 1-4 is
not possible once objects exist (Object Lock); that is why the stack is deployed only after step 0.

## Known gaps between plan and code (read before executing)
See "Discrepancies" in `recovery-and-incident-runbooks.md` section R0. The two that change this checklist: the reconcile script
emits no heartbeat of its own (M4 relies on the Toolbox log line `[esign] reconcile run` through the log drain), and the writer
role needs `s3:GetObject` on `state/*` and `s3:ListBucket` (the plan said Put only).
