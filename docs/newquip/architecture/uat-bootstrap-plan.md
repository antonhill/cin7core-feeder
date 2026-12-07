# NewQuip UAT test project: schema-and-functions-only bootstrap plan

Status: PREPARATION ONLY (2026-12-07). Nothing has been applied to any Supabase project. Target: Supabase project `bsjxshhpsvdecwtevrer` ("newquip-uat-test", org Spark, eu-west-1) and no other. Production is `pnzwjqjovxxdikxtfngq` ("cin7toolbox") and must never be a target.
Branch: `feature/newquip-rc-1-integration` (builder 2eaf4869 + 0134 revoke be976369 + rehearsal tooling + governance docs; e-sign NOT included).
Approval basis: owner message of 7 Dec 2026 ("schema and functions only"; no customer records, production users, Cin7 credentials or storage files).

## 1. What will be applied (manifest)
- `scripts/newquip-uat-bootstrap/manifest.json`: **135 migrations**, first `0001_canonical_schema.sql`, last `0140_newquip_builder_publish_integrity.sql`, per-file sha256, order, and a manifest digest (`digestSha256`, printed by `verify-manifest.mjs`).
- **Order is byte-wise, not numeric.** `00461_reconstruct_push_jobs.sql` sorts before `0046_...` and `0058` needs `push_jobs` from `00461` (a numeric loop fails 0058; evidence: `scripts/newquip-db-rehearsal/results/bootstrap-numeric.json`). The Supabase CLI / `supabase db push` order is byte-wise; an ad-hoc loop must use `LC_ALL=C sort` on full file names.
- **0095 excluded** (`0095_seed_lbl_warehouse_performance_scorecard.sql`: another customer's reference data). Tested method: replay with and without it gives identical object names and counts (`bootstrap-bytewise.json` vs `bootstrap-bytewise-with0095.json`); it is data-only and nothing depends on it. The target ledger therefore has a deliberate gap at 0095. Do NOT mark it applied.
- **Version gaps (expected):** 0073, 0118, 0119 have no file (owner: 0118/0119 do not exist); 0131-0133 are reserved for e-sign and intentionally absent. 0134-0140 each appear exactly once (enforced by the generator and verifier).
- Rollback files exist only for 0122, 0126, 0127, 0134 (`supabase/rollback/`).
- Drift guard: `node scripts/newquip-uat-bootstrap/verify-manifest.mjs` exits 1 on any added, removed, renamed, reordered or edited migration, a wrong digest, 0095 in the apply list, 0134-0140 not exactly once, or broken 00461 ordering. Run it immediately before and after the apply. (Tamper-tested: a one-line edit to 0140 is detected.)

## 2. Pre-flight (read-only; run twice) - `scripts/newquip-uat-bootstrap/preflight.sql`
1. **Identity, twice** (once now, once immediately before the first migration): `get_project_url` and `get_project` for id `bsjxshhpsvdecwtevrer` must return `https://bsjxshhpsvdecwtevrer.supabase.co`, name `newquip-uat-test`, status ACTIVE_HEALTHY. Any other ref: STOP.
2. SQL P1-P8: database identity; no user relations outside platform schemas; public schema has 0 tables/functions/enums; no migration ledger rows; `auth.users`, `storage.objects`, `storage.buckets` all 0; production-only objects (`cin7_instances`, `organizations`, `newquip_quotes`, `org_members`) do not exist; roles anon/authenticated/service_role/postgres present.
3. Compare the two outputs; they must be identical and "empty". Any surprise: STOP and report.

## 3. Execution (after owner go-ahead, by the technical migration engineer)
1. `verify-manifest.mjs` passes on a clean checkout of the RC-1 branch at the commit the reviewer approved.
2. Apply the manifest files in manifest order, one migration per transaction, via the approved Supabase path for this one project (the Supabase tool `apply_migration`, with the file's exact SQL and the manifest `name`, which records the ledger version/name; or `supabase db push` with the project linked to this ref only, after proving the link twice). Record start/end time and result per migration.
3. **Stop condition:** if any migration fails, STOP immediately. Do not continue, do not "fix forward". Record the last applied migration, the exact error, and leave the project as is. The owner decides: roll back (section 5) or recreate.
4. After the last migration: run the post-flight (section 4).

## 4. Post-flight verification - `scripts/newquip-uat-bootstrap/postflight.sql`
Expected values come from the PGlite replay of the same manifest (`expected-inventory.json`): **tables 121, views 1, materialized views 0, functions 137, policies 56, triggers 78, indexes 278, enums 14, RLS-enabled tables 121; 135/135 migrations passed in 1.3 s**.
- V1 ledger: 135 rows, 0095/0131-0133 absent, 0134-0140 once each; ledger text vs manifest with `verify-ledger.mjs` (version, name, byte-wise order).
- V2 counts vs expected; V3 name inventories vs `expected-inventory.json` with `node scripts/newquip-db-rehearsal/compare-names.mjs live-names.json scripts/newquip-uat-bootstrap/expected-inventory.json` (exit 0 = identical). Differences caused by Supabase platform objects (extensions, default grants) are documented, not hidden.
- V4 RLS enabled on every public table (0 rows without RLS).
- V5 grants: `newquip_*` tables hold no privileges for anon/authenticated/PUBLIC (0 rows); list anon privileges and RLS-without-policy tables for the record. **Hosted Supabase applies default privileges to anon/authenticated in `public` (PGlite does not), so this is verified on the target, not assumed.**
- V6 0134: `is_org_member`/`is_org_admin` owner postgres, SECURITY DEFINER, anon=false, authenticated=true, service_role=true, no PUBLIC entry; anon call returns 42501. Also run `scripts/verify-0134/hosted-verification.sql` and `hosted-api-log-check.md` for the API-log part.
- V7 builder functions (0135-0140 guards) not executable by anon/authenticated/PUBLIC; V8 still no data (0 auth users, 0 storage objects, 0 quotes).
- **Existing SQL security tests** (`supabase/tests/*.test.sql`, 55 files; all transactional, roll back) are run against the target one file at a time via `execute_sql` or psql; baseline on PGlite is 53/55 (0058 and 0059 fail on PGlite lock-expiry timing with or without 0134; confirm they pass on real Postgres). **Builder checks:** `scripts/newquip-builder/db-test.mjs` (144 checks, PGlite) and `full-history-check.mjs`; the hosted equivalents are the V6/V7 queries plus the DML cases of db-test re-run inside a rolled-back transaction on the target. Results recorded as PASS/FAIL with the raw output in `scripts/newquip-uat-bootstrap/results/` (not yet created).
- Local evidence already in hand on RC-1 (PGlite): manifest replay 135/135; builder db-test 144/144; 0134 verify 16/16; `selftest-sql.mjs` exercises both SQL files.

## 5. Rollback and recovery
The target is empty and disposable (no real data); schema-only changes are not individually rolled back in the normal case.
- **Preferred rollback: delete and recreate the project** (pause/delete via the Supabase tool or dashboard, `create_project` again, then re-run pre-flight). Cost: a project deleted early in the billing month is prorated hourly (published rate US$0.01344/hour at Micro, about US$10/month); recreating restarts the hourly meter. Net extra cost is small (cents to a few dollars) but must be confirmed on the billing page; this needs no new owner approval only if the owner has approved a replacement project, otherwise ask.
- **Per-migration rollback** exists only for 0122, 0126, 0127 and 0134 (`supabase/rollback/*`); 0134's rollback restores anon/PUBLIC EXECUTE and is tested (db-test and `verify-0134`). Use it only for the 0134 rollback test (apply rollback, re-run V6, re-apply 0134).
- Migrations 0135-0140 have no rollback files by design (new tables/functions); undo = drop and recreate the project.
- **Mid-failure:** stop, record last applied, do nothing else until the owner decides.
- **Restore point:** none needed (empty project). Before any later data load, record a backup/PITR plan; hosted restore timing is still unmeasured (open item).

## 6. After the bootstrap: synthetic UAT data (separate step, needs the owner's explicit go-ahead for creating auth users)
- One synthetic org with a fixed UUID (e.g. `00000000-0000-4000-8000-0000000000a1`), name "NewQuip UAT (synthetic)"; NewQuip tenant configuration via `NEWQUIP_ORG_IDS` (profile `newquip`) on the UAT deployment.
- Identities: two Managers (Manager A, Manager B), one Estimator, one Rep, using clearly synthetic addresses at a domain Spark controls (for example `uat-manager-a@<spark-controlled-domain>`; the owner names the domain). Creating auth users is an auth-admin action: **flag: needs an approved path** (Supabase Auth admin API / dashboard "Add user" with auto-confirm, by the owner or with his explicit approval). No real people's emails, no production users. MFA enrolment for owner/admin roles will be done by the testers; email-code sign-in needs working outbound email, which is disabled: use the Supabase dashboard magic link or a test OTP path on this project only.
- Separation of duties (owner decision): self-approval stays disabled; Manager A submits, Manager B approves. `NEWQUIP_BUILDER_ALLOW_SELF_APPROVAL` stays unset.
- Data: synthetic customers/quotes only (the rehearsal `synthetic-seed.mjs` is the starting point); no production rows, no Cin7 credentials, no storage objects from production.
- Flags on the UAT deployment: email OFF (`NEWQUIP_PRODUCTION_EMAIL_ENABLED` unset, restricted policy), `NEWQUIP_CIN7_WRITES_ENABLED` unset, `NEWQUIP_TOOLBOX_QUOTE_WRITES_ENABLED` unset. `NEWQUIP_PINNED_TEMPLATE_ENABLED=true` on the UAT deployment ONLY, to verify pinned creation; it stays unset/false in production (owner instruction).

## 7. Risks and unproven items
- PGlite is not Supabase: hosted ownership, default privileges, extensions and real GoTrue/Storage behaviour are verified only on the target.
- Pre-existing SQL tests 0058/0059 fail on PGlite (timing); confirm on the target.
- The ledger names/versions are taken from file names; if the CLI records them differently the ledger comparison will show it.
- Hosted backup/restore times, and the actual monthly charge and compute size, are not yet verified (to be confirmed on the Supabase billing page and reported).

## 8. Pre-conditions before the apply (owner's list) and status
| Condition | Status |
|---|---|
| Responsible technical migration engineer and separate independent reviewer nominated and recorded | Recorded as nominated executor/reviewer in `docs/newquip/governance/migration-owner-and-review.md` section 6; named people still to be named by Anton |
| Target project identity verified twice | PENDING (run `get_project_url` twice, before apply) |
| Project confirmed empty and not production | PENDING (pre-flight SQL P1-P8) |
| Exact migration list and checksum order confirmed | DONE locally: manifest.json + verify-manifest.mjs (135, digest in manifest) |
| 0095 excluded by the tested method | DONE (manifest) |
| 0134-0140 included exactly once | DONE (enforced by generator and verifier) |
| Independent review of the execution and rollback plan | PENDING (separate reviewer agent) |
