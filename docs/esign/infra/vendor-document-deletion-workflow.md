# Controlled deletion of DocuSeal's copy of a signed request (DESIGN ONLY, NOT IMPLEMENTED)

Status: proposed 2026-12-06. Nothing here is built or authorised. Irreversible deletion is **not** to be implemented, scheduled or run
without the owner's written approval of this workflow and, for each batch, of the candidate list.

## Facts (DocuSeal's written answers, `docs/esign-docuseal-answers.md`)
- `DELETE /submissions/{id}?permanently=true` removes documents and data from the database and storage on both clouds.
- DocuSeal's backups keep the data for **30 days**; afterwards only signed-PDF checksums remain in its logs.
- There is no automatic expiry, so deletion happens only when we call it.
- Toolbox today can only archive: its DocuSeal client allows `DELETE /submissions/<id>` and never sends `permanently=true`.

## Purpose and default position
The point is POPIA minimisation: DocuSeal's copy should not outlive its usefulness once Spark holds the evidence. Until counsel decides
(decision L6), the default is **keep DocuSeal's copy** and disclose that in the privacy notice. This document is the workflow to use if
counsel chooses deletion after N days (recommended N = 30 days after completion, to cover immediate disputes; counsel may set otherwise).

## Preconditions (all checked by code, all must be true, per request)
1. Request status is `completed` and `signed_pdf`, `audit_log` and `original_pdf` evidence rows exist.
2. **Our copy verified**: each object in the Supabase bucket re-hashes to the stored SHA-256, and the stored hashes equal DocuSeal's current files (fresh `GET /submissions/{id}/documents`, hashed locally). Any difference aborts and raises a P1 alert.
3. **Independent copy verified**: the three objects are in the Object-Locked backup bucket (a `head-object` on the exact key shows the version, SHA-256 checksum and a retention date at or beyond the policy end) and the hourly manifest lists them.
4. **No legal hold** at request or organisation level (`esign_legal_holds` / `esign_org_retention_blockers` clear) and no open `needs_review` item.
5. Age: at least N days since completion, and no dispute noted by the owner.
6. The request's retention clock has started (0133) so deletion of Spark's own copy is not implied by this action: **only DocuSeal's copy is touched.**

## Procedure
1. **Dry run (default, read-only):** a script lists eligible requests and every precondition result. Output is a candidate list with request id, DocuSeal submission id, completion date and the three hashes. Nothing is changed.
2. **Owner approval of the batch:** the owner reviews the list and approves it in writing (batch id, count, date). An approval is valid for that list only and expires after 7 days.
3. **Execute one request at a time**, sequentially (never parallel), after re-running preconditions 2-4 immediately before the call:
   - record an intent row first (`esign_vendor_deletions`: request id, submission id, approved batch id, approver, requested_at, hashes);
   - `DELETE /submissions/{id}?permanently=true`;
   - verify: `GET /submissions/{id}` returns not found, and a fresh webhook or poller pass does not resurrect the request (the handler must treat the provider's `submission.archived` or a later 404 for a request marked deleted as expected, not as an error);
   - write the outcome (`verified_deleted_at`) and set `provider_copy_deleted_at` on the request.
4. **Backup purge date:** record `backup_purge_after = verified_deleted_at + 30 days`. The deletion is reported to anyone who asks as complete only after that date.
5. **Stop rules:** on the first failed verification, stop the batch, alert P1, and do not continue. Never retry a failed delete blindly.
6. **Audit:** the batch, approvals and outcomes are kept in the activation log and the table; the hold and retention events are unaffected.

## What must be built later (not now)
- Migration 0134: `esign_vendor_deletions` table (append-only, service role) and `provider_copy_deleted_at` on the request. Numbering to be rechecked at the time.
- Adapter: a separate, narrowly named method that sends `permanently=true`, behind an explicit flag; the existing archive path stays as it is.
- A manual script with dry-run by default and an explicit `--execute --batch <id>` mode; never a cron job.
- Tests: precondition matrix, hold blocks, hash mismatch aborts, 404 verification, idempotence, webhook handling after deletion.
- Independent review (evidence and credential boundary).

## Data subject requests
An erasure request during the retention period is refused in writing and processing restricted (see recovery runbooks). At retention
expiry, deletion covers **both** copies: DocuSeal's (this workflow) and ours. The Object-Locked backup cannot be shortened before its retention date, so the backup
retention date must never exceed the approved policy period.
