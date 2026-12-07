# NewQuip UAT bootstrap: scripted completion plan

Status: AWAITING independent review and the owner's final approval. Nothing here has been run against a hosted database.
Target: `bsjxshhpsvdecwtevrer` only. Supersedes section 3 ("Tooling reality") of `uat-bootstrap-plan.md` for migrations 66-135; sections 4 and 5 still apply.

## 1. Starting state (read from the hosted ledger, 2026-12-07)
- 65 rows, 65 distinct names, an exact prefix of the manifest; stored SQL identical to the source files. Last: `box_label_queue` (0063). First unapplied: `0064_fix_report_order_fulfillment_lines_perf.sql`. 70 remain.
- The "63" report: a second process (`claude --continue`) was running the same conversation as the executor. Its note was written from an older view, and its attempt to apply 0062 again was cancelled at the confirmation prompt. The ledger shows no duplicate.
- Row shape: `version` = UTC `YYYYMMDDHH24MISS`, `name`, `statements` = one element (the whole file), `created_by`; `idempotency_key` and `rollback` null.

## 2. One executor
- Before the run the owner closes every other Claude session in this repository, in particular the duplicate.
- The script holds an advisory lock for the run; each transaction locks the ledger table and re-checks the row count; it refuses to start if another `postgres` session is active.
- Limit: the Supabase MCP tool does not take the advisory lock, so closing other sessions is still required.

## 3. Connection and permissions
- Needs the test project's `postgres` role. A narrower role is not workable: the migrations alter objects owned by `postgres`, create `SECURITY DEFINER` functions that must be owned by it (checked by V6), add a policy on `storage.objects` and write the ledger.
- Compensating controls: a database password that exists only for this project, reset after verification; session pooler or direct host, port 5432; TLS with certificate verification; host and user must name the test ref; any mention of the production ref is refused. No account token, API key or service-role key is used.
- Credentials: `PG*` environment variables typed into the owner's own terminal. Never in chat, the repository, command arguments or logs.

## 4. Run (owner's terminal)
Once: `mkdir -p ~/.newquip-uat-tools && npm i --prefix ~/.newquip-uat-tools --ignore-scripts pg@8.23.1`. In the Supabase dashboard for `bsjxshhpsvdecwtevrer`: set a new database password, download the SSL certificate, copy the session pooler host and user from "Connect".

```bash
cd ~/dev/cin7core-feeder-newquip-rc1
git status --short && git rev-parse HEAD        # clean, and the approved SHA
export NEWQUIP_PG_DIR=~/.newquip-uat-tools PGHOST=<pooler host> PGUSER=postgres.bsjxshhpsvdecwtevrer PGSSLROOTCERT=<certificate path>
read -rs PGPASSWORD && export PGPASSWORD
node scripts/newquip-uat-bootstrap/apply-remaining.mjs                      # dry run: expect 65/135, would apply 70
node scripts/newquip-uat-bootstrap/apply-remaining.mjs --execute --confirm bsjxshhpsvdecwtevrer
node scripts/newquip-uat-bootstrap/verify-hosted.mjs --out ~/newquip-uat-verify.json
unset PGPASSWORD
```
Stop after the dry run if it says anything else. Then reset the database password.

## 5. Verification
Ledger vs manifest; object counts and names; RLS on every public table; no client grants on `newquip_*`; 0134 privileges, anon refusal and a rolled-back rehearsal of its rollback; builder function privileges; function-definition hashes; all `supabase/tests/*.test.sql`; the builder guard checks (143) in a rolled-back transaction; no data, users or storage objects left. Afterwards the Supabase security advisors are read through the scoped connection.
Not covered: the API-level and signed-in-user checks (`scripts/verify-0134/hosted-api-log-check.md`), which need a synthetic user and separate approval.

## 6. Failure, recovery, rollback
- A failing migration rolls back with its ledger row. The script stops and prints the file and error. Earlier migrations stay. Nothing is edited or marked by hand.
- A dropped connection during commit: re-run the dry run; the ledger shows whether that migration committed, because both are one transaction.
- Fixing a migration means a new manifest and a new review. Re-running resumes at the first unapplied file.
- A failed verification check: leave the database as is and report it. A SQL test failure is not waved through.
- Whole-database reset remains Option A or B of `uat-bootstrap-plan.md` section 5, each needing fresh approval.

## 7. Local evidence (PGlite over the Postgres wire protocol)
`scripts/newquip-uat-bootstrap/test-apply.mjs`: 17 applier checks pass; the verifier passes 74/75 on a full replay. The failure is `0058_job_locks.test.sql`, the PGlite clock-resolution case already recorded in the original plan; it must pass on the hosted database. Real hosted behaviour (pooler, TLS, platform roles and grants) is only proven by the dry run and the run itself.
