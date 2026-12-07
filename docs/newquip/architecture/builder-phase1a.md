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

## Not done
B3 template lifecycle (review state, `template_version_id` pin on quotes), B6 freeze regression across versions, rule-authoring forms, dynamic input forms, second template (Phase 1B).
