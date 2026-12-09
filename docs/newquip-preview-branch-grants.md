# NewQuip hosted UI preview: Supabase Preview branch grants (branch-only)

Status: documentation of a **preview-only** arrangement. Nothing here is a migration, and **none of it is to be copied into production automatically**.

## Why grants were applied by hand

A Supabase Preview branch is created by replaying the parent's migration history into an empty database. The history creates tables, functions and policies but not the role
grants the parent project carries from its setup, so on a fresh branch `service_role` could not read or write any `public` table ("permission denied for table ...").
The preview therefore received a small, hand-applied grant set, written to match the parent project's pattern and then tightened.

## What was applied (branch only)

| Role | Tables | Functions |
|---|---|---|
| `anon` | none | only the four portal functions that migration 0147 grants (`portal_link_bundle`, `portal_link_pdf`, `portal_note_failed_attempt`, `portal_record_response`) |
| `authenticated` | `SELECT` only, on the tables the parent grants it and that also have an RLS policy; no `INSERT`/`UPDATE`/`DELETE`/`TRUNCATE` anywhere | `EXECUTE` on the non-trigger helper and report functions the parent grants it |
| `service_role` | `SELECT, INSERT, UPDATE, DELETE` on `public` tables, except the append-only tables, which keep exactly what their migration gave | `EXECUTE` on `public` functions except the `portal_*` ones |

Tables that keep their migration grants (insert/select, and update only where the migration says so): `newquip_indicative_price_snapshots`, `newquip_pricing_revisions`,
`newquip_quote_document_pdfs`, `newquip_response_evidence`, `newquip_response_links`, `newquip_response_reviews`, `newquip_write_confirmations`.

## Audit and tightening (2026-12-09)

- Row-level security is enabled on every `public` table (0 without).
- `anon` holds no table privilege; its only function privileges are the four portal functions, which are the by-design public customer-portal entry points.
- `authenticated` holds no write privilege.
- Excess removed: `SELECT` was revoked from `authenticated` on the 15 granted tables that have RLS enabled but no policy (they returned nothing; the privilege only invited a
  future policy to expose them), and `EXECUTE` was revoked from `authenticated` on every trigger function (triggers need no caller privilege).
- Organisation isolation: a signed-in user who is a member of no organisation sees 0 rows in `organizations` and `org_members` (tested in a rolled-back transaction).
- Seeding wrote only to this branch; the parent project's ledger and quotations were unchanged afterwards.

## Production

Production has its own grant state and its own release checklist (`docs/newquip-rc3-hosted-preview-and-release-checklist.md`). Do not apply this branch's grants there.
Whether production's `authenticated` role should lose its `SELECT` on policy-less tables and its `EXECUTE` on trigger functions is a separate, deliberate change (it belongs with
the 0141 line of work), not something this preview decides.

## Synthetic data on the branch

All users, customers, quotations, costs and the Project are invented. Product rows named `PREVIEW SYNTHETIC: ...` and package mappings `PREVIEW-*` exist only so the
application's own catalogue checks can pass; they are not Cin7 data. The Project was created through the application's own workflow using the watermarked TEST quotation
document and a staff-recorded synthetic acceptance with a placeholder evidence image. Nothing was emailed and nothing was sent to Cin7.
