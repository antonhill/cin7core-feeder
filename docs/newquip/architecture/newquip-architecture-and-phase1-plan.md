# NewQuip Phase 1: architecture findings, recommendation and delivery plan

Prepared 2026-12-06 on branch `feature/newquip-separation-manifest` (off the #302 stack head `e70abbd9`). Read-only analysis plus
two new tools (`scripts/newquip-dependency-closure.mjs`, `scripts/newquip-export-dry-run.mjs`). No production merge, migration,
deployment, purchase or Cin7 write was made. The e-sign work and the existing NewQuip POC code are untouched.

Labels: **VERIFIED** = observed in the repository, Supabase or Vercel on 2026-12-06. **NOT VERIFIED** = could not be observed
(value hidden, no access, or not run). **PROPOSED** = recommendation.

## 1. Baseline: what the December release candidate actually is

| Item | Finding |
|---|---|
| Code | NewQuip is **not in `main`** (`084962d3`). It is an open PR stack: #126 `feature/newquip-completion` → #197 ux006 final candidate → #299 pricing handoff → #300 compact cost display → #301 rep revision comparison → **#302 module access (head `e70abbd9`)**. VERIFIED |
| Size of the gap | The stack head is **166 commits behind `main`** and 790 ahead; 993 files changed vs `main`. VERIFIED |
| Merge rehearsal | Merging `main` into the stack head conflicts in **6 files / 7 hunks**: `package.json`, `package-lock.json`, `.gitleaksignore`, `src/middleware.ts`, its test, `src/app/quotes/actions.ts`. Mechanical (dependency bumps and the auth/quotes changes that landed in #316/#319/#303/#304). Rehearsal left unresolved in `~/dev/cin7core-feeder-newquip-rc-rehearsal` (scratch, local only) |
| **Local-only code** | The migration `newquip_approved_quote_billing_address_refresh` is **applied to the production database** but its code (commit `a1317f1d`, branch `fix/newquip-approved-customer-address-refresh`, plus `fix/newquip-manager-role-model`, 7 commits) exists **only in local branches, not on GitHub**. It must be pushed and put in the stack before the RC. VERIFIED |
| CI on the stack head | `Install, lint, typecheck, test, build` **fails** (lint: 2 errors). SQL bootstrap and RLS matrix, dependency scan and secret scan pass. #300/#301 had a SQL-matrix failure earlier. VERIFIED |
| **Release blocker** | The stack pins Next.js **16.4.3**. Next now **refuses to finish a build** on it (`SecurityFatalError`, observed in the dry-run build). `main` fixed this in #319 (16.4.5). The merge in the row above fixes it. Without it, **any new deploy of the stack fails**. VERIFIED |
| UAT deployment | Vercel project `newquip-uat` (team `spark18`). Git-triggered builds are skipped ("Ignored Build Step"); the live deployment is a **CLI deploy of 28 Nov 2026 12:02** (`dpl_HmdRw6pNQrZwcJbZkuem3FgSvfu4`). The commit it was built from is **NOT VERIFIED** (no git metadata on a CLI deploy). Treat UAT as "a stack build of about 27–28 Nov" |
| Portal | Separate Vercel project `newquip-customer-portal`, last production deploy 19 days ago. Own `portal/` app. VERIFIED |
| Database | **`newquip-uat` is wired to the production Supabase project** `cin7toolbox` (`pnzwjqjovx…`, eu-west-1, Ireland), not a separate UAT database. Migrations through the 27 Nov address-refresh one are already applied there (0101–0129 plus 0121/0124/0125 from `main`; 0118/0119 do not exist; 0130 is the unpushed one). VERIFIED |
| Migration numbering | `main` has 0121, 0124, 0125; the stack has 0107–0117, 0120, 0122, 0123, 0126–0129. No collisions, so the union is clean. Free numbers start at 0131; e-sign has reserved 0131–0133. VERIFIED |

**Exact set for the RC (PROPOSED):** `main` (084962d3) + #126 … #302 stack + the address-refresh and manager-role-model branches
+ #196 only if its content is not already inside the stack via #180 (0122 is already in the stack and already applied; verify
by diff, do not assume). Migrations to be applied to a **new** database: all numbered migrations up to and including the 27 Nov
one, in order, minus the other-customer seed (0095). Migrations still to apply to **production**: none (production already
has them). Nothing in this plan applies a migration.

## 2. Dependency map (generated, first-pass static analysis)

Method: import graph from the NewQuip route roots (`scripts/newquip-profile.json`), 189 roots, regex-resolved. Output:
`docs/newquip/architecture/generated/newquip-closure.json`. Proof step: the closure is exported to a scratch directory and
type-checked, tested and built on its own (section 5).

| Layer | Count | What it is |
|---|---|---|
| **NewQuip-specific code and IP** | 303 files | `src/newquip/**` (grower, pricing, quote, guide), `src/lib/newquip-*`, `src/app/newquip-grower`, `src/app/newquip`, `src/app/api/newquip-*`, `portal/`, `public/newquip-grower/` |
| **Shared platform, NewQuip-originated** | 134 files | `src/lib/projects`, `src/lib/approvals`, `src/app/projects`, `approvals`, `claims`, `presenter`. Generic by design but built for NewQuip. **Ownership is decision D2 in the legal drafts** |
| **Reusable Spark Toolbox platform** | 165 files | Supabase client/server, authorisation, org admin, auth actions, middleware, email, activity log, demo mode, Cin7 client and cost/read modules, quotes module, settings, UI components, CSP |
| Not needed by NewQuip | 205 src files | Reports, replenishment, supplier planner, stocktake, scorecards, warehouse performance, billing/marketing, other customers' demo modules |
| Excluded by rule (must never be exported) | rwtsa demo/live, scorecard, warehouse-performance, billing, pricing/signup/marketing | See `neverExportPrefixes` |
| Data assets inside code | 5 | `newquip-master-poc.snapshot.json` (NewQuip price snapshot), fixtures, indicative snapshot, customer snapshot |
| External runtime dependencies | npm: react, next, supabase-js, @supabase/ssr, @react-pdf/renderer, exceljs, resend. Services: Supabase, Vercel, Cin7 Core API, Resend, Open Exchange Rates (and open.er-api.com fallback). 22 environment variables (names only, none read) | |
| Reverse coupling | **33 shared files** mention NewQuip: `module-nav.tsx` (72), `middleware.ts` (44), `AppShell.tsx`, `page.tsx`, `settings/members/*`, `actions/auth.ts`, `lib/authorization.ts`, `lib/demo-mode/config.ts`, `quotes/actions.ts` | Isolation today is an **organisation-ID constant** (`NEWQUIP_POC_ORG_IDS`) checked in app code |
| **Hard couplings the NewQuip profile cannot satisfy** | 2 | `src/app/page.tsx` → marketing home page; `src/app/settings/billing/page.tsx` → Lemon Squeezy billing. Handled by overlay now, by a real profile switch later (S1) |

### Shared database structures (VERIFIED against the live schema and migrations)
- 80 tables/views are touched by the closure: **41 are NewQuip/projects/approvals tables**, **39 are shared Toolbox tables** (organizations, org_members, cin7_instances, products, customers, suppliers, sales, quotes, quote_lines, activity_log, sync state, categories and others).
- NewQuip migrations **alter shared tables**: `activity_log`, `cin7_instances` (UAT credential column), plus shared approval and claim objects.
- 30 RPCs, of which about 15 belong to NewQuip/approvals and the rest are shared reporting and sync functions.
- **Every NewQuip table has RLS enabled and no policies**: access is only through the server with the service-role key. Isolation is therefore enforced in application code (104 files are allowed to create a service-role client, guarded by an allowlist test) and, since 0122, in database functions for rep isolation.
- Migration `0095` seeds another customer's scorecard definition; it must be excluded from any NewQuip deposit.

### NewQuip operational data (VERIFIED, row estimates)
About 20 quotes, 52 quote customers, 88 approval requests, 170 approval events, 130 notifications, 51 pricing revisions, 17 claims;
4 organisations and 8 members in the whole database. Tiny. Document and evidence files live in storage buckets (not sized).

## 3. Recommendation: minimum viable separation

**One repository, one build, one migration history. A `newquip` deployment profile. A dedicated NewQuip Vercel project and (decision below) a dedicated Supabase project. A generated, filtered export for escrow. No second fork.**

1. **Do not carve modules out of the product.** Deploy the *same* codebase to a NewQuip-only project and switch off what NewQuip does not use with a profile (`DEPLOYMENT_PROFILE=newquip`). Cutting modules out of the build would create the second version we are told to avoid.
2. **Profile switch (S1):** replace the hard-coded `NEWQUIP_POC_ORG_IDS` with profile configuration, hide marketing, billing, signup, pricing and non-NewQuip nav, and make shared pages stop importing SaaS-only modules. Small, mechanical, covered by the 33-file list.
3. **Dedicated infrastructure (S2):** NewQuip production gets its own Vercel project(s), Supabase project, secrets, domain and Resend sender, in NewQuip-owned accounts with Spark as collaborator (legal draft D6).
4. **Filtered export (S3, built and proven below):** the deposit is a generated tree of about 1,140 files, never a fork. Same commit, same lockfile.
5. **Same migration history everywhere (S4):** the NewQuip database is built by replaying the **whole numbered history** (other modules' tables exist but stay empty). Do **not** hand-pick a migration subset: the closure found 71 of 125 by table analysis, but it missed migrations that change functions and grants only (0106, 0116, 0127), so a subset would silently diverge. Exclude only other-customer seed data (0095).
6. **Forward changes:** every new migration is written once in the single codebase and applied to each deployment by its owner.

What this deliberately does **not** do for December: split the repo, publish packages, or re-platform authentication.

## 4. Dedicated database vs shared database

| Criterion | A. Stay on the shared production database | B. Dedicated Supabase project for NewQuip |
|---|---|---|
| Cost | None extra | A paid project each (list price is of the order of US$25 a month on the base paid plan plus usage, **to be confirmed before any purchase; none made**) |
| Isolation and security | App-layer organisation scoping plus 0122 for reps. One service-role key (also used by `newquip-uat` and the portal) can read every tenant. Any Toolbox migration or bug can touch NewQuip data | Separate keys and blast radius; Toolbox changes cannot reach NewQuip data; matches the legal position that NewQuip's accounts and data are NewQuip's |
| Recoverability | One backup stream for all tenants; restoring NewQuip means restoring everyone or doing a partial org-scoped recovery. **No restore test has been done** | NewQuip-only backups and restore, testable in isolation; a clean restore test is simple |
| Escrow and continuity | A successor must extract NewQuip rows from a shared database | A successor receives a self-contained database |
| Migration complexity | None | Moderate: schema is a clean replay (CI already proves clean bootstrap on 125 migrations); copy about 41 NewQuip tables plus shared reference rows (organisation, members, Cin7 instance, product and customer caches that can be re-synced); storage objects; **auth users live in the shared project** and cannot simply be copied with sessions (plan: re-invite users or export users and hashes, owner decision); re-encrypt or re-enter the Cin7 credential (keys never exposed) |
| December delivery risk | Lowest | Medium-high if done in the RC window; **low now in data terms** (tiny volumes) but auth and credentials are the risk. Needs a rehearsal first |
| Impact on the e-sign work | Shared migrations 0131–0133 would also land in NewQuip's database | None |

**Recommendation (PROPOSED):** target **B**, but do not touch production data in December unless the rehearsal gate passes.
- **Now to 15 Dec:** rehearse B using a local Postgres bootstrap and a copy of NewQuip rows into scratch (no cloud purchase, no production change). Output: tested bootstrap script, data-copy script, auth plan, measured downtime.
- **15 Dec go/no-go (owner):** if the rehearsal is clean and a project purchase is approved, cut over in a quiet window before staff UAT starts; otherwise run staff UAT on A with the compensating controls in section 6 and cut over in January before NewQuip production data accumulates.
- Whatever happens, the RC is built so that A and B are the same artefact (profile and environment only).

**No database migration, purchase or project creation was done or is proposed without your approval.**

## 5. Escrow dependency manifest, filtered export and reproducible deployment

Built and run in this branch (all scratch output, nothing exported to Spark or customer systems):

| Step | Result on 2026-12-06 (`e70abbd9`) |
|---|---|
| `newquip-dependency-closure.mjs` | 189 roots → 603 reachable files (303 NewQuip, 134 NewQuip-originated platform, 165 shared platform) |
| `newquip-export-dry-run.mjs` | Exports **1,139 files** to a scratch tree: closure + config + migrations (minus 0095) + SQL tests + portal + guard scripts + 2 overlays + 308 self-contained tests. Checks: no never-export path, **no secret-looking content**, no unresolved imports |
| Standalone `npm ci` from the exported lockfile | 605 packages, succeeds |
| Standalone `tsc --noEmit` | **0 errors** (with the 2 overlays) |
| Standalone `vitest` | **3,390 of 3,401 tests pass** in the exported tree. 11 fail: repo-wide guard tests that read files outside the export (service-role allowlist, locale, AAL2 and other-module action-boundary checks, the 0095 seed test, one NewQuip access register test) |
| Standalone `next build` | Compiles, type-checks and generates all routes, then **fails only on the Next 16.4.3 security gate** (fixed by the main merge, section 1) |
| Other-customer name scan | Mentions remain in shared Cin7/sync/report code and `src/newquip/access.ts` (a denylist of operational customer names, 4 hits). These are real content and must be cleared or reviewed before any deposit. Listed by the script |

**Manifest design (PROPOSED, implemented as `scripts/newquip-profile.json` plus the closure JSON):** roots, NewQuip-specific prefixes,
NewQuip-originated prefixes, never-export prefixes and migrations. The closure JSON is regenerated at each release tag and
committed beside the RC notes. Escrow Level 1 verification = the export report; Level 2 = `npm ci` + `tsc` + tests + `next build` from the
tree on a clean machine; Level 3 = full deployment to clean accounts plus restore of backed-up data.

**Remaining export work:** make the 11 guard tests profile-aware, remove the shared Cin7/sync name mentions or scope them,
replace the overlays with the real profile switch (S1), add the environment-variable catalogue (names only), SBOM and licence inventory.

## 6. Security posture recheck and mandatory fixes before staff UAT

Posture record (31 Oct) rechecked against the stack and the live database on 6 Dec:

| Item | Status now |
|---|---|
| A. Portal least privilege | **Still open.** `portal/` uses the service-role client for link validation, document retrieval and response submission, and the portal project holds the service-role key. VERIFIED. Not exposed to customers in staff UAT; **mandatory before any external customer link** |
| B. Rep isolation | **Implemented and applied** (0122 is in the stack and in the production database; SQL tests in CI pass). Live negative test with a real rep login is not evidenced. NOT VERIFIED |
| C. Acceptance verification separation of duties | **Open**: cost verification has Estimator/Manager separation; no equivalent rule found for customer-acceptance verification. Policy decision needed before go-live (gate G4) |
| D. Notification environment isolation | **Partial**: production email needs an explicit opt-in flag (present in code); response origin is tagged; Preview and Production notification rows are not separated by environment. Keep production email OFF |
| E. Other P2 hardening | Not re-audited |

Supabase security advisor (production project, 6 Dec): no errors. Warnings: `is_org_admin` and `is_org_member` are SECURITY DEFINER
functions executable by `anon` and `authenticated`; 8 functions with a mutable search path; 65 tables with RLS and no policy (the intended
service-role-only pattern).

**Mandatory before staff UAT (PROPOSED):**
1. **M1** Merge `main` into the stack (6 files, 7 hunks), clear the 2 lint errors, get CI green. Without it the stack cannot be rebuilt (Next security gate).
2. **M2** Put the unpushed address-refresh and manager-role-model commits on GitHub and into the stack, so the applied migration exists in git and the RC contains the code the database already expects.
3. **M3** Decide and record what UAT is: today `newquip-uat` runs against the **production database with the production service-role key**. Either accept that explicitly for staff UAT with the NewQuip organisation only, or separate it (decision in section 4). Confirm, without exposing secret values, that the Cin7 write switch and production email flag are OFF in that project. NOT VERIFIED: the values are hidden.
4. **M4** Keep the portal internal-only until item A is fixed.
5. **M5** Remove `anon` execute on `is_org_admin` / `is_org_member` (needs a shared-database migration: **approval required**, not applied).
6. **M6** Live negative test of rep isolation with two real rep logins on the RC.

## 7. Existing signed NewQuip commercial agreement

**Not located.** Searched: the repository (all docs on `main` and the NewQuip branches), the Spark Knowledge vault, the owner's mailbox
(NewQuip, agreement, contract, proposal terms), SharePoint, and local Documents/Desktop/Downloads by file name. Found only: a
**"NewQuip Integrated Business Platform: Commercial Proposal" PDF dated 18 Oct 2026** in Downloads (a proposal; **not read in detail and not confirmed as signed**),
meeting recaps, POC feedback documents and quotation previews. Recorded as a **legal dependency**: owner to supply the signed
agreement (or confirm that none exists). No terms were inferred. The two discussion drafts remain unchanged.

## 8. Phase 1 plan to 31 December

Assumptions (planning, not commitments): 31 Dec is the deadline for a **tagged, CI-green, security-gated, UAT-ready release candidate**,
not production go-live. Effective working days: 7–11, 14–18, 21–24 and 28–31 December (about 17), with the year-end shutdown risk on 24–31.
Phase 1 functional scope is **frozen to defect fixes** for Solution Builder (Product Builder), Template Builder, pricing, approvals and project workflows.
No unrelated future modules (the eight 5 Dec requirements stay out). The e-sign stack is untouched.

### Workstreams

| WS | Work | Owner | Window |
|---|---|---|---|
| WS1 RC baseline | M1 + M2: merge `main`, resolve 7 hunks, push local branches, CI green, tag `rc-base` | Spark engineer; independent review | 7–11 Dec |
| WS2 Separation | S1 profile switch (replace org-ID constant, hide SaaS pages, drop overlays); S2 dedicated Vercel project wiring (no purchase); S3 export tool hardened and guard tests made profile-aware; S5 env-variable catalogue, SBOM and licence inventory | Spark | 9–23 Dec |
| WS3 Database decision | Local bootstrap and data-copy rehearsal; auth migration plan; measured timings; go/no-go | Spark; owner decides | 9–15 Dec, cutover only if approved |
| WS4 Security gates | M3–M6, portal narrow credential design (item A), acceptance separation of duties proposal (item C), independent review of every credential/authorisation change | Spark; independent reviewer | 9–23 Dec |
| WS5 Product acceptance | Re-run the UX-006h multi-role UAT script and the pricing validation set on the **RC build**; log defects; fix defects only (Solution Builder, Template Builder, pricing, approvals, projects) | NewQuip testers with Spark | 14–29 Dec |
| WS6 Operations | Backups configured, **one restore test recorded**, rollback procedure, runbooks, status of Cin7 write and email switches | Spark | 14–23 Dec |
| WS7 Legal | Owner supplies signed agreement; Tuesday decisions on D1–D10; counsel review items; no escrow agent engaged until chosen | Owner, counsel | from 8 Dec |
| WS8 Release | RC tag `rc-1`, export deposit candidate (Level 1/2), release notes, known-issues list, acceptance evidence pack | Spark | 28–31 Dec |

### Critical path
`M1/M2 baseline merge → CI green → S1 profile switch → security gates M3–M6 → RC build deployed to the chosen UAT target → UAT scripts + restore test → rc-1 tag and export Level 2 check` (about 14 effective days). Dedicated DB cutover (WS3) is **off** the critical path unless the 15 Dec gate chooses it; if chosen it adds roughly 3 effective days and must finish before UAT starts, or move to January.

### Risks
| # | Risk | Mitigation |
|---|---|---|
| R1 | Merge of `main` surfaces a regression in middleware/auth or Toolbox Quotes (4 of the 7 hunks are in `middleware.ts`, its test and `quotes/actions.ts`) | Independent review; run the full suite (several thousand tests) and the SQL matrix |
| R2 | Unpushed work exists elsewhere that I have not found (about 130 NewQuip worktrees exist locally) | Inventory unpushed commits across all worktrees (WS1) before tagging |
| R3 | UAT drift: the live UAT build's commit is unknown | Rebuild UAT from the RC tag and record the commit |
| R4 | Auth user migration for a dedicated DB takes longer than planned | Gate on rehearsal; default to staying on A for December |
| R5 | Year-end availability (24–31 Dec) | Front-load critical path; hold only defect fixes after 23 Dec |
| R6 | Legal inputs late (signed agreement, owner decisions) | Do not block engineering; those items gate **go-live**, not the RC |
| R7 | Escrow deposit exposes other-customer or NewQuip-confidential content | Name scan, never-export rules, manual review, NewQuip-confidential snapshot handled under the highest tier |

### Realistic scope statement
By 31 December: a tagged RC on a current, secure base with CI green; staff UAT run against it; security gates M1–M6 cleared (item A and the
dedicated database excepted if not approved); a proven filtered export; one restore test; a profile switch so the same code can be deployed as
"Toolbox" or "NewQuip". **Not** by 31 December: production go-live, production email, Cin7 writes, the eight new functional requirements,
customer-facing portal use, final legal agreements.

## 9. Approvals needed (nothing below has been done)
1. Resolve and push the `main` merge into the stack (branch-level, no deployment): **recommended now**.
2. Push the two local-only NewQuip branches to GitHub (preserves work already reflected in production's database).
3. Database decision on 15 Dec (shared vs dedicated), including any Supabase project purchase.
4. Shared-database migration to revoke `anon` execute on two functions.
5. Supply the signed commercial agreement or confirm none exists.
