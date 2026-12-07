# NewQuip dedicated-database rehearsal

Status: rehearsal artefacts only. **Nothing here has touched any hosted Supabase, Vercel or Cin7 system, and no purchase, project, branch or migration has been made or applied anywhere.**
Branch `feature/newquip-dedicated-db-rehearsal`, based on `fix/newquip-approved-customer-address-refresh` (PR #302 stack head `e70abbd9` plus 5 commits including migration 0130, which is applied to production but not yet on GitHub).
Decision gate for the owner on 15 Dec: section 8.

Everything is under `scripts/newquip-db-rehearsal/`. Reproduce with:

```bash
mkdir -p /scratch/pg && cd /scratch/pg && npm init -y && npm i @electric-sql/pglite   # scratch dir, NOT the repo (PGlite 0.6.1 = PostgreSQL 19-series wasm)
export PGLITE_DIR=/scratch/pg
node scripts/newquip-db-rehearsal/bootstrap.mjs                       # section 1
node scripts/newquip-db-rehearsal/run-sql-tests.mjs                   # section 2 (add --tick-patch for the clock-corrected run)
node scripts/newquip-db-rehearsal/transfer/dry-run.mjs [--scale 10]   # section 3
node scripts/newquip-db-rehearsal/storage/storage-selftest.mjs        # section 5
```

## 1. Schema bootstrap on PGlite

`shim/supabase-compat.sql` + every migration in order, into an empty in-process Postgres. Per-migration pass/fail, timing, object names: `results/bootstrap-*.json`.

**Which migrations are replayed.** The stack and `origin/main` have diverged: main has 0121, 0124, 0125 (and their tests) that the stack lacks; the stack has the NewQuip 0107-0130 migrations that main lacks. Production has applied both, so a rehearsal of the stack alone would not be a rehearsal of the production schema. The tool therefore replays the stack's 126 files **plus** the 3 files that exist only on `origin/main` (read with `git show`, nothing checked out) = 129 files, **minus 0095** = **128 replayed**. `REHEARSAL_EXTRA_REF=none` replays the working tree only (126 files, 125 replayed, 125/125 pass, 113 tables).

**Why 0095 is excluded, and that it does not matter.** 0095 seeds the "Lights by Linea - Warehouse Performance" scorecard definition (another customer's reference data). Replaying with 0095 included (`--include-0095`) gives 129/129 pass and **identical object counts and identical object names** (tables, views, functions, policies, triggers: zero differences). 0092-0094, which create the scorecard tables, pass and their tables exist. 0095 is data-only, so nothing later depends on it. Consequence for the real project: the migration ledger will have a gap at 0095 unless it is recorded as applied (`supabase migration repair`); record that decision deliberately.

**Ordering finding (real, worth knowing).** Two files have 5-digit prefixes: `00461_reconstruct_push_jobs.sql` and `00521_reorder_report_net_on_order.sql`. Byte-wise order (what shell globs, Go `Glob` and so the Supabase CLI produce) runs `00461` *before* `0046_`, and `0058_job_locks` needs `push_jobs` created by `00461`. Replaying in "numeric" order (`--order numeric`) fails exactly one migration: `0058_job_locks.sql: relation "push_jobs" does not exist`. The dedicated project must be bootstrapped with byte-wise ordering (`supabase db push`/`db reset` do; a hand-written loop sorting numerically would not).

| Result | Value |
|---|---|
| Migrations replayed / passed / failed (byte-wise, 0095 excluded) | **128 / 128 / 0** |
| Wall time (whole bootstrap incl. shim, PGlite in Node) | about 1.2-4 s (first run includes wasm start-up; slowest migrations: 0101 ~100 ms, 0110 ~50 ms) |
| Public tables / views / functions / policies / triggers / indexes | **114 / 1 / 126 / 56 / 65 / 261** (14 enum types; RLS enabled on all 114 tables) |
| Numeric-order replay | 127 / 128 (0058 fails as above) |
| With 0095 | 129 / 129, identical object names |

**Comparison with the production ledger (documentation-only; production was not queried).** Migration file numbers present: 0001-0130 except 0073, 0118, 0119 (no files; the owner states 0118/0119 do not exist; 0073 also has no file in this repo and I have not verified how the ledger treats it) and 0095 (skipped here). 0131-0133 are reserved for e-sign, 0134 is proposed for the anon-revoke migration (separate branch). The rehearsal therefore reproduces the schema production should have *if* the ledger equals "every file through 0130". That is an assumption, not a verified fact. To close it, a human with approval runs the five read-only catalog SELECTs in the header of `compare-names.mjs` on production and feeds the JSON to `node scripts/newquip-db-rehearsal/compare-names.mjs live-names.json`; it prints only-in-live / only-in-rehearsal names per object kind. Not run.

**Shim assumptions (every place PGlite differs from hosted Supabase).** Also listed at the top of `shim/supabase-compat.sql`.
1. Roles `anon`, `authenticated`, `service_role` (BYPASSRLS), `authenticator` are created as stubs; the session user is a superuser named `postgres`.
2. Hosted Supabase's default privileges (new public tables/functions/sequences granted to anon, authenticated, service_role) are reproduced with `ALTER DEFAULT PRIVILEGES`. The existing tests' own comment says a bare local CLI database does *not* have table grants; this shim is closer to hosted than to that.
3. `auth.users` is a stub (id, email, encrypted_password, timestamps, metadata); real GoTrue has about 35 columns, identities, sessions, MFA tables and triggers. `auth.mfa_factors` is an empty stub.
4. `auth.uid()/role()/jwt()/email()` copy the real definitions (read the `request.jwt.claims` GUC).
5. `storage.buckets` / `storage.objects` are stubs with RLS on; no storage API or triggers.
6. No extensions: no migration runs `CREATE EXTENSION` (verified by grep). pg_cron, pg_net, vault, pg_graphql, realtime publications and event triggers are not present. Anything the hosted platform adds that the migrations silently rely on would be invisible here.
7. PGlite is a single-connection wasm PostgreSQL 19-series build, not the managed PG 15/17 build. Planner behaviour, performance, locking and concurrency are **not** representative. This rehearsal proves the SQL replays and the logic is right; it proves nothing about production timing.

## 2. Repo SQL test suite on PGlite

`run-sql-tests.mjs` runs `supabase/tests/*.test.sql` one file at a time in CI order (byte-wise glob), each file transactional exactly as under psql. 55 files: the stack's 51 plus the 4 that exist only on main (`0074_replace_purchase_detail`, `0121`, `0124`, `0125`).

| Run | Files passed | Failed |
|---|---|---|
| As-is (`results/sql-tests.json`) | **53 / 55** | `0057_sync_locks`, `0058_job_locks` (0059 fails intermittently, same cause) |
| `--tick-patch` (`results/sql-tests-tickpatch.json`) | **55 / 55** | none |

The three failures are a PGlite clock artefact, not a defect: PGlite's `clock_timestamp()` has 1 ms resolution (measured: 2000 of 2000 consecutive calls returned the same value) and these tests assert that a later `clock_timestamp()` is strictly greater. `--tick-patch` inserts a 20 ms `pg_sleep` before the expiry statements in an in-memory copy of those three files (repo files untouched) and all three pass, which is the evidence that nothing else is wrong. On a real Postgres they pass in CI today. I am reporting the as-is failures as failures; the patched run is supporting evidence only.

Test-copy finding: the stack's copy of `0092_warehouse_performance_scorecard.test.sql` is the pre-0121 version and **fails against the combined schema** (`scorecard_reviews_final_has_score`, added by main's 0121); main's copy of that test was updated. The runner takes main's copy for any test the stack never touched but main changed (detected by git blob id; 0092 is the only one). When the stack and main are merged, the main version wins naturally; no action beyond being aware of it.

What cannot be proven here: tests ran as superuser with permissive default privileges, so a "permission denied" assertion passes if the migration revokes explicitly (they do) but a missing hosted-only grant would not show. No test exercises GoTrue, Storage API, PostgREST (including `/rest/v1/rpc` exposure), realtime or cron.

## 3. Data-transfer plan and measured dry run

### Design (`transfer/copy-org.mjs`, `transfer/manifest.mjs`)
- **Scope** is one organisation id (a parameter; the NewQuip constant lives in `src/newquip/access.ts` as `NEWQUIP_POC_ORG_IDS`; tests use synthetic ids). The org id is **preserved**, so that constant, `isNewquipOnlyUser`, and every stored reference remain valid in the new project.
- **Every public table is classified** in the manifest as `core` (42 NewQuip/projects/approvals/roles tables), `reference` (organizations, org_members, cin7_instances, activity_log, org_member_module_audit), `ops` (po/quote/stock-transfer creation claims = Cin7 write idempotency evidence, plus Toolbox `quotes`/`quote_lines` because `projects.quote_id` references them), `cache_small` (uoms, categories, products, price_tiers, customers+addresses+contacts, suppliers+..., sync state; optional, default is to copy so the UI works at once), `cache_large` (sales, purchases and their lines, availability, production, assembly; default is **re-sync from Cin7 after cut-over**, optional copy), or `excluded` with a reason (job queues, locks, rate limits, billing tokens, import tooling, `super_admins` (platform-wide), all LBL warehouse scorecard tables). **The tool refuses to run if the database contains a public table the manifest does not classify.** That guard already paid for itself during the rehearsal: it caught `scorecard_review_events` (migration 0121) as new.
- **Row filter:** `org_id = $1` (`organizations`: `id = $1`).
- **Mechanics:** source read inside one `REPEATABLE READ READ ONLY` transaction (consistent snapshot); target written in **one atomic transaction** with `SET LOCAL session_replication_role = replica` (skips the repo's immutability/guard triggers and FK enforcement so rows are copied verbatim, including original `created_at` and append-only history; FKs are re-verified explicitly afterwards). Rows travel as `to_jsonb(row)` batches of 500 and are inserted with `jsonb_populate_recordset(null::table, ...)`, so types (enums, jsonb, numeric, timestamptz microseconds) round-trip exactly. Tables are inserted in FK order; the cycles (`projects`<->`project_variations`, `newquip_quotes`<->`projects`, claim self-reference) are broken by name, which is safe because FKs are re-checked.
- **Preflight (read-only, aborts on any problem):** schema parity (column names and types) for every selected table; source and target table lists equal; no unclassified table; target completely empty; organisation exists; all `org_members.user_id` already exist in target `auth.users` (real run) so members are never silently dropped.
- **Verification inside the transaction, commit only if all pass:** per table, row count and an order-independent checksum (`md5` of sorted per-row `md5(to_jsonb(row))`) on the source (filtered) versus the target (whole table); FK orphan scan over every copied FK, including references to parents that were *not* copied (reported as dangling); every non-selected table must still be empty. Any mismatch rolls the whole target back, leaving it empty and re-runnable.
- **Credentials:** `cin7_instances.application_key_encrypted` and `_uat` are copied as opaque text, never decrypted. The app encrypts them with AES-256-GCM using the `ENCRYPTION_KEY` env var (`src/cin7/crypto.ts`): **the new deployment must run with the same `ENCRYPTION_KEY`, or every Cin7 connection is unreadable.** This is a hard cut-over prerequisite, not an optional detail.
- **No sequences/identity columns exist** in the schema (checked), so there is nothing to reset; no bytea columns.
- The real-run driver interface is `{query(sql, params), exec(sql)}`; PGlite satisfies it. A `node-postgres` adapter for the live source/target is **not written or tested here** (it would need real connection strings; not permitted).
- Open assumption to verify on a scratch project before cut-over: that the hosted `postgres` role may `SET session_replication_role` (Supabase documents this for data loads). Fallback: `ALTER TABLE ... DISABLE TRIGGER USER` per table, which the owner role may do.

### Measured dry run (PGlite, synthetic data only, `results/transfer-dry-run*.json`)
Source: two orgs. Org A (NewQuip-like): 20 quotes, 52 customers, 88 approvals, 170 approval events, 17 claims, 20 projects (60 stages), 8 roles, 5 members (one of them also a member of org B), 1 Cin7 instance with ciphertext-shaped credentials, 60 activity rows, plus one generic row in 79 other org tables where a valid row could be built. Org B ("canary" org): 8 quotes, 40 customers, 30 approvals, 50 events, 6 claims, 3 further members, text everywhere containing the marker `ORGB-CANARY`.

| Scale | Org A rows copied | Total (preflight+copy+verify) | Copy | Verify | All checks |
|---|---|---|---|---|---|
| x1 (spec volumes) | 484 | **~100 ms** | 35 ms | 38 ms | pass |
| x10 | 4,327 | ~300 ms | 154 ms | 106 ms | pass |
| x100 | 42,757 | ~2.4 s | 1.6 s | 0.76 s | pass |

(Source bootstrap 0.8-1.2 s, target bootstrap about the same, seeding 0.2 s.) Org A held rows in 53 of the 66 copied tables; 13 tables could not be given a synthetic row by the generic filler (CHECK constraints: fx rates, variations, claim lines, package mappings, pricing revisions, quote sends, response links/evidence, and similar), so for those the copy is proven for structure and FK order but **not for row content**. That is a gap in the synthetic data, not in the tool; the real source will exercise them and the checksum will report any problem.

Checks (all pass, 17 per run), each also designed to fail when it should:
- positive control: the leak detector, pointed at the *source*, finds org B (89 org-scoped tables with foreign rows, 159 tables with the canary), so a clean result on the target is meaningful;
- **leak test:** after the copy, all 102 org-scoped tables contain only org A rows; a text scan of **every row of every table** finds neither org B's id nor `ORGB-CANARY`; `organizations` has exactly 1 row; `org_members` has no org B rows; target `auth.users` contains only org A's members (the user shared with org B is copied once, org B's membership is not); org-B-only users are absent;
- credential columns byte-identical to source;
- negative tests leave the target empty: missing auth users blocks the copy; a deliberately tampered row is caught by the checksum and rolled back; unknown org refused; second run into a populated target refused; an unclassified new table blocks the copy;
- triggers still enforce after the copy (an UPDATE on `approval_events` is rejected), and `session_replication_role` is back to `origin`;
- `cache_large`/excluded tables stay empty; the default tiers (no caches) copy 419 rows and leave `customers` empty.

Limits: synthetic volumes, a local single-connection database, no network latency, no concurrent writers. Real timings will be dominated by network round-trips (about 66 tables, a few hundred statements) and will be seconds to low minutes, not milliseconds; this must be re-measured on a disposable scratch project before the gate.

## 4. User-authentication plan (no execution)

**How login works today (read from code).**
- Sign-in is **email one-time code only. There are no passwords.** `src/app/login/page.tsx` and `src/app/newquip/login/page.tsx` call `supabase.auth.signInWithOtp({ email, options: { shouldCreateUser: false } })` then `verifyOtp({ email, token, type: "magiclink" })`; `/newquip/login/complete` finishes server-side.
- Users are created by invitation: `auth.admin.inviteUserByEmail` (`/settings/members`, `/admin`) or `auth.admin.createUser({ email, email_confirm: true })` (`newquip-grower/team-actions.ts`). `shouldCreateUser: false` means a person who is not already in `auth.users` cannot sign in at all.
- **MFA:** TOTP (`auth.mfa.*`). `src/middleware.ts` forces an `aal2` challenge (`/mfa-challenge`) for anyone with a verified factor, and forces *enrolment* (`/settings/security?mfa=required`) for super-admins and for org owners/admins of an org with write access. Email-code sign-in alone only proves `aal1`.
- Membership is `org_members(org_id, user_id -> auth.users.id)`; `org_functional_roles` and other tables store `user_id` and email as plain uuid/text with no FK; the active org is a cookie.

**What breaks on a move to a new project.** (1) Every session: auth cookies are named for the project ref and the JWT secret differs, so everyone is signed out once. (2) TOTP secrets cannot be exported through any supported API, so every owner/admin (and any user who enrolled) must re-enrol an authenticator after cut-over, and the middleware will force it for privileged users. (3) `org_members.user_id` and other stored user ids break unless the **same UUIDs** exist in the new `auth.users`. (4) Outbound email: OTP codes are sent by the new project's mailer. The default Supabase SMTP is heavily rate-limited and the OTP template must contain the code (`{{ .Token }}`); custom SMTP, sender domain, template and redirect/site URLs must be configured identically in the new project *before* anyone tries to log in. (5) `super_admins` is platform-wide and deliberately not copied: decide who administers the new project and re-grant explicitly.

**Options.**
| Option | What | Verdict |
|---|---|---|
| A. Recreate the users in the new project with the **same ids** (Admin API `createUser` with `id`, `email`, `email_confirm: true`), no invite emails; users simply sign in with a code | There is no password to migrate, so nothing is lost. Same ids keep every `user_id` valid and the org-id constant valid. Users get a normal email code. | **Recommended.** `id` acceptance by the GoTrue admin endpoint must be confirmed on a scratch project (I believe it is accepted but did not verify; do not rely on this). Fallback if refused: direct `INSERT INTO auth.users`/`auth.identities` as the owner role with the same ids, or remap ids in one transaction (higher risk). |
| B. Re-invite (`inviteUserByEmail`) | New ids, so all `user_id` references must be remapped; sends invitation emails; only worth it if ids cannot be preserved. | Fallback only. |
| C. Export `auth.users` with password hashes / forced password reset | There are no passwords in this app; irrelevant. | Rejected. |

**Scale.** `org_members` is about 8 rows across the whole database, so the NewQuip set is a handful of people: the whole user move is a few minutes and a single call each.

**Cut-over steps (auth part).** Before the window: create the new project, apply schema, configure SMTP/template/URLs/MFA settings identically, create the users with the same ids, send a test code to an internal address, set the same `ENCRYPTION_KEY`. In the window: after the data copy the preflight confirms every member exists. After: users sign in with a code; owners/admins re-enrol TOTP. **Rollback:** nothing in the old project is modified by any step, so rollback is "point the Vercel environment variables back at the old project and redeploy". The cost is that anything written to the new project after cut-over is lost, which is why the window must freeze writes and the rollback decision must be made before reopening to users.

## 5. Storage recovery procedure

**Buckets and objects used by the code** (grep `.storage.from(` and migrations inserting into `storage.buckets`; no other buckets exist):
| Bucket | Visibility | Object path | Integrity |
|---|---|---|---|
| `newquip-quote-documents` | private, service role only (migration 0115) | `<orgId>/<quoteId>/r<revision>-v<version>.pdf` (`src/lib/newquip-quotes/document-store.ts`) | `newquip_quote_documents.content_hash` (SHA-256 hex) and `byte_size`; every read recomputes SHA-256 and refuses on mismatch; `storage_path` is unique; documents are immutable and never upserted (`upsert: false`); the customer portal (`src/lib/newquip-portal/store.ts`) re-verifies the same hash before serving an acceptance copy |
| `org-logos` | public (migration 0012) | `<orgId>/logo.<ext>` (upsert allowed) | none recorded; compare source versus copy by hash. **`organizations.logo_url` stores the full public URL including the project ref**, so it points at the old project after the data copy and must be rewritten (`rewriteLogoUrl`) |

**Procedure** (`storage/storage-recovery.mjs`; logic only, pointed at an in-memory fake in the self-test; `supabaseRestDriver` is untested and not run):
1. **Audit source (read-only):** build the expected list from the database (documents of the org + logo), download each, check SHA-256 and size against the DB, and list the bucket prefix to find orphans (objects no row describes) and missing objects.
2. **Backup (optional but recommended before the window):** `backupToDir` writes verified objects and a manifest to a local directory; corrupt or missing objects are flagged in the manifest and never written.
3. **Copy:** for each expected object, download from source; **refuse to copy (fail closed) if the bytes do not match the DB hash/size**; if the target already holds an identical object skip it (resumable), if it holds a *different* object report a conflict and leave it; upload with `upsert: false`; **download it back and compare the hash** (catches truncated uploads); report copied / skipped / corrupt / missing / conflict / verify-failed.
4. **Verify target:** run the audit against the target; expect zero missing, zero mismatches, and the same orphan list as the source.
5. **Rewrite `organizations.logo_url`** to the new project host.
6. **Restore** (target loss or rollback): `copyObjects(dirDriver(backupDir), target, expected)` re-uploads from the offline backup with the same checks.

**Self-test** (`storage-selftest.mjs`, 14/14 pass): 12 synthetic PDFs plus a logo; healthy copy verified; re-run idempotent; one corrupted source object detected and not copied, one missing, one orphan; truncated upload caught by read-back; a pre-existing different object is a conflict and is untouched; upload failure then resumed run completes; backup manifest flags corrupt/missing; restore from a clean backup reproduces all objects; logo URL rewrite. **Not tested:** the real Storage REST driver, large objects, rate limits, bucket creation (the buckets are created by migrations 0012/0115, so the new project gets them from the schema bootstrap).

## 6. Cut-over runbook, downtime estimate and rollback (plan, not executed)

| Step | Estimate | Notes |
|---|---|---|
| T-7 days: create project (owner approval + purchase), bootstrap schema with `supabase db push`, configure auth (SMTP, OTP template, URLs, MFA), create buckets via migrations | owner time | disposable first; a full rehearsal on the real new project with a *copy* of real data is the real test |
| T-1 day: dry run of copy + storage audit against real source (read-only on source) | 1 h | measures real timings |
| T-0: freeze writes (maintenance flag / Vercel deployment paused for NewQuip, disable crons that touch the org) | 5 min | |
| Final `copy-org` + checksum verification | seconds to a few minutes | local measure is about 2.4 s for 42k rows; real network will be slower |
| Storage copy + verify + logo URL rewrite | about 1-2 min per 100 documents (estimate) | |
| Create users (same ids), set env vars (`NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, same `ENCRYPTION_KEY`) for the main app **and the separate portal project**, redeploy | 10-15 min | Cin7 writes and Production email stay OFF unless the owner says otherwise |
| Smoke test (login by code, open a quote, download a PDF, run the SQL leak query) | 15 min | |
| **Planned write-freeze window** | **about 45-60 minutes; the data copy itself is under 10 minutes** | an estimate from local timings plus judgement, not a measurement on real infrastructure |

**Rollback.** The old project is untouched at every step. Before reopening to users: if any check fails, restore the previous Vercel environment variables, redeploy, lift the freeze. After users have written to the new project, rollback loses those writes; there is no reverse copy tool. Keep the old NewQuip rows in the shared project (do not delete) until a retention period has passed and the owner approves. Deleting NewQuip from the shared project, and the shared project's own cleanup, are separate decisions.

## 7. Measured results table

| Item | Result |
|---|---|
| Migrations replayed on PGlite (0095 excluded, stack + main-only files) | **128 / 128 pass**, about 1.2-4 s |
| Numeric-order replay | 127 / 128 (documents that byte-wise order is required) |
| Public schema | 114 tables, 1 view, 126 functions, 56 policies, 65 triggers, 261 indexes |
| Repo SQL tests (55 files), as-is | **53 / 55** (0057, 0058 fail: PGlite 1 ms clock) |
| Repo SQL tests with 20 ms clock tick | 55 / 55 |
| Org copy, spec volume (484 rows) | about 100 ms, 53 tables with rows, all checksums match, 0 FK orphans |
| Org copy, 42,757 rows | about 2.4 s, all checksums match |
| Leak test | 0 org B rows, 0 canary hits across every row of every table (102 org-scoped tables); positive control sees the leak in the source |
| Negative tests | tamper, missing users, unknown org, rerun, unclassified table: all refused, target left empty |
| Storage self-test | 14 / 14 |
| Real Supabase, real data, real network, GoTrue, Storage API, `session_replication_role` on the hosted owner role | **not tested** |

## 8. Decision gate (owner, 15 Dec)

Go to purchase only if every row is met.

| # | Criterion | Threshold | State today |
|---|---|---|---|
| 1 | Schema bootstrap | all migrations replay with byte-wise ordering; 0 failures; object names equal the live names (`compare-names.mjs` exit 0) | replay passes; **live-name comparison not yet run (needs owner-approved read-only queries)** |
| 2 | SQL tests | 100% of `supabase/tests` pass on a real Postgres (CI) and at least 53/55 on PGlite with the known clock failures explained | met (53/55, 55/55 patched); CI on real Postgres is the authority |
| 3 | Leak test | 0 foreign-org rows, 0 canary hits, positive control fires, on the synthetic source **and** on a copy of real data in a disposable project | synthetic met; real-data run not done |
| 4 | Downtime | planned write-freeze at most 60 minutes, data copy at most 10 minutes, measured on a scratch project | estimate only |
| 5 | Auth plan accepted | owner accepts option A; `createUser` with `id` confirmed on a scratch project; SMTP/OTP template identical; owners/admins accept TOTP re-enrolment | plan written; not accepted; unverified |
| 6 | Secrets continuity | same `ENCRYPTION_KEY` available to the new deployments; service-role and portal env vars ready | not checked (no secrets read) |
| 7 | Storage | audit of the real source shows 0 hash mismatches before the copy; copy verifies 100% | logic tested on a fake only |
| 8 | Purchase | explicit owner approval of the new project cost and of Production changes; Production email and Cin7 writes stay OFF | **not approved** |
| 9 | Rollback | rollback owner named; old project retained until a stated date | not decided |

## 9. Extended rehearsal (D7), 2026-12-07: identity, storage, integrity, MFA, recovery, credentials
Script: `integrity/extended-rehearsal.mjs` (PGlite, synthetic data, no hosted system). Results: `results/extended-rehearsal.json` (x1) and `results/extended-rehearsal-x10.json`. Credentials: `credentials/` + `credential-rotation-design.md` (self-test 11/11).

| Area | What is proven (all PASS at x1 and x10) |
|---|---|
| Identity | users pre-created in the target with the SAME uuids (Plan A) and no password/session/MFA material; `org_members` roles and `org_functional_roles` identical; no dangling `user_id`; `super_admins` not copied |
| MFA | no factors transferred; owners/admins computed as forced re-enrolment (middleware); enrolled non-privileged users listed for manual notice |
| Storage | every object named by the TARGET database copied with read-back hash check; audit clean (hash + size vs DB, no orphans); logo URL rewritten; a corrupted source object is refused |
| Quotation and transaction integrity | row-by-row checksums of quotes, quote documents, approval requests/events, claims, projects, stages identical; approval totals and per-request event history identical; claim arithmetic gap 0 and totals identical; baseline/document hashes identical; append-only trigger live in target; zero other-organisation data (102 org-scoped tables scanned) |
| Measured (PGlite, in-process; NOT hosted Supabase) | x1: 484 rows migrated in 0.3-0.7 s (incl. preflight and verify); x10: 4,327 rows in about 1.0 s; logical recovery (schema bootstrap 2-3 s + copy of itself) 2.4-3.1 s total (run-to-run variation) |

**Gaps (do not treat as proven):** real GoTrue `createUser` with a supplied id and real MFA enrolment flow; real Supabase Storage REST and large objects; hosted timings (bootstrap on a real project, network, rate limits); point-in-time recovery/backup restore of a hosted project (Supabase plan feature and cost TBD); sequences/identity values (target had `publicSequencesInTarget` counted, but no sequence-continuation assertion); Cin7 connection check with a rotated key; the production-name comparison SQL (human run). PGlite times are indicative lower bounds.
