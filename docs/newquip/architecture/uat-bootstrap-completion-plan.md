# NewQuip UAT bootstrap: scripted completion plan

Status: AWAITING independent review and the owner's final approval. Nothing here has been run against a hosted database.
Target: `bsjxshhpsvdecwtevrer` only. Supersedes section 3 ("Tooling reality") of `uat-bootstrap-plan.md` for migrations 66-135; sections 4 and 5 still apply.

## 1. Starting state (read from the hosted ledger, 2026-12-07)
- 65 rows, 65 distinct names, an exact prefix of the manifest; stored SQL identical to the source files. Last: `box_label_queue` (0063). First unapplied: `0064_fix_report_order_fulfillment_lines_perf.sql`. 70 remain.
- The "63" report: a second process (`claude --continue`) was running the same conversation as the executor. Its note was written from an older view, and its attempt to apply 0062 again was cancelled at the confirmation prompt. The ledger shows no duplicate.
- Row shape: `version` = UTC `YYYYMMDDHH24MISS`, `name`, `statements` = one element (the whole file), `created_by`; `idempotency_key` and `rollback` null.

## 2. One executor
- Before the run the owner closes every other Claude session in this repository, in particular the duplicate.
- The script holds an advisory lock for the run; each transaction locks the ledger table and re-checks the row count; it refuses to start if another `postgres` session is running a statement (an idle session is not detected).
- Limit: the Supabase MCP tool does not take the advisory lock, so closing other sessions is still required.

## 3. Connection and permissions
- Needs the test project's `postgres` role. A narrower role is not workable: the migrations alter objects owned by `postgres`, create `SECURITY DEFINER` functions that must be owned by it (checked by V6), add a policy on `storage.objects` and write the ledger.
- Compensating controls: a database password that exists only for this project, reset after verification; session pooler or direct host, port 5432; TLS with certificate verification; host and user must name the test ref; any mention of the production ref is refused, as is any `PG*` variable other than the six used (so `PGOPTIONS` cannot alter the session). The manifest digest is recomputed from its entries, and both scripts refuse to run unless the tree is clean and HEAD is the approved commit. No account token, API key or service-role key is used.
- Credentials: `PG*` environment variables typed into the owner's own terminal. Never in chat, the repository, command arguments or logs.

## 4. Run (owner's terminal)
Once: `mkdir -p ~/.newquip-uat-tools && npm i --prefix ~/.newquip-uat-tools --ignore-scripts pg@8.23.1`. In the Supabase dashboard for `bsjxshhpsvdecwtevrer`: set a new database password, download the SSL certificate, copy the session pooler host and user from "Connect".

```bash
cd ~/dev/cin7core-feeder-newquip-rc1
SHA=<approved 40-character commit>
export NEWQUIP_PG_DIR=~/.newquip-uat-tools PGHOST=<pooler host> PGUSER=postgres.bsjxshhpsvdecwtevrer PGSSLROOTCERT=<certificate path>
read -rs PGPASSWORD && export PGPASSWORD
node scripts/newquip-uat-bootstrap/apply-remaining.mjs --sha $SHA           # dry run: expect 65/135, would apply 70
node scripts/newquip-uat-bootstrap/apply-remaining.mjs --sha $SHA --execute --confirm bsjxshhpsvdecwtevrer
node scripts/newquip-uat-bootstrap/verify-hosted.mjs --sha $SHA --out ~/newquip-uat-verify.json
unset PGPASSWORD
```
Stop after the dry run if it says anything else. Then reset the database password.

## 5. Verification
Nothing write-capable runs unless the lock, empty-users, activity and ledger checks pass. Then: object counts and names; RLS; policy definitions (public and storage), table, column and sequence grants, function owner/definer/search_path/execute, compared line by line with `expected-security.json` (generated from the local replay, whose shim reproduces the hosted default grants); no client grants on `newquip_*`; 0134 privileges, anon refusal and a rolled-back rehearsal of its rollback; function-definition hashes; every `supabase/tests/*.test.sql` (0076 is given a throwaway user inside its transaction; a skipped test fails); the builder guard checks (142) in a rolled-back transaction; no data, users or storage objects left. The Supabase security advisors are then read through the scoped connection.
Limits: sequence values consumed by tests are not rolled back. The builder row-share-lock check is only meaningful locally and is omitted on the target. API-level and signed-in-user checks (`scripts/verify-0134/hosted-api-log-check.md`) need a synthetic user and separate approval. A difference from the replay is reviewed from the full text, never accepted silently.

## 6. Failure, recovery, rollback
- A failing migration rolls back with its ledger row. The script stops and prints the file and error. Earlier migrations stay. Nothing is edited or marked by hand.
- A dropped connection during commit: re-run the dry run; the ledger shows whether that migration committed, because both are one transaction.
- Fixing a migration means a new manifest and a new review. Re-running resumes at the first unapplied file.
- A failed verification check: leave the database as is and report it. A SQL test failure is not waved through.
- Whole-database reset remains Option A or B of `uat-bootstrap-plan.md` section 5, each needing fresh approval.

## 7. Local evidence (PGlite over the Postgres wire protocol)
`scripts/newquip-uat-bootstrap/test-apply.mjs` asserts the applier, target and tamper refusals, a full verifier pass on a clean replay and a verifier failure on a weakened one. The only failures it tolerates are `0057`, `0058` and `0059`, lock-expiry tests that depend on PGlite's 1 ms clock and vary between runs; all three must pass on the hosted database. Real hosted behaviour (pooler, TLS, platform roles and grants) is only proven by the dry run and the run itself.
