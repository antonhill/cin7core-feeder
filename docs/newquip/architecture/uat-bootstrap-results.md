# NewQuip UAT test project bootstrap: execution results

Executor: the Claude builder stream (technical executor; accountable human approver Anton Hill). Plan: `uat-bootstrap-plan.md`. Approved commit: `34a0da78daebb6e5c93c46b7da91e841a1c39194` (independent re-review GO). Target: Supabase project `bsjxshhpsvdecwtevrer` ("newquip-uat-test") ONLY. Production `pnzwjqjovxxdikxtfngq` was never referenced in any call. Date: 2026-12-07.
Scope: schema and functions only. No auth users, no data, no env/secret changes, nothing enabled.

## Log (appended during execution)
- `check-checkout.mjs 34a0da78...`: PASS (clean worktree, HEAD = approved SHA, manifest verifies).
- Identity check 1: `get_project_url` -> `https://bsjxshhpsvdecwtevrer.supabase.co`; `get_project` -> id/ref `bsjxshhpsvdecwtevrer`, name `newquip-uat-test`, status ACTIVE_HEALTHY, Postgres 17.12, eu-west-1.
- Pre-flight run 1 (P1-P8): P1 db postgres 17.12 as postgres; P2 no user relations; P3 public tables/functions/enums 0/0/0; P4 ledger table NULL (absent); P5 auth.users/storage.objects/storage.buckets 0/0/0; P6 production-only objects all NULL; P7 roles anon, authenticated, authenticator, postgres, service_role present; P8 extensions pg_stat_statements 1.11, pgcrypto 1.3, plpgsql 1.0, supabase_vault. RESULT: EMPTY and not production.
- Identity check 2 (immediately before batch 1): get_project_url and get_project identical; P2-P6 re-run: 0 user relations, 0 public tables, ledger absent, 0/0/0 auth/storage, production-only objects NULL. GO to batch 1.
- Batch 1 gate (pre): count 0 (ledger absent; pre-flight re-run). Migration 1/135 applied: 0001 canonical_schema. Halt-rule check after first migration: list_migrations -> [{version 20261207080656, name canonical_schema}] = timestamp version, manifest name. CONTINUE.
- Applied 0002-0005 (note: 0002 and 0003 were issued in one parallel call block; ledger order verified at batch end; all remaining migrations sequential)
- Batch 1 (0001-0010) applied; post-batch gate: count 10, last name product_supplier_push, apply order matches manifest. (Per-batch function-hash comparison is not meaningful mid-run because later migrations redefine functions; V3/V9 run after the last migration as planned.)
- 0011, 0012 applied (0012 storage.objects policy and bucket insert SUCCEEDED on hosted; the predicted early-failure risk did not materialise)
- Applied 0013, 0014, 0015
- Applied 0016, 0017
- Batch 2 (0011-0020) applied; post-batch gate: count 20, last name sales_pivot_function, names in manifest order. Pre-batch gates for batch 2/3 used get_project_url (bsjxshhpsvdecwtevrer) + ledger count/last-name.
- Batch 3 (0021-0030) STARTED and PARTIALLY applied: 0021 org_disabled_modules, 0022 activity_log, 0023 billing_and_trials, 0024 purchase_receipts applied (all success).
- **STOPPED by owner instruction (via coordinator): no further apply_migration or write-capable execute_sql until the owner confirms an execution method.** No retries, no permission changes.
- State at stop (read-only ledger query on bsjxshhpsvdecwtevrer): **24 migrations applied; last applied name `purchase_receipts` (manifest 0024); next to apply would be `purchase_receipt_lines_key` (0025)**. Ledger order matches the manifest for all 24. Batch 3 is incomplete (4 of 10); the batch gate for batch 4 has NOT been run.
- Observed so far: 0012 (storage.objects policy and bucket insert) succeeded on hosted; list_migrations confirmed apply_migration records timestamp versions with the manifest name.
- Production `pnzwjqjovxxdikxtfngq` was never referenced in any call. No auth users created, no data loaded, no env/secret changes, nothing enabled.
- Resume rule: re-run identity checks, the ledger gate (expect count 24, last name purchase_receipts) and `check-checkout.mjs 34a0da78...`; continue from 0025 only after the owner confirms the execution method.

## Resume session (2026-12-07, project-scoped MCP only)
- Gates before resuming: scoped server `supabase-newquip-uat` (project_ref=bsjxshhpsvdecwtevrer); ledger 24, last `purchase_receipts`; manifest verifies, 0 source checksum mismatches.
- Stored ledger SQL (`statements`) for the first 24 matched the source files byte for byte (md5).
- `check-checkout.mjs 34a0da78...` fails on the RC-1 worktree because HEAD 1594b4b8 adds only this document. Applied from a detached worktree at the approved SHA (`~/dev/cin7core-feeder-uat-apply`), where it passes.
- Applied 0025 through 0063 one at a time; after each, ledger count, name and md5 of stored SQL matched the source file. No failures.
- **PAUSED (executor's choice, not a failure): 65/135 applied; last `box_label_queue` (0063); next `fix_report_order_fulfillment_lines_perf` (0064).** Post-flight and security verification NOT run.
- The account-wide claude.ai Supabase connector was connected but not called. Production was not accessed.

## Scripted completion: PASS (2026-12-07)
Run by the owner with the reviewed scripts at `b4eb81f3` against `bsjxshhpsvdecwtevrer`.
- Attempt 1 (10:25 UTC) was refused before connecting: a connection string was entered at the host prompt. Nothing changed. The launcher (outside the repo) was corrected and re-reviewed.
- Attempt 2: dry run 65/135, 70 to apply; execute 10:35:41-10:40:32 UTC, 70 applied; verification finished 10:44:26 UTC, **80/80 passed**, including SQL tests 0057-0059.
- Independent read afterwards: 135 ledger rows, names and versions distinct, stored SQL identical to source (combined md5 `a1733626396fce7eec304fc0a4a13ae3`); 121 public tables, all with RLS; no users, organisations or storage objects.
- Supabase security advisors: no errors. INFO: 72 tables with RLS and no policy (no client access through them). WARN: 14 functions without a fixed search_path; 2 SECURITY DEFINER membership helpers executable by signed-in users (required by RLS).
- Evidence outside the repository: `~/newquip-uat-evidence/2026-12-07-bootstrap/` (logs, results, SHA256SUMS).
- Not covered: API-level and signed-in-user access tests; application behaviour against this project.
- Outstanding: owner to confirm the temporary database password was reset.
