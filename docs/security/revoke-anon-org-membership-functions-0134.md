# Revoke anonymous EXECUTE on `is_org_member(uuid)` / `is_org_admin(uuid)` (migration 0134)

**Status: written and verified on a local PGlite database only. NOT applied to any database (production, UAT, branch or otherwise). Applying it anywhere needs separate owner approval.**
Branch `security/revoke-anon-org-membership-functions`, based on `origin/main` (`084962d3`). No hosted Supabase, Vercel or Cin7 system was contacted.

## 1. What the advisor found, stated precisely

`public.is_org_member(uuid)` (0001) and `public.is_org_admin(uuid)` (0052) are `SECURITY DEFINER`, `STABLE`, `search_path = public`. Postgres grants EXECUTE on every new function to `PUBLIC`, and Supabase's default privileges also grant it to `anon`, `authenticated` and `service_role`, so both were reachable by an unauthenticated client at `POST /rest/v1/rpc/is_org_member` and `.../is_org_admin`.

**What it leaks to anon today: nothing of substance, and I want that on the record rather than the "membership oracle" framing.** Both bodies are `exists (select 1 from org_members where org_id = $1 and user_id = auth.uid() ...)`. For the `anon` role `auth.uid()` is NULL, so the answer is always `false` for every uuid (verified: `BEFORE: anon can call is_org_member and it returns false`). An authenticated caller can only learn their own membership, which they already know. So there is no cross-tenant information disclosure. The finding is still worth closing: it is an unauthenticated entry point into a SECURITY DEFINER function that reads `org_members`, it is unnecessary, and a future edit that changed the body (for example to take a user id) would silently turn it into a real oracle.

## 2. Every definition and caller

**Definitions.** `is_org_member`: `0001_canonical_schema.sql`. `is_org_admin`: `0052_org_admin_rls.sql`. No other migration (on `origin/main` or on the NewQuip stack) redefines, drops or alters either; none touches their grants.

**SQL callers.** 35 migrations mention them, all inside RLS policies: **77 policies** on `origin/main` (counted by the verification script: `hosted-verification.sql` A2) call one of them (53 once the NewQuip stack's 0122/0127 have removed direct member-read policies on NewQuip tables). **All 77 are `FOR ... TO PUBLIC`**, i.e. they are also evaluated for `anon` (relevant to section 5). No function body, view or trigger calls them (queried from `pg_proc`: zero), so there is no definer-chain to consider; a SECURITY DEFINER function that did call them would be checked against its owner, not the end user.

**Application callers.** None. There is no `.rpc("is_org_...")` anywhere in `src/`, and no script calls them. The only mention is a comment in `src/middleware.ts`. They are reached only through RLS.

**Which Supabase client uses which role.**
| Client | File | Role at the database |
|---|---|---|
| browser (anon key) | `src/supabase/browser.ts` | `anon` before login, `authenticated` after; used for Auth only |
| server session (anon key + user cookies) | `src/supabase/server-session.ts`, `src/middleware.ts` | `authenticated` for a signed-in user |
| service role | `src/supabase/server.ts` | `service_role` (bypasses RLS; all privileged reads/writes) |

**Roles that legitimately need EXECUTE.** `authenticated` (RLS evaluates the policy expression **as the querying role**, so revoking this would turn every member-scoped read into a permission error: it is deliberately kept), `service_role` (kept; it bypasses RLS but may call the functions), and the owner `postgres`. `anon` has no legitimate use.

## 3. The change

`supabase/migrations/0134_revoke_anon_execute_org_membership_functions.sql` (idempotent; header explains intent):
```sql
revoke execute on function public.is_org_member(uuid) from public;
revoke execute on function public.is_org_member(uuid) from anon;
revoke execute on function public.is_org_admin(uuid)  from public;
revoke execute on function public.is_org_admin(uuid)  from anon;
grant execute on function public.is_org_member(uuid) to authenticated, service_role, postgres;
grant execute on function public.is_org_admin(uuid)  to authenticated, service_role, postgres;
```
**Both `PUBLIC` and `anon` must be revoked.** Demonstrated: `revoke execute ... from anon` alone leaves `has_function_privilege('anon', ..., 'execute') = true`, because the `PUBLIC` ACL entry (`=X/postgres`) still covers anon. Rollback: `supabase/rollback/0134_revoke_anon_execute_org_membership_functions_rollback.sql` (re-grants to PUBLIC, anon, authenticated, service_role, postgres).

**Migration number.** 0134 is free. I scanned every local and remote branch: 0131 (`0131_esign_pilot_schema`) and 0133 (`0133_esign_live_retention_seven_years`) exist on the e-sign branches, 0132 is `0132_serialise_self_serve_org_creation` (e-sign rehearsal and `fix/signup-org-race-317`), 0130 is the NewQuip address-refresh migration (applied to production, on the PR #302 stack, not on `main`), and nothing anywhere is numbered 0134 or higher. `origin/main` itself currently ends at 0125, so merging this to main ahead of the stack leaves a numbering gap; that is expected and the migration does not depend on any of the missing ones (it replays cleanly on `main` alone and on `main` + the full NewQuip stack).

**Default privileges for future functions: deliberately NOT changed.** Verified that a function created in `public` after 0134 is still executable by anon (the shim reproduces Supabase's default ACL), so any new SECURITY DEFINER function repeats this problem unless it revokes explicitly (as 0055, 0074, 0105, 0121 and others already do). A platform-wide `alter default privileges ... revoke execute on functions from anon` is a cross-cutting change and should be its own approved decision. Also verified: `create or replace function` preserves the ACL, so a later redefinition of either function does not undo 0134; `drop function` + `create` would (none exists).

## 4. Verification run (PGlite, shim copied from the dedicated-DB rehearsal)

`PGLITE_DIR=<scratch> node scripts/verify-0134/verify.mjs` bootstraps a fresh database from every migration (109 on `main`; with `--extra-migrations/--extra-tests` pointing at the NewQuip stack, 128) plus the shim, then applies 0134. Results: `scripts/verify-0134/results.json` and `results-with-newquip-stack.json`. **16 of 16 checks pass on both.**

Before / after, `has_function_privilege(role, fn, 'execute')` (identical for both functions), plus the ACL:
| Role | Before 0134 | After 0134 |
|---|---|---|
| anon | true | **false** |
| authenticated | true | true |
| service_role | true | true |
| postgres (owner) | true | true |
| PUBLIC (ACL entry `=X`) | present | **absent** |
| ACL | `{=X/postgres,postgres=X/postgres,anon=X/postgres,authenticated=X/postgres,service_role=X/postgres}` | `{postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}` |

Proofs: (a) as `anon`, both functions fail with SQLSTATE `42501`; (b) as `authenticated`, a member is a member of their org and not of another, an admin is an admin, a plain member is not, and an RLS policy (`uoms "org members read uoms"`, `is_org_member`) shows a member exactly their own org's row and none of another org's, while the `cin7_instances` admin policy (`is_org_admin`) admits an admin and refuses a plain member; (c) `service_role` can call both; idempotency (running 0134 three times leaves identical ACLs); owner and SECURITY DEFINER attribute unchanged. (d) The new `supabase/tests/0134_...test.sql` passes, and the existing suite shows **no new failure** after 0134 (last committed run, 0134's own test excluded: `main` 33/35 files before and 33/35 after; with the stack 51/55 before and 52/55 after; the differences are the clock-flaky files). Remaining failures in both runs are not caused by 0134: `0057/0058/0059` are PGlite's 1 ms clock (and flip between runs; excluded from the regression comparison), and the NewQuip stack carries a stale copy of the `0092` test that fails against main's migration 0121.

**Limits.** PGlite is not Supabase: no PostgREST, no GoTrue, no `/rest/v1/rpc` HTTP layer, no platform default-privilege machinery beyond what the shim reproduces. The HTTP behaviour (anon RPC refused) is inferred from the database privilege, not observed. Hosted default ACLs and the actual function owner on production are assumed (`postgres`), not checked.

## 5. What could break (and what did)

1. **Anon reads of RLS-protected tables now error instead of returning an empty set.** All 77 policies apply to `PUBLIC`, so a request made with the anon key to, say, `GET /rest/v1/uoms` previously evaluated `is_org_member(org_id)` as anon, got `false`, and returned `[]`; it now fails with `42501 permission denied for function is_org_member`. Nothing leaks either way. No application path reads these tables with the anon key (anon key = Supabase Auth only). If an external integration or a monitoring probe relied on getting `[]` from the anon key, it would now see an error: worth a quick look at Supabase API logs for `rest/v1` requests with role anon before applying.
2. **One existing test needed a change.** `supabase/tests/0052_org_admin_rls.test.sql` asserted that an anonymous `SELECT` on `cin7_instances` returns no rows; it now gets `42501`. The assertion was widened to accept `insufficient_privilege` as a denial (a returned row still fails it). This is the only change to an existing file. It was the only existing test that broke (found by running the whole suite before and after).
3. **Nothing else found:** no function, view or trigger depends on anon being able to execute the helpers; `authenticated` is untouched, so every signed-in member read, every admin-gated policy and the middleware flow are unaffected.
4. Risk of lock-out for members if `authenticated` were revoked by mistake: the migration and test both assert `authenticated` keeps EXECUTE, and the rollback is one statement.

## 6. How to verify after applying (to a Supabase preview branch or UAT first, never straight to Production)

```sql
-- 1. privileges (expect anon=false for both, authenticated/service_role=true, no =X entry)
select p.oid::regprocedure, p.proacl,
       has_function_privilege('anon', p.oid, 'execute')          as anon,
       has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
       has_function_privilege('service_role', p.oid, 'execute')  as service_role
from pg_proc p where p.oid in ('public.is_org_member(uuid)'::regprocedure, 'public.is_org_admin(uuid)'::regprocedure);
-- 2. nothing else was touched: any other SECURITY DEFINER function in public still executable by anon? (informational list for follow-up)
select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid=p.pronamespace
where n.nspname='public' and p.prosecdef and has_function_privilege('anon', p.oid, 'execute');
```
Then: with the project's **anon key**, `POST /rest/v1/rpc/is_org_member {"check_org_id": "<any uuid>"}` must return an error (a 4xx carrying `42501`, not `false`); sign in as an ordinary member by email code and confirm the dashboard, a member-scoped list and (as an admin) Settings > Team still load; run the Supabase security advisor again and confirm the two `anon_security_definer_function_executable` findings are gone; run `supabase/tests/0134_*.test.sql` and `0052_*.test.sql` with `psql -v ON_ERROR_STOP=1`.

## 7. Rollback

Apply `supabase/rollback/0134_revoke_anon_execute_org_membership_functions_rollback.sql` (re-grants to PUBLIC, anon, authenticated, service_role, postgres). It restores the advisor finding but nothing else; no data is touched by either direction.

## 8. Not applied, approvals

This migration has **not been applied to any database** and the branch is not a pull request. Per the repository rules it must not be merged, deployed or applied without explicit owner approval; it crosses a database-privilege boundary, so an independent review (below) is required first. Applying to a Supabase branch/UAT and then Production are separate approvals.

## REVIEW REQUEST

Please review independently (do not rely on my write-up) and report findings on the branch:
1. **Role matrix.** In `0134_...sql` confirm `authenticated` and `service_role` keep EXECUTE for both functions, `anon` and `PUBLIC` lose it, and nothing else in the file changes any grant. Confirm there is no need for `supabase_admin`, `authenticator` or `dashboard_user` to execute them on a real Supabase project (I could not check hosted roles).
2. **Completeness of callers.** Re-grep for `is_org_member`, `is_org_admin`, `.rpc(` with those names, and any SECURITY INVOKER function, view, trigger or policy that calls them *as anon* (my search found only RLS policies, 77 on `main`). Check the e-sign branches (0131-0133) and other open branches for new callers or for a `drop function`/re-create of either helper that would reset the ACL.
3. **Behaviour change in section 5.1.** Agree that anon receiving `42501` instead of `[]` on RLS-protected tables is acceptable, and that nothing (cron, probes, the customer portal, third-party tools) queries these tables with the anon key. Supabase API logs for role `anon` on `/rest/v1/` are the evidence to look at.
4. **Test change.** `supabase/tests/0052_org_admin_rls.test.sql`: confirm the widened anon assertion still fails if anon can read a row.
5. **Test 0134 and `scripts/verify-0134/verify.mjs`:** confirm the assertions would fail against the pre-0134 schema (the verify script's BEFORE checks do exactly that), and that nothing in them can touch a hosted database (they cannot: PGlite only).
6. **Default privileges.** Decide whether to open a separate change for `alter default privileges ... revoke execute on functions from anon` (not done here by design).
7. **Numbering.** Confirm 0134 is still free when this is ready to merge (e-sign owns 0131-0133; `main` currently ends at 0125).

## 9. Local validation record (2026-12-07) and hosted test pack
`scripts/verify-0134/verify.mjs` (PGlite, shim): 16/16 checks pass. Owner postgres, SECURITY DEFINER preserved; before ACL `{=X/postgres,postgres,anon,authenticated,service_role}`, after `{postgres,authenticated,service_role}` (no PUBLIC entry); anon 42501 on both functions; member sees only own org via RLS; service_role intact; idempotent; rollback restores. Known PGlite artefacts: SQL files 0057-0059 (lock-expiry timing) fail on the baseline as well and are unrelated. PGlite is not hosted Supabase: function ownership and default privileges on the real project are NOT proven until `scripts/verify-0134/hosted-verification.sql` and `hosted-api-log-check.md` run on a test environment.
