# NewQuip RC-3: plan for backfilling issued PDFs into the database (migration 0148)

Status: plan and tooling only. Nothing has been run against any hosted database or Storage bucket.

## Why

With `NEWQUIP_PORTAL_DB_MODE=rpc` the public portal holds no service-role or Storage credential; it serves the issued PDF from a database copy through `portal_link_pdf`. Documents issued **after** 0148 get their copy at issue time. Documents issued **before** it have none, so in rpc mode their link would say the PDF is unavailable until they are copied.

## Scope (what is, and is not, copied)

Only documents that an emailed response link points at. The portal can serve nothing else, so superseded documents, test-only documents nobody was sent, and drafts are never copied. Per organisation, one at a time. Production holds a single-digit number of such documents today (the exact counts are in the private release notes, not in this public repository).

## Counts to take first (read-only, run by the owner or with the owner's approval)

```sql
select count(*)                                   as documents_total              from newquip_quote_documents where org_id = :org;
select count(distinct document_id)                as documents_with_a_link        from newquip_response_links where org_id = :org;
select count(*) filter (where revoked_at is null and expires_at > now()) as links_live_now from newquip_response_links where org_id = :org;
select count(*)                                   as copies_already_present       from newquip_quote_document_pdfs where org_id = :org;   -- after 0148 only
```

## Procedure

1. 0148 applied and verified (`portal_link_pdf` executable by `anon`, no table grants for `anon` or `authenticated`, `service_role` insert and select only).
2. **Dry run** (default; reads Storage, recomputes every SHA-256 against the hash recorded at issue, writes nothing):
   `SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... npx tsx scripts/newquip-pdf-backfill.ts --org <organisation uuid>`
   The keys are set in that shell only, never in a file, a chat or a log. Output is counts and document ids only: never file bytes, tokens or keys.
3. Review: `wouldCopyOrCopied` equals the number of linked documents lacking a copy; `hashMismatches` and `failures` are 0. A mismatch means the stored file is not the file that was issued: stop, do not copy, investigate.
4. **Apply** only with the owner's explicit approval of those numbers:
   `... npx tsx scripts/newquip-pdf-backfill.ts --org <uuid> --apply --expect-copy <N>`
   It re-runs the dry run first and refuses unless the count still equals `N` and nothing mismatches or fails.
5. Verify: the "copies already present" count equals the expected total; for every copied document `sha256` in the table equals the document's `content_hash`.
6. Preview test of rpc mode (a preview deployment of the portal with `NEWQUIP_PORTAL_DB_MODE=rpc` and no service-role key) on a link created for a test quotation.
7. Only after step 6 and a further explicit approval: production switch to rpc, then remove the service-role key from the portal project. Rollback of the switch is unsetting the variable, which restores the existing service path as long as the key has not been removed yet.

## Controls against accidental disclosure

* The copy table is not readable by `anon` or `authenticated` at all, and has no policy; the only reader is `portal_link_pdf`, which requires the link id **and** the link's secret hash, the environment, a live (unrevoked, unexpired) link, and returns only the document that link was issued for. A copy existing is therefore not, by itself, a disclosure.
* The copy is write-once and carries the issued SHA-256; the portal re-verifies the bytes against the document hash before serving.
* The backfill never widens what a link can reach: it copies bytes for documents that already have a link, and creates no link and no access.
* The script needs `--org`, defaults to a dry run, and `--apply` needs the exact approved count. It never prints content, tokens or keys.
* `service_role` can insert and select but not update, delete or truncate the table.
