# NewQuip builder, Phase 1A foundation (B1 + B2) - status and evidence

Branch `feature/newquip-builder-catalogue` (off `feature/newquip-rc-base`). Local development only: nothing applied to any hosted database, nothing merged or deployed.

## Migration ownership (D5)
Phase 1 builder migrations are numbered by one owner (this workstream): **0135** (catalogue, builder events, generic version guard) and **0136** (rule sets). 0131-0133 stay reserved for e-sign, 0134 is the anon revoke. Next free builder number (template versions, B3): **0137**. No other stream may apply schema changes. The named human owner is still to be confirmed by the Owner before any hosted migration.

## What exists
| Part | Where | Evidence |
|---|---|---|
| Versioned catalogue and rule-set tables, immutability triggers, append-only audit, RLS on with no client access | `supabase/migrations/0135_*`, `0136_*` | `PGLITE_DIR=<scratch> node scripts/newquip-builder/db-test.mjs` (PGlite, 71 checks: cross-org refused, version numbering, draft/publish/retire transitions, published content/hash/reason frozen, no delete, events append-only, anon/authenticated have no privileges) |
| Rules as data: closed expression kinds, strict validation, no code | `src/lib/newquip-builder/rule-schema.ts` | `catalogue-schema.test.ts` (rejects unknown kinds, code-like content, unknown fields, excess nesting) |
| One generic evaluator | `evaluator.ts`; `calculate.ts` gained `calculateGrowerHouseWith(rules, input)` (the original function delegates to it; behaviour unchanged) | `grower-parity.test.ts` |
| Grower House as data (seed) | `grower-rules-data.ts` | byte-identical `JSON.stringify` results versus the original constants over the scenario grid, every quantity basis exercised; a mutation check confirmed the test detects a changed divisor |
| Product catalogue schema, publish gates, Grower package seed (unchanged compositions) | `product-schema.ts`, `grower-catalogue-seed.ts` | tests; unconfirmed SKUs or quantities stay unpublishable drafts |
| Lifecycle store (create, draft, publish with hash, retire, discard), org-scoped, audited | `version-store.ts`, `kinds.ts` | `version-store.test.ts` |
| Server actions + minimal UI (Manager hub link) | `src/app/newquip-grower/builder/` | role checks inside every action; Demo Mode cannot write |

## Decisions to note
- Estimators and Managers draft; only a Manager publishes or retires. Author and publisher are both recorded; separation of duties between a given Estimator and Manager is NOT enforced (security posture item C is open).
- The seed loads the CURRENT (grower-2026-11) compositions as draft v1. Quotations created under grower-2026-10 keep their frozen definitions in code until template versions pin catalogue versions (B3/B6).
- Both revisions share the same quantity rules (the 2026-11 changes were compositions, not quantity rules).
- The old code path (`GROWER_RULES`, `calculateGrowerHouse`) stays authoritative in the product until template pinning switches quotes to data and parity has run in UAT.

## Update: B3, B6 and review fixes
- **Migrations:** 0137 (quote templates with DRAFT -> REVIEW -> PUBLISHED -> RETIRED, copy lineage, review mandatory, content frozen from submission, `newquip_quotes.template_version_id` pin: nullable, set once, published same-org version only) and 0138 (optimistic-concurrency `rev` counter). Next free builder number: 0139.
- **Full-history proof:** all 132 migrations replay in the rehearsal harness (0095 excluded; 0131-0134 are not on this branch), then `scripts/newquip-builder/full-history-check.mjs` exercises the pin on the real `newquip_quotes` (legacy insert, pin once, clear refused, client roles have no privileges). `db-test.mjs`: 115 checks.
- **Grower House template v1:** `growerTemplateDefinition()` (16 items, Grower rule set). Publishing resolves rule set and product references to exact versions + hashes and freezes them. `loadPinnedRules` returns exactly the frozen rule set (hash-checked) and reproduces the built-in Grower calculation byte-for-byte; a newer rule or template version does not change it.
- **Baseline:** `AcceptedBaseline.templatePin` is additive (absent for legacy quotations, so no existing hash changes) and sealed with the baseline.
- **B6 tests** (`baseline-freeze.test.ts`): new template/rule/product versions and retiring the old template leave the baseline JSON, hash and project baseline unchanged; changed prices, mappings and configuration only change a re-frozen baseline; deep-freeze and tamper detection.
- **Review fixes:** F1 publish is conditional on the `rev` that was hashed (concurrent-edit test); F2 verified-rule parity test and no hidden null cast (a verified expression that cannot be evaluated gives no quantity); F5 divisor floor and finite-result checks; F3 catalogue/test-panel reads need Estimator or Manager.
- **Not wired (decision needed):** pinning at quotation creation. `pinQuoteToTemplateVersion` (Manager) exists and is tested, but `createQuote` does not pin yet, so new quotations stay legacy until that flow change is approved. Rule authoring in the page is JSON-based (validated on save); form-based rule authoring is Phase 1B.

## Update 2: second review (F-A and follow-ups), migration 0139
- **F-A:** `approveAndPublishTemplate` is conditional on the `rev` it read (message identical to `publishVersion`), and the references are re-resolved immediately before the update so a rule set or product retired in between is caught. db-test covers the stale-rev approve case.
- **Pinned-rule integrity:** `loadPinnedRules` now also verifies the template version's own content hash (definition + resolved references) and every referenced product version's hash and content.
- **No orphan parents:** `createParentWithDraft` / `createTemplateWithDraft` delete the parent if the first-version insert fails (0139 lets a parent with no versions be removed; one with versions still cannot).
- **Separation of duties (owner decision still needed):** the approver must differ from the submitter. Enforced in the store AND by a database trigger (0139, case/space-insensitive). Default ENFORCED. A single-Manager deployment can set `NEWQUIP_BUILDER_ALLOW_SELF_APPROVAL=true`; a self-approval then needs a reason, stored on the version (`sod_override_reason`, immutable once published) and in the audit event. NOTE: the NewQuip POC has one person acting in all three roles, so UAT will need this switch on, or a second Manager.
- **Verified-rule fallback (documented, pinned by test):** a data rule marked verified whose input is absent yields no verified quantity and the normal order continues: estimator entry, then confirmed default, then typed input, then "awaiting validation". The built-in constants have no verified rule, so existing behaviour is unchanged.

## Update 3: pinned-template path, 0140, owner decisions
- **Pinned path (DISABLED BY DEFAULT):** `NEWQUIP_PINNED_TEMPLATE_ENABLED` must be exactly `true` (server-side only; `1`, `TRUE`, ` true` are off). Off = `createQuote` is byte-for-byte unchanged (same insert payload, no `template_version_id`, no `pinnedTemplate`). On = `createGrowerQuoteAction` resolves the current PUBLISHED Grower template version (hash-verified template, products and rule set); `createQuote` stores the pin in the draft (`estimator.pinnedTemplate`: version ids, hashes and the frozen rule set) and in `newquip_quotes.template_version_id`. Evaluation of a pinned draft runs the same proven Grower loop over the frozen rule set (`calculatePinned`); a tampered or unreadable pin yields no calculation (never a fallback to the built-in rules). The pin is server-owned like `templateRevision`: a client can neither set, change nor clear it. With the setting on but no published version (or any verification failure) the quotation is refused, never created unpinned. POC demonstrations never pin; legacy quotations stay unpinned; a quotation that was pinned keeps its frozen rules even if the setting is later turned off.
- **Parity proof:** `pinned-path.test.ts` and `pinned-golden.test.ts` run a scenario grid and the pre-reconfiguration golden evaluations through both paths: identical calculation, priced BOM, totals and readiness; sealed baselines identical with the additive `templatePin` set aside (the pin itself is sealed content, so the full hash differs by design). The existing Grower golden suites run unchanged.
- **0140:** the self-approval trigger also fires on INSERT and the override reason must be NULL on every transition except REVIEW -> PUBLISHED; the database checks at publish, atomically (referenced rows locked FOR SHARE), that the rule set and every product version the template resolved to are still PUBLISHED in the same organisation with the recorded hash. Next free migration number: **0141**.
- **Separation of duties stays ENFORCED (owner decision).** `NEWQUIP_BUILDER_ALLOW_SELF_APPROVAL` stays unset; UAT uses TWO Manager accounts (seed note: one Manager submits or an Estimator submits, a different Manager approves and publishes).

## Not done
B3 template lifecycle (review state, `template_version_id` pin on quotes), B6 freeze regression across versions, rule-authoring forms, dynamic input forms, second template (Phase 1B).
