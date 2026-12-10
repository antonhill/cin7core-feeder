# NewQuip RC-3: migration rehearsal, deployment order and rollback (0144 to 0148)

Status: rehearsed on a LOCAL database shaped like production. Nothing was applied to, or read in bulk from, any hosted database. The only hosted reads were catalogue fingerprints (table, column, function, policy and trigger counts and hashes) and the list of applied migration names, used to prove the local copy is representative.

## 1. The production schema, as it actually is

Production has migrations 0001 to 0130 and 0141 applied, but **not** 0134 to 0140 (0141, the client-role privilege hardening, was applied out of numeric order). The five new migrations are therefore applied on top of a database where 0141 is already in force and 0134 to 0140 still follow.

Representativeness check (local build of exactly that state versus hosted production, catalogue only): tables 114 = 114, column fingerprint identical, functions 126 = 126, triggers 65 = 65, policies 56 versus 55. The one extra local policy is `custom_reports` "org members read" (a redundant SELECT policy production dropped by hand); it is unrelated to NewQuip and to 0144 to 0148.

## 2. Deployment order (when the owner approves; none of this was run)

1. Take a database backup or confirm point-in-time recovery covers the window. Record the five migration names currently absent.
2. Apply, in this order, with the application still on the old build: 0134 to 0140 (separate approval: not part of this PR), then **0144, 0145, 0146, 0147, 0148**. Applying all five took about one second locally on the production-shaped schema. All are additive: new nullable columns, new tables, new functions, and two replaced function bodies (0144 `project_claims_guard`, 0145 `approval_enqueue`).
3. Check: the new notification rows carry `origin_env`; `select proname from pg_proc where proname like 'portal\_%' and has_function_privilege('anon', oid, 'execute')` returns exactly the four portal functions; no `PUBLIC` execute on them.
4. Deploy the application. It feature-detects each migration, so code-before-migrations and migrations-before-code are both safe.
5. Leave every switch as it is. `NEWQUIP_PORTAL_DB_MODE=rpc` is a later, separate decision, only after the PDF backfill (see `docs/newquip-rc3-pdf-backfill-plan.md`) and a preview test.

Order rule: 0141 must be applied before 0147 and 0148 (it already is in production). On a fresh environment, apply in numeric order. Were 0141 ever applied after 0147/0148, it would revoke `anon` EXECUTE on the portal functions: they fail closed, never open.

## 3. What the rehearsal showed

| Check | Result |
|---|---|
| 0134 to 0140 applied after 0141 on the production-shaped schema | applied |
| 0144 to 0148 applied on top | applied, about 1 s |
| All 60 SQL test files (including the three new transactional ones for 0145, 0146, 0147/0148) with 0144 to 0148 applied | 60 / 60 pass |
| Rollback script (below) run in one transaction | committed |
| Schema fingerprint after rollback versus before 0144 (columns with defaults and nullability, every function body and its grants, table grants and RLS flags, triggers, constraints, indexes) | identical |
| Roll-forward again after the rollback | applied; schema identical to the first forward run |
| A queued email row that pre-dates 0145, carried through rollback and roll-forward | unchanged: still PENDING, still untagged, same id and timestamps |

## 4. Rollback

`supabase/rollback/0144-0148_rollback.sql` (not under `supabase/migrations`, so nothing applies it automatically). It runs in one transaction, in reverse order, and restores the two replaced function bodies exactly as they were before 0144 (captured from the production-shaped database before applying).

Data consequences, complete list: the PDF copies (re-creatable by the backfill), unspent confirmation codes, and origin tags written after 0145. No quotation, document, response, claim, approval or email row is changed or deleted. After running it, delete the five matching rows from `supabase_migrations.schema_migrations` (names ending `claim_approval_serialisation`, `outbox_origin_environment`, `newquip_write_confirmations`, `newquip_portal_scoped_access`, `newquip_portal_pdf_copies`) so a later re-apply is possible.

Before running it: the application must be on a build that does not use the objects (it feature-detects them, so any build works; the confirmation screen and rpc portal mode would show "unavailable"), and `NEWQUIP_PORTAL_DB_MODE` must be unset.

## 5. SQL test reproducibility

The three new SQL tests (0145, 0146, 0147/0148) run inside `begin; ... rollback;`, create their own organisations, and are picked up by CI like every other `*.test.sql`. Reproducibility was demonstrated with five full runs of all 60 files on one database without any reset (forward order, reverse order, two seeded shuffles, new tests first): 0 failures in all five, and a before/after fingerprint of the whole public schema (row counts per table, non-default trigger states, every function body and grant, every table grant and RLS flag) was identical. The earlier contamination came from the non-transactional rehearsal scripts that left committed rows and disabled triggers; those scripts no longer exist. `supabase/tests/claim-approval-race.sh` (two concurrent sessions, so it cannot be transactional) is not run by CI and is documented as a manual rehearsal that leaves its own organisation behind.
