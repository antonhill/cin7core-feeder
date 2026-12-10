# E-sign recovery and incident runbooks (NOT EXECUTED)

Actors: E = engineer on call, O = owner. Secrets are never pasted into tickets or chat. Record every incident in the
repo incident log; a security incident follows the existing incident-record practice.

## R0. Plan vs code: discrepancies to know
(Checked against `scripts/esign-evidence-backup.mjs`, `scripts/esign-reconcile-call.mjs` and the two workflows on the PR9 branch.)
1. **Manifest paths omit the `evidence/` prefix.** Manifest lines are `<sha256>  <org>/<req>/<file>.pdf`, but objects live at `s3://BUCKET/evidence/<org>/<req>/<file>.pdf`. Restore must place files so the manifest paths resolve (R6).
2. **Role needs more than Put.** The workflow reads `state/WATERMARK` (`s3:GetObject`) and needs `s3:ListBucket` so a missing watermark is a 404, not a 403 (a 403 is swallowed and silently restarts from 1970 = full re-copy).
3. **No per-object retention call and no SSE flags.** The script does not call PutObjectRetention and sends no `--sse`; bucket default retention and default KMS encryption apply. A deny-unless-`aws:kms`-header bucket policy would block every upload; the template uses the IfExists form.
4. **Hourly re-upload of the newest rows.** Query is `created_at >= watermark` (inclusive), so the latest row(s) are re-copied each run as a new locked version; `state/WATERMARK` also gains a locked version hourly. Harmless but grows noncurrent versions; each is locked 2557 days and the lifecycle only expires noncurrent versions after 2600 days.
5. **One mismatch blocks all backups (poison pill).** Exit 4 fails the step before upload, the watermark does not advance, and every later run fails the same way until the row is resolved (R5).
6. **Heartbeat M4 has no built mechanism.** The reconcile script prints counts to GitHub logs only. Heartbeat must come from the Toolbox log `[esign] reconcile run` through the log drain (alert H1). A disabled schedule sends no failure email.
7. **Reconcile exit codes:** 0 ok or `skipped: busy`; 1 non-200 or unreadable body (a wrong key is 401 -> exit 1); 2 configuration; 3 network; 4 poller `errors > 0`.
8. **Workflow comment vs plan on weekly logical export:** the plan (2.5) lists a weekly `esign_*` export to the bucket; nothing builds it. Not covered until built.
9. The plan's M2 forged-webhook test needs `ESIGN_ENABLED=true`; with it unset the route 404s and raises nothing.

## R1. Kill switch
When: suspected cross-tenant exposure, key compromise, runaway sends, or O/E judgement.
1. O (or E on O's instruction): Vercel Production Toolbox -> remove `ESIGN_ENABLED` -> redeploy. (Phone-capable.)
2. Verify: `GET /api/webhooks/esign-docuseal` and e-sign pages return 404/redirect. Signed evidence and holds are unaffected.
3. Also set repo variable `ESIGN_RECONCILE_SCHEDULE_ENABLED` to false (stops scheduler noise) and leave backups ON.
4. Record time, reason, who. Re-enable only with O approval after root cause.

## R2. Key rotation (with overlap)
Applies to `ESIGN_SIGNING_APP_KEYS` (+ signing app `KEY_ID`/`KEY`), `ESIGN_RECONCILE_KEYS` (+ GitHub `ESIGN_RECONCILE_KEY_ID`/`KEY`), `DOCUSEAL_WEBHOOK_SECRET`, `DOCUSEAL_API_KEY`, `RESEND_API_KEY`.
1. O generates a new 32+ byte key id/value via hidden prompt (never shown to E).
2. Add the NEW id to the Toolbox list (old id stays); redeploy Toolbox.
3. Switch the consumer (signing app project, or GitHub secrets `ESIGN_RECONCILE_KEY_ID`/`ESIGN_RECONCILE_KEY`); redeploy/run.
4. Verify a signed call succeeds with the new id (signing app resolve; `esign-reconcile` workflow_dispatch green).
5. Remove the old id from the Toolbox list; redeploy. Update the register (date, next due).
- Webhook secret has no overlap: change DocuSeal and env together; deliveries in the gap get 401 and DocuSeal retries; the poller converges. DocuSeal/Resend API keys: create new, update env, redeploy, revoke old.
- Suspected compromise: rotate immediately, then review `esign_webhook_events` and access logs for the exposure window.

## R3. DocuSeal outage / lost webhook
- Outage: sends refuse with a clear message; nothing is lost. Check status.docuseal.net; post a signer notice if > 1 business day. After recovery the webhook and 15-minute reconcile converge; confirm `needs_review`/`create_unconfirmed` counts return to baseline.
- Lost webhook: confirm DocuSeal webhook "Failed" log; trigger `esign-reconcile` (workflow_dispatch). If a request is still stuck, escalate to R5 triage of `needs_review`. Do not hand-edit state.

## R4. Reconcile scheduler failing
Check workflow run exit code (R0.7). 1 -> verify key id/secret match Toolbox `ESIGN_RECONCILE_KEYS` and `ESIGN_RECONCILE_URL`, and `ESIGN_ENABLED` (route 404 -> exit 1). 2 -> missing variable. 3 -> DNS/outage. 4 -> poller errors: read run logs, see R3. Fallback: run `node scripts/esign-reconcile-call.mjs` locally only via the owner's hidden prompt.

## R5. Backup integrity (hash mismatch, exit 4)
1. Alert A5. The mismatching path is in the run log (`MISMATCH <path>`). Nothing was copied in that run.
2. Compare Supabase object vs `esign_documents.sha256`/`byte_size`. Do NOT overwrite the row or object.
3. If the S3 copy of an earlier version exists (versions are immutable), fetch it (R6) and compare: the earlier S3 copy is the reference.
4. Classify: storage corruption/tamper (P1, consider R1, preserve evidence, owner decides restore from S3 version into Supabase via an approved one-off), or a row/hash bug (engineering fix, not data surgery).
5. Until resolved backups are blocked (R0.5): record the gap and its duration; do not skip the row in code without O approval.

## R6. Restore drill (quarterly; before activation on the sandbox)
Use the human read-only policy `esign-evidence-backup-restore-read`, never the writer role.
1. `mkdir restore && cd restore`; `aws s3 cp s3://BUCKET/evidence/ evidence/ --recursive` (or one object); `aws s3 cp s3://BUCKET/manifests/<stamp>.sha256 .`
2. Manifest has no `evidence/` prefix (R0.1): `cd evidence && shasum -a 256 -c ../<stamp>.sha256` (use `--ignore-missing` for a partial restore). All `OK`.
3. Verify the signed PDF with the existing PDF-signature verifier; record result.
4. Compare hash and size to `esign_documents` for the same `storage_path` (read-only SQL via Supabase dashboard).
5. Version check: `aws s3api head-object ... --version-id` shows retention COMPLIANCE to the expected date.
6. Record: date, object ids, hashes (not contents), operator, pass/fail.

## R7. PITR restore to a Supabase branch (quarterly; B5)
1. O: create a branch/restore from a time after the first evidence row (dashboard). E: confirm `esign_*` row counts equal production at that time; spot-check hashes. Delete the branch after. Never restore over production without O approval (destructive; also rolls back all other tables).
2. PITR covers the database only. Storage objects come from S3 (R6).

## R8. Legal hold set / release
- Set: written request from O or legal naming the request id(s) and reason. E runs `esign_set_legal_hold(request, true, reason, actor)` with the service role (audited in `esign_hold_events`). Record in the register: request id, requester, reason, date.
- Verify: Storage delete of the evidence file is refused; `esign_org_retention_blockers(org)` lists it.
- Release: written O approval; `esign_set_legal_hold(request, false, reason, actor)`; audited; update register. Holds never shorten the retention period itself.
- Note the S3 copy has its own COMPLIANCE lock regardless of holds; holds protect the Supabase copy.

## R9. Organisation closure
1. Run `esign_org_retention_blockers(org)`. Any active hold or unexpired retention blocks deletion; report to O.
2. Deletion proceeds only for orgs with no blockers, with O approval. The S3 off-site copy is NOT deleted (locked to retention end); tell the customer in writing.
3. Record outcome in the register.

## R10. Evidence-deletion (erasure) requests
1. Log the request (date, requester, scope) and acknowledge within the POPIA window set by legal.
2. Do not delete immediately. Check legal hold and retention: the signed evidence is a statutory/contractual record kept 7 years (subject to legal confirmation). Refer to [legal] for the retention-exception basis.
3. Object Lock COMPLIANCE cannot delete before expiry even with root; do not promise it. The reply states: retained under the lawful basis until the retention date; restricted use; deleted/expired after (a purge job and removing the S3 copy are a new reviewed migration before 2033).
4. DocuSeal's copy: separate decision (`DELETE /submissions/{id}?permanently=true`, never called by Toolbox today); needs O + legal approval.
5. Record decision and dates in the register.
