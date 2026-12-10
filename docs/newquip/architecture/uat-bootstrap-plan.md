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
- Drift guard: `node scripts/newquip-uat-bootstrap/verify-manifest.mjs` exits 1 on any added, removed, renamed, reordered or edited migration, a wrong digest, 0095 in the apply list or on disk without being declared excluded, 0134-0140 not exactly once, inconsistent batch definitions, or broken 00461 ordering; it prints a visible WARNING while 0095 is on disk and excluded. Run it immediately before and after the apply. (Tamper-tested: a one-line edit to 0140 is detected.)

## 2. Pre-flight (read-only; run twice) - `scripts/newquip-uat-bootstrap/preflight.sql`
1. **Identity, twice** (once now, once immediately before the first migration): `get_project_url` and `get_project` for id `bsjxshhpsvdecwtevrer` must return `https://bsjxshhpsvdecwtevrer.supabase.co`, name `newquip-uat-test`, status ACTIVE_HEALTHY. Any other ref: STOP.
2. SQL P1-P8: database identity; no user relations outside platform schemas; public schema has 0 tables/functions/enums; no migration ledger rows; `auth.users`, `storage.objects`, `storage.buckets` all 0; production-only objects (`cin7_instances`, `organizations`, `newquip_quotes`, `org_members`) do not exist; roles anon/authenticated/service_role/postgres present.
3. Compare the two outputs; they must be identical and "empty". Any surprise: STOP and report.

## 3. Execution (after owner go-ahead, by the technical migration engineer)
**Tooling reality:** no `supabase` CLI session, DB password or direct connection is available. The only write path is the Supabase tool `apply_migration`, which takes the SQL text and records its **own timestamp as the ledger version** (the `name` is the manifest name). Consequences, binding on the executor:
- The ledger is compared **by NAME and APPLY ORDER only**; versions are ignored (`verify-ledger.mjs`, postflight V1). A later `supabase db push` expects file-prefix versions and will see a version mismatch (it would want to repair or re-apply): never run `db push`/`migration repair` on this project without owner review.
- **Byte fidelity:** the executor must read each file from disk (`supabase/migrations/<file>`) and pass its exact text to `apply_migration`: no re-typing, trimming, re-wrapping or summarising. Before each call compute `shasum -a 256 <file>` and compare with the manifest value printed by `next-batch.mjs`; if the tooling shows the text sent, hash that too. After each batch, the object inventory and function-definition hashes are compared with the PGlite replay of the same files (section 4, V3 and V9). **Any mismatch stops the run.**

Procedure checks before the first call (all must pass): `node scripts/newquip-uat-bootstrap/check-checkout.mjs <approved-40-char-sha>` (worktree clean, HEAD equals the SHA the independent reviewer approved, manifest verifies); `verify-manifest.mjs` passes (it prints a visible WARNING that 0095 is on disk and deliberately excluded).

Batching: **10 migrations per batch, 14 batches** (13 x 10, 1 x 5; defined in `manifest.json`; `node scripts/newquip-uat-bootstrap/next-batch.mjs <N>` prints the files, their sha256, and the exact gate and expected values).
1. **Every call passes the literal `project_id` `bsjxshhpsvdecwtevrer`** (never a variable, default, or "current project"); production `pnzwjqjovxxdikxtfngq` must never appear in any call.
2. **Before EACH batch:** (a) `get_project_url(project_id='bsjxshhpsvdecwtevrer')` must equal `https://bsjxshhpsvdecwtevrer.supabase.co`; (b) `execute_sql` on the same literal project: `select count(*), (select name from supabase_migrations.schema_migrations order by version desc limit 1) from supabase_migrations.schema_migrations`. The count must equal the number of files already applied (0 before batch 1, 10 before batch 2, and so on) and the last name must equal the manifest's `expectedLastNameAfter` for the previous batch. A production database would show far more rows. **Any mismatch: STOP, do not apply.** (Before batch 1 the ledger table does not exist: re-run preflight P2-P6.)
3. Apply the batch's files one at a time, in manifest order, each as its own `apply_migration` call with its exact file text and the manifest `name`. Record the result per migration.
4. **After the FIRST migration (0001), halt rule:** call `list_migrations` and confirm the recorded name and version (expect the manifest name with a timestamp version). Only continue if that matches the rule above; otherwise STOP and report.
5. After each batch, run the ledger query again (count and last name must equal `expectedCountAfter` / `expectedLastNameAfter`).
6. **Stop condition:** if any migration fails, STOP immediately. Do not continue or fix forward. Record the last applied migration, the exact error and leave the project as is. The owner decides (section 5).
7. After the last migration: post-flight (section 4).

## 4. Post-flight verification - `scripts/newquip-uat-bootstrap/postflight.sql`
Expected values (V2-V3, V9) come from the PGlite replay of the same manifest (`expected-inventory.json`): **tables 121, views 1, materialized views 0, functions 137, policies 56, triggers 78, indexes 278, enums 14, RLS-enabled tables 121; 135/135 migrations passed in 1.3 s**.
- V1 ledger: 135 rows, compared **by name and apply order only** (versions are apply_migration timestamps and are ignored): 0095 absent by name, 0131-0133 absent (any name not in the manifest fails), the names of 0134-0140 present once each; `verify-ledger.mjs` (`--partial N` for between-batch checks).
- V2 counts vs expected; V3 name inventories vs `expected-inventory.json` with `node scripts/newquip-db-rehearsal/compare-names.mjs live-names.json scripts/newquip-uat-bootstrap/expected-inventory.json` (exit 0 = identical). Differences caused by Supabase platform objects (extensions, default grants) are documented, not hidden.
- V4 RLS enabled on every public table (0 rows without RLS).
- V5 grants: `newquip_*` tables hold no privileges for anon/authenticated/PUBLIC (0 rows); list anon privileges and RLS-without-policy tables for the record. **Hosted Supabase applies default privileges to anon/authenticated in `public` (PGlite does not), so this is verified on the target, not assumed.**
- V6 0134: `is_org_member`/`is_org_admin` owner postgres, SECURITY DEFINER, anon=false, authenticated=true, service_role=true, no PUBLIC entry; anon call returns 42501. Also run `scripts/verify-0134/hosted-verification.sql` and `hosted-api-log-check.md` for the API-log part.
- V7 builder functions (0135-0140 guards) not executable by anon/authenticated/PUBLIC.
- **V8 schema only, no data:** a row-count sweep over ALL public tables must return 0 rows with data; `auth.users` 0; `storage.objects` 0; `storage.buckets` exactly 2: `org-logos` (public) and `newquip-quote-documents` (private).
- **V9 function-definition fidelity:** `md5(pg_get_functiondef)` for every public function on the target vs `expected-fndefs.json` (PGlite replay of the same files; 137 functions) with `compare-fndefs.mjs`. Together with V3 name inventories this is the evidence that the text applied equals the manifest. Any mismatch stops the run and goes to the independent reviewer; formatting-only differences between Postgres versions are reviewed from the full text, never accepted silently.
- **Existing SQL security tests** (`supabase/tests/*.test.sql`, 55 files; all transactional, roll back) are run against the target one file at a time via `execute_sql` or psql; baseline on PGlite is 53/55 (0058 and 0059 fail on PGlite lock-expiry timing with or without 0134; confirm they pass on real Postgres). **Builder checks:** `scripts/newquip-builder/db-test.mjs` (144 checks, PGlite) and `full-history-check.mjs`; the hosted equivalents are the V6/V7 queries plus the DML cases of db-test re-run inside a rolled-back transaction on the target. Results recorded as PASS/FAIL with the raw output in `scripts/newquip-uat-bootstrap/results/` (not yet created).
- Local evidence already in hand on RC-1 (PGlite): manifest replay 135/135; builder db-test 144/144; 0134 verify 16/16; `selftest-sql.mjs` exercises both SQL files.

## 5. Rollback and recovery
The target is empty and disposable (no real data); schema-only changes are not individually rolled back in the normal case.
- **Option A (clean): delete and recreate the project.** This yields a **NEW project ref**, so it needs **fresh owner approval** (a new project, new cost) and a new identity chain (project-url proof twice, the empty and not-production pre-flight) before any further step. Cost: published Supabase rates (about US$0.01344/hour at Micro, about US$10/month) are **unverified for this account** and proration on deletion is not verified; confirm on the billing page. Do not assume a replacement is covered by the existing approval.
- **Option B (owner-approved alternative on the same ref): drop the `public` schema contents and clear the ledger** (`drop schema public cascade; create schema public;` then restore the standard Supabase grants and delete the rows in `supabase_migrations.schema_migrations`, plus delete the two buckets). Caveat: hosted Supabase relies on default privileges that `drop schema public` removes; they must be restored exactly (`grant usage on schema public to anon, authenticated, service_role; alter default privileges ... `) and any residue (extensions, storage policy `org logos are publicly readable` on `storage.objects`, buckets) cleared by hand. Because this touches platform grants it needs explicit owner approval each time and a post-reset pre-flight identical to section 2.
- **Per-migration rollback** exists only for 0122, 0126, 0127 and 0134 (`supabase/rollback/*`); 0134's rollback restores anon/PUBLIC EXECUTE and is tested (db-test and `verify-0134`). Use it only for the 0134 rollback test (apply rollback, re-run V6, re-apply 0134).
- Migrations 0135-0140 have no rollback files by design (new tables/functions); undo = Option A or B.
- **Mid-failure:** stop, record last applied, do nothing else until the owner decides.
- **Restore point:** none needed (empty project). Before any later data load record a backup/PITR plan; hosted restore timing is unmeasured.

## 6. After the bootstrap: synthetic UAT data (separate step, needs the owner's explicit go-ahead for creating auth users)
- One synthetic org with a fixed UUID (e.g. `00000000-0000-4000-8000-0000000000a1`), name "NewQuip UAT (synthetic)"; NewQuip tenant configuration via `NEWQUIP_ORG_IDS` (profile `newquip`) on the UAT deployment.
- Identities: two Managers (Manager A, Manager B), one Estimator, one Rep, using clearly synthetic addresses at a domain Spark controls (for example `uat-manager-a@<spark-controlled-domain>`; the owner names the domain). Creating auth users is an auth-admin action: **flag: needs an approved path** (Supabase Auth admin API / dashboard "Add user" with auto-confirm, by the owner or with his explicit approval). No real people's emails, no production users. MFA enrolment for owner/admin roles will be done by the testers; email-code sign-in needs working outbound email, which is disabled: use the Supabase dashboard magic link or a test OTP path on this project only.
- Separation of duties (owner decision): self-approval stays disabled; Manager A submits, Manager B approves. `NEWQUIP_BUILDER_ALLOW_SELF_APPROVAL` stays unset.
- Data: synthetic customers/quotes only (the rehearsal `synthetic-seed.mjs` is the starting point); no production rows, no Cin7 credentials, no storage objects from production.
- Flags on the UAT deployment: email OFF (`NEWQUIP_PRODUCTION_EMAIL_ENABLED` unset, restricted policy), `NEWQUIP_CIN7_WRITES_ENABLED` unset, `NEWQUIP_TOOLBOX_QUOTE_WRITES_ENABLED` unset. `NEWQUIP_PINNED_TEMPLATE_ENABLED=true` on the UAT deployment ONLY, to verify pinned creation; it stays unset/false in production (owner instruction).

## 7. Risks and unproven items
- PGlite is not Supabase: hosted ownership, default privileges, extensions and real GoTrue/Storage behaviour are verified only on the target.
- Pre-existing SQL tests 0058/0059 fail on PGlite (timing); confirm on the target.
- Ledger versions: `apply_migration` records its own timestamp versions; the ledger is therefore compared by name and apply order only (section 3). The first-migration `list_migrations` check confirms this assumption before anything else is applied.
- Hosted backup/restore times, and the actual monthly charge and compute size, are not yet verified (to be confirmed on the Supabase billing page and reported).

### Hosted-difference risks (expect early failure; if it happens, STOP)
- **0012 creates a policy on `storage.objects`** (`org logos are publicly readable`). On PGlite the shim provides storage; on the hosted project `storage.objects` is owned by `supabase_storage_admin` and the migration runs as `postgres`. If the role cannot create the policy, 0012 fails early (migration 12 of 135). Expect this as the most likely early failure; do not work around it. Stop and report; the owner/reviewer decide the fix (it would be a change to a migration, so a new reviewed manifest).
- **Storage schema presence:** 0012 and 0115 insert into `storage.buckets`; they assume the `storage` schema and its tables exist (a new Supabase project has them). If absent they fail.
- Default privileges, extension versions and `pg_get_functiondef` formatting may differ from PGlite (V5, V9).

## 8. Pre-conditions before the apply (owner's list) and status
| Condition | Status |
|---|---|
| Responsible technical migration engineer and separate independent reviewer nominated and recorded | Recorded as nominated executor/reviewer in `docs/newquip/governance/migration-owner-and-review.md` section 6; named people still to be named by Anton |
| Target project identity verified twice | PENDING (run `get_project_url` twice, before apply) |
| Project confirmed empty and not production | PENDING (pre-flight SQL P1-P8) |
| Exact migration list and checksum order confirmed | DONE locally: manifest.json + verify-manifest.mjs (135, digest in manifest) |
| 0095 excluded by the tested method | DONE (manifest) |
| 0134-0140 included exactly once | DONE (enforced by generator and verifier) |
| Independent review of the execution and rollback plan | First review = CHANGES REQUIRED (8 fixes, this revision); short re-review PENDING. Execution remains NO-GO until it passes |
| Procedure checks (worktree clean, HEAD equals approved SHA) | PENDING (`check-checkout.mjs <sha>`) |
