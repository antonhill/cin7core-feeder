# NewQuip Phase 1: implementation and acceptance matrix (6 Dec 2026, after owner decisions)

Classes: **BUILT AND VERIFIED** (working code on the stack head plus a test that exercises the behaviour and passes, or recorded evidence), **BUILT BUT UNVERIFIED**, **PARTIAL**, **NOT BUILT**.
"Verified" here means automated tests ran and passed. Nothing in this matrix is hosted or live UAT evidence unless it says so. No production change was made.

## 1. The eight reinstated Phase 1 product requirements (independent verification of the #302 stack head `e70abbd9`)

| # | Requirement | Class | Evidence | Gap |
|---|---|---|---|---|
| 1 | Create new products and equipment packages without programming | **NOT BUILT** | `template/page.tsx` is read-only. `saveReusableMappingAction` only saves a new version of SKU/factor lines for an existing hard-coded `packageKey` | No UI or action defines a new product or package. Item keys, `COMMERCIAL_MAPPINGS` and `GROWER_RULES` are TypeScript |
| 2 | Configure genuine Cin7 SKUs, component BOMs, approved pricing and quantity rules | **PARTIAL** | SKU and factor lines per existing package are versioned and immutable (0109), checked read-only against Cin7; pricing revisions (0123, 0126), supplier cost, FX, freight, markup controls | Quantity and sizing rules are TypeScript (`rules.ts`: e.g. lights = ceil(area/25)); BOM structure is in code |
| 3 | Create, copy, edit, version, approve, publish quotation templates | **NOT BUILT** | The create/copy/version/retire actions that exist are for **project stage templates** (billing stages, 0111), not quotation templates. Their version immutability is trigger-enforced and tested | A quotation template cannot be created or edited by a user; no publish lifecycle |
| 4 | Grower House works through the configurable template system | **NOT BUILT** | Grower is `GROWER_TEMPLATE`/`growerTemplateSections()`/`GROWER_RULES` constants; baseline stamps `grower-house-v1` | There is no template system for it to run through |
| 5 | At least one genuinely different existing template works end to end | **NOT BUILT** | Only Grower exists; its "revisions" `grower-2026-10`/`-11` are two constants differing in LED package and mapping | None |
| 6 | Published templates flow Rep → Estimator → Manager | **BUILT AND VERIFIED for the Grower workflow; no published templates exist** | State machine `REP_DRAFT → ESTIMATOR_REVIEW → MANAGER_APPROVED_FINAL`; tests `workflow-roles` (ran, pass), `poc-approval`, `staged-approvals`, `role-enforcement-approvals` | Hard-wired to Grower; does not consume a template |
| 7 | Approved quotations create frozen project baselines | **BUILT AND VERIFIED (code and tests read; the key test is in the full suite, which passes on the RC base)** | `AcceptedBaseline` deep-frozen and hash-sealed; migration 0102 guards; `quote-to-claim.test.ts`: approval freezes, tampered seal refused, only approved quotes become projects | Live UAT items in `docs/newquip-uat-tracking.md` are still "awaiting live UAT" |
| 8 | Later product/template changes cannot alter approved quotations | **PARTIAL** | Baseline stores template id/version, rule ids and treatments, configuration, outputs, SKUs, price resolutions, commercial lines; test mutates the **price source** after approval and proves the stored JSON unchanged; mapping versions immutable | No test changes a mapping version, a rule or a template and re-checks. Rules/templates are code, so a code deploy is not covered by a data-level guarantee. Baseline stores rule ids/classification/treatment, not formulas |

**Finding that changes the plan.** Items 1-5 are not built, and **no approved Phase 1 Product Builder or Template Builder specification exists in the repository or the knowledge vault.** The nearest records say the opposite: Grower is a read-only template ("Grower House Template v1 (read-only detail)", "deliberately not the Rules & Templates editor"), and the 17 Oct 2026 direction note says "do not build yet: rules admin, template designer". The 5 Dec requirements register has no builder item. The eight requirements are therefore a requirement that was never specified or built. This is a scope fact, not a defect. It is now in the critical path (section 7) and not hidden.

Missing functionality and design: `product-template-builder-design.md` (same folder). Estimated **33-43 engineer-days** (catalogue 5-6, rule sets and generic evaluator with Grower parity 8-10, template lifecycle 6-8, dynamic forms 6-8, Grower as template plus a genuinely different second template 5-7, freeze tests 3-4).

## 2. Existing verified functionality (kept intact)

| Area | Status |
|---|---|
| Grower budget quotation, pricing (OXR FX, freight, markup, supplier cost), customer summary/PDF | BUILT AND VERIFIED by automated tests (full suite on the RC base: **9,026 passed, 0 failed**) |
| Rep → Estimator → Manager approvals, staged approvals, rep revision comparison, role enforcement | BUILT AND VERIFIED (tests); live multi-role UAT not completed |
| Approved baseline → Project, stages, variations, claims, Cin7 sale/claim posting (writes OFF) | BUILT AND VERIFIED (tests); live evidence limited to the Nov UAT/POC runs |
| Rep isolation (0122, applied to the shared database; SQL tests in CI) | BUILT; live negative test with two real rep logins NOT VERIFIED |
| Customer response portal (separate app) | BUILT AND VERIFIED (tests, portal build); uses a broad service-role credential: open security item |
| Per-user Toolbox module access, NewQuip-only shell | BUILT AND VERIFIED (tests) |
| Stack builds on current `main` | **Done**: `feature/newquip-rc-base` (draft PR #323): tsc 0, lint 0 errors, 9,026 tests pass, app and portal `next build` pass on Next 16.4.5; independent review of the conflict resolutions: no defect found. CI on #323 was still running when this was written |

## 3. Release-critical security work (before staff UAT unless stated)

| # | Item | State |
|---|---|---|
| S1 | RC base on a current, buildable dependency set | **Done** on `feature/newquip-rc-base`; CI pending |
| S2 | Two local-only branches on GitHub; applied migration reconciled with source | **Done**: `fix/newquip-manager-role-model` (contains `fix/newquip-approved-customer-address-refresh`) pushed. History: 7 commits, one author, no secret patterns. Applied migration 0130 matches the committed file after comment/whitespace normalisation |
| S3 | UAT isolation (see section 4) | **Blocker: owner decision and verification needed** |
| S4 | Revoke `anon` EXECUTE on `is_org_admin` / `is_org_member` | Migration, test and write-up on branch `security/revoke-anon-org-membership-functions` (status in section 6); **not applied; needs separate approval** |
| S5 | Customer portal still uses the service-role client (posture item A) | Open. Portal stays internal-only; needs a narrowly scoped credential design before any external customer link |
| S6 | Acceptance-verification separation of duties (posture item C) | Open policy decision |
| S7 | Notification environment isolation (posture item D) | Partial; production email must stay OFF |
| S8 | Live rep-isolation negative test on the RC | Not done (needs two test rep logins on an isolated target) |
| S9 | Toolbox-quote Cin7 write switch (reviewer note) | `NEWQUIP_TOOLBOX_QUOTE_WRITES_ENABLED` is default OFF, exact `true`, required Supabase project and POC instance. It does **not** also require the Preview or UAT-store condition that the generic write switch requires. A Production deployment on the NewQuip database with that variable `true` could create Cin7 quotes on the POC instance. Owner to confirm this is intended, or add the stricter condition |

## 4. UAT safety (critical): what was verified, without reading any secret value

Verified (Vercel, project `newquip-uat`, non-secret metadata and repository code):
- Deployment identity: `dpl_HmdRw6pNQrZwcJbZkuem3FgSvfu4`, created 28 Nov 2026 12:02 (SAST), target **production**, built by CLI, so **the source commit is unknown** and the page carries no build stamp. Functions run in Vercel region **iad1 (US East)** while the database is in eu-west-1; a `dub1` region branch exists but is not applied.
- Database wiring: `SUPABASE_URL` and the public URL point at `pnzwjqjovx…`, the **production** `cin7toolbox` project. The code's own write gate *requires* that project (`NEWQUIP_REQUIRED_SUPABASE_REF`), so UAT is designed around the shared production database. The deployment also holds the production service-role key and encryption key.
- Visible (non-secret) settings: `CIN7_CREDENTIAL_STORE=uat`, `NEWQUIP_DEMO_MODE_ENABLED=false`, `NEWQUIP_LINK_ENVIRONMENT=preview`, `NEWQUIP_UAT_TEST_EMAIL_ENABLED=true`, `NEWQUIP_AUTO_PRICING=on`.
- **Cin7 writes:** by code, writes happen only if `NEWQUIP_CIN7_WRITES_ENABLED` is exactly `"true"` **and** (Preview, or Production with `CIN7_CREDENTIAL_STORE=uat`, which is the case here) **and** the database is the required project. They use only the separate **UAT credential column**, which exists for the NewQuip POC organisation. **The flag's value is hidden (secret type) and I did not extract it.** So whether UAT can currently write to Cin7 is **not verified**.
- **Email:** by code, a deployment with `CIN7_CREDENTIAL_STORE=uat` is *restricted*: only five exact Spark mailboxes are allowed, subjects are marked `[PREVIEW]`, everything else is suppressed; production email additionally needs `NEWQUIP_PRODUCTION_EMAIL_ENABLED=true`. `NEWQUIP_UAT_TEST_EMAIL_ENABLED=true` allows a test PDF email to one configured test address (value hidden). Real customer emails cannot leave by this path. Provider key present, not read.
- Tenant protections: access is by the NewQuip organisation id and roles in server code; the service-role key can read every tenant, so a code defect is a cross-tenant risk. The portal project holds the same class of key.
- Real data: the NewQuip organisation in that database holds real quotations (for example one real customer quote marked "never modify"); UAT users act on it.

**Not verified, needs you (one-line each):**
1. The values of `NEWQUIP_CIN7_WRITES_ENABLED`, `NEWQUIP_TOOLBOX_QUOTE_WRITES_ENABLED` (if present) and `NEWQUIP_PRODUCTION_EMAIL_ENABLED` on `newquip-uat`. Either look at them in the Vercel dashboard, or give me explicit permission to read them boolean-only (my rule is not to extract stored secrets without permission).
2. That the **UAT Cin7 credential points at a Cin7 test/demo account**, not NewQuip's live Cin7 company. This is the single most important fact for allowing writes at all.

**Recommended isolated UAT target (PROPOSED):**
- **U1 (preferred, needs purchase approval):** a dedicated NewQuip *test* Supabase project plus a dedicated Vercel project built from the RC tag with `DEPLOYMENT_PROFILE=newquip`, its own keys, the UAT Cin7 credential only, writes OFF, email restricted to the allowlist, seeded synthetic data. This is the same architecture as the production target, so UAT also rehearses the cutover.
- **U2 (interim if U1 is not approved; read-only UAT):** keep the current project, but only after you confirm items 1-2: writes OFF, a named tester list, no edits to real quotes (use copies), and no customer-facing portal links. Unrestricted staff UAT on this setup is **not started and not recommended**.
- Whichever is chosen, rebuild UAT from the RC tag and record its commit; do not keep a CLI deploy of unknown commit.

## 5. Branch integration sequence (no production merge in this sequence)

| Step | Branch | Status |
|---|---|---|
| 0 | `fix/newquip-manager-role-model` (contains address-refresh, on top of #302 stack) | Pushed |
| 1 | `feature/newquip-rc-base` = step 0 + `main` (084962d3) | Done, draft PR #323, review approved, CI running |
| 2 | `security/revoke-anon-org-membership-functions` (0134), based on `main`, merged into the RC base only after approval of the migration | In progress (section 6) |
| 3 | `feature/newquip-separation-manifest` (closure and export tooling, docs): rebase onto step 1 and make the 11 guard tests profile-aware | Next |
| 4 | Deployment profile switch S1 (`DEPLOYMENT_PROFILE`), replacing the organisation-id constant and the two overlays | Next, after step 1 CI |
| 5 | Builder slices B1-B6 on `feature/newquip-builder-*` branches off the RC base, **one migration owner**, numbers after 0134 and clear of e-sign 0131-0133 | Blocked on owner decisions (section 8) |
| 6 | Tag `rc-1` on the integration branch; escrow export Level 2 from that tag | 31 Dec target |
| Never in this sequence | merge to production `main`, production deploy, production migration | Not authorised |

Stack PRs #126-#302 are preserved untouched. The e-sign stack (#305-#322) is untouched. An open note: stack PRs #126... all target one another; the RC base PR #323 targets `main` as a **draft** and is not intended to merge.

## 6. Database separation rehearsal and decision gate
Status: the rehearsal (bootstrap, SQL tests, data-transfer script with a leak test, authentication plan, storage recovery runbook, measured results) and the revocation migration with its tests are being built by an engineer agent in isolated worktrees (`feature/newquip-dedicated-db-rehearsal`, `security/revoke-anon-org-membership-functions`), on an in-process Postgres because no Docker or Postgres is installed here. **Results are not claimed yet**; they are added to this section when the branches land and are independently reviewed.
Decision gate (for 15 Dec, owner): (a) schema bootstrap passes on the full migration history; (b) SQL tests pass or each failure is explained as a shim limit; (c) transfer leak test shows zero other-tenant rows; (d) measured downtime acceptable; (e) authentication plan accepted (re-invite vs export); (f) **purchase approved** for the project(s); (g) cutover window agreed. Default if not passed or not approved: stay on the shared database with the controls in section 4.

## 7. Executable critical path to 31 December

Effective working days 7-11, 14-18, 21-24, 28-31 Dec (about 17). Status of each node today in brackets.

1. Baseline merge, CI green (done locally, CI pending) → 2. profile switch S1 and export guard tests (7-14 Dec) → 3. **Builder B1+B2** catalogue and rule engine with Grower parity (8-24 Dec) → 4. **B3** template lifecycle and pinning (14-28 Dec) → 5. **B6** freeze and cross-version regression tests (21-30 Dec) → 6. UAT target decision and U1/U2 setup (decision by 9 Dec; set-up 10-15 Dec) → 7. Staff UAT on the RC (22-30 Dec) → 8. security gates S4-S8 (parallel, by 23 Dec) → 9. restore test and export Level 2 (by 29 Dec) → 10. `rc-1` tag and acceptance evidence pack (31 Dec).
B4 (dynamic forms) and B5 (second template) are off the December critical path **only if the owner approves the staged scope below**; otherwise they are on it.

**Honest feasibility.** The full builder is estimated at 33-43 engineer-days of single-engineer work against about 17 effective days, with a year-end shutdown risk and unspecified requirements for the second template. Parallel worktrees help the slices that do not share a migration stream, but the data model, rule engine and template lifecycle are sequential. I do **not** assert that all eight requirements can be demonstrated by 31 December.

| Option | Content by 31 Dec | Risk |
|---|---|---|
| A. Full builder (B1-B6) | All eight items | Very high. Needs the second template's rules by about 10 Dec, approved parity test data, and no slippage |
| **B. Staged (recommended)** | RC contains B1+B2+B3+B6: catalogue as data, rules as data with a generic evaluator, Grower House running **as template data** with proven parity (items 1, 2, 3 in minimal form, 4, 6, 7, 8). B4 dynamic forms and B5 second template follow in January | High but achievable; **this is an explicit change to Phase 1 and needs your approval, it is not a quiet redefinition** |
| C. Hardening only | Items 6-7 as today | Not acceptable under your instruction |

## 8. Decisions and blockers that need you
1. **Scope option A or B** for the builder (section 7), and the **original Phase 1 specification** if one exists outside the repository, or confirmation that the eight requirements are the specification.
2. **Second template:** which one, who supplies its rules, SKUs and approved test cases, and by when (suggest 10 Dec).
3. **UAT target:** U1 (needs approval to purchase a Supabase project) or U2; plus the two verifications in section 4 (flag values; UAT Cin7 credential is a test account).
4. **S9:** confirm or tighten the Toolbox-quote write switch.
5. Authorise the migration owner role for the builder tables (one stream; numbers after 0134).
6. Dedicated production database cutover remains a 15 Dec decision gate (purchase and cutover approval separate).
Not authorised and not done: production merges or deploys, migrations on any hosted database, Supabase purchases, Cin7 writes, production email, customer activation, legal acceptance. The commercial agreement and escrow documents remain discussion drafts; nothing is inferred from the October proposal.

## 9. Escrow export: unresolved validation items (not a PASS)
- 11 of 3,401 exported tests fail (repository-wide guard tests that read files outside the export): `no-cin7-write`, `access-and-register`, `bulk-write-aal2`, `cin7-post-classification`, `import-push-aal2`, `internal-tenant-scoping-route`, `locale-independent-messages`, `module-action-boundary`, `po-create-aal2`, `service-role-allowlist`, `0095_seed_reconciliation`. Status: **unresolved validation items**.
- Other-customer names still appear in shared Cin7/sync/report code and in `src/newquip/access.ts` (operational-customer denylist). Status: **unresolved**; must be cleared or reviewed before any deposit.
- Secrets and licensing manifest, SBOM, environment-variable catalogue, backup/restore verification and independent clean-machine build: **not yet produced**.
- Export therefore carries **no PASS** and is labelled "dry run, validation incomplete".
