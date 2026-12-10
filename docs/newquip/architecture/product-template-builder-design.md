# NewQuip Product Builder and Template Builder: design for Phase 1

Status: DESIGN ONLY (2026-12-06). No migration written or applied. Needs owner confirmation of the open questions in section 7 before any build starts.
Evidence base: the independent verification of the #302 stack head (see `newquip-phase1-acceptance-matrix.md`).

## 1. Starting point (verified)

Grower House is not "template data": it is TypeScript. Product keys (`GrowerItemKey`), the sizing rules (`GROWER_RULES`, `verifiedCompute`, `defaultCompute`,
`suggested`, e.g. lights = ceil(area / 25)), the two "revisions" (`grower-2026-10`, `grower-2026-11`) and the display template are constants. What is already
data, and is reused: versioned SKU/factor lines per existing package (`newquip_package_mappings`, 0109, immutable versions), pricing revisions (0123, 0126),
FX/freight/markup controls, project stage templates (0111, immutable versions, approve/duplicate/retire pattern), the Rep → Estimator → Manager state machine, and
the sealed `AcceptedBaseline` (deep-frozen, hash-checked).

## 2. Principles
1. One engine. Grower House becomes **template data** interpreted by the same evaluator as every other template. No second code path, no per-template code.
2. Data, not code: no arbitrary JavaScript or formulas typed by users. Rules are a **closed set of typed rule kinds** that the evaluator knows.
3. Everything a quote depends on is a **version** that becomes immutable when published (DB trigger, as 0109 and 0111 already do).
4. A quote pins exact versions. Approval freezes the **resolved** result, not references: BOM lines, rule bodies, prices, template and product versions.
5. Org-scoped, service-role-only access like the rest of NewQuip; authorisation by existing roles (Estimator/Manager author, Manager publishes). All changes audited.
6. Escrow-friendly: the template tables, seed data and evaluator are part of the NewQuip deployment; nothing lives only in Spark's database.

## 3. Data model (proposed; migration numbers to be assigned by the single migration owner, after 0130 and clear of the e-sign 0131-0133 reservation and the 0134 revoke migration)

| Table | Purpose | Key columns |
|---|---|---|
| `newquip_products` | A sellable item or equipment package | id, org_id, key (unique per org), name, kind (ITEM / PACKAGE), created_by |
| `newquip_product_versions` | Immutable BOM and pricing definition | product_id, version, status (DRAFT / PUBLISHED / RETIRED), components jsonb (lines: Cin7 SKU, quantity rule ref or fixed factor, unit, price source, optional/allow-substitute), published_by/at, content_hash |
| `newquip_rule_sets` / `newquip_rule_versions` | Quantity and sizing rules | rule_set_id, version, status, rules jsonb (typed rules, schema below), content_hash |
| `newquip_quote_templates` | A quotation template | id, org_id, key, name |
| `newquip_quote_template_versions` | Immutable template definition | template_id, version, status (DRAFT / TEST / PUBLISHED / RETIRED), input_schema jsonb (fields, types, validation), sections jsonb (ordered sections referencing product versions and rule versions), pricing_mode, content_hash, approved_by/at, published_by/at, parent_version (copy lineage) |
| `newquip_quotes.template_version_id` | Pin | replaces `templateRevision` constants; nullable for legacy quotes |
| audit | `newquip_builder_events` | who/what/when for create, edit, test, approve, publish, retire |

Immutability triggers: a PUBLISHED or RETIRED version cannot be updated or deleted; DRAFT rows may change but never after `published_at` is set. At most one
PUBLISHED version is "current" per template key, but older published versions stay usable by quotes that pinned them.

### Rule kinds (closed list; evaluator is generic)
`fixed(qty)`, `per_unit(factor, of: input)`, `ceil_ratio(of: input, divisor)`, `lookup(of: input, table)`, `band(of: input, bands)`, `min_max(rule, min, max)`,
`conditional(when, then, else)` with a restricted predicate language (comparisons on inputs and booleans, no code), `estimator_input(name)`, `manual_selection(options)`.
Each rule has an id, a classification (VERIFIED / SUGGESTED / DEFAULT as today) and a treatment, so the existing rule register and the "never silently fill a gap" principle survive.

## 4. Evaluator, parity and freeze
- One generic evaluator replaces `calculate.ts` and `evaluate.ts`. It is pure and deterministic.
- **Parity gate:** the existing Grower golden tests (`golden.ts`, `legacy-template-golden.test.ts`, `calculate.test.ts`) run against Grower-as-data and must produce byte-identical BOMs before the old code is switched off. Both the 2026-10 and 2026-11 revisions are seeded as two template versions.
- **Freeze:** `AcceptedBaseline` stores the resolved template, rule and product version ids, content hashes, the resolved rule bodies and the full BOM. New tests: after approval, publish a new template version, change a mapping, change a rule version, change prices; the baseline JSON, its hash and the project baseline must be unchanged.

## 5. UI (minimum for Phase 1)
Builder workspace for Estimators/Managers: create product (components, Cin7 SKU lookup with the existing read-only Cin7 check, price source); create/edit rule set with a form per rule kind and a **test panel** (enter inputs, see the BOM, compare to the previous version); create/copy template; configure sections and the input form; submit for approval; Manager approves and publishes; retire. The Rep/Estimator quote screens render the input form from the template's `input_schema` instead of Grower-specific components (the Grower-specific forms stay until parity is proven, then are removed).

## 6. Effort (independent estimate, one engineer, engineer-days) and staging
| Slice | Content | Days |
|---|---|---|
| B1 | Product catalogue as data (tables, actions, UI, Cin7 SKU check) | 5-6 |
| B2 | Rule sets as data and the generic evaluator, Grower rules ported, parity proven | 8-10 |
| B3 | Quote templates: versions, copy/edit, test, approve, publish, retire, pinning | 6-8 |
| B4 | Dynamic input form and rendering driven by `input_schema` | 6-8 |
| B5 | Grower as template v1 plus a **second genuinely different template** | 5-7 (needs owner rules) |
| B6 | Freeze and regression tests across versions | 3-4 |
| Total | | about 33-43 |

B1-B3 and B6 form a coherent first release (catalogue, rules, template lifecycle, Grower on it, frozen baselines). B4 and B5 depend on B2/B3 and on owner inputs.

## 7. Open questions (need the owner)
1. **Which second template?** (for example weaner, farrowing or another existing NewQuip product line) and who supplies its rules, SKUs and a set of approved test cases.
2. **Original Phase 1 specification.** None exists in the repository or vault. The nearest records (`docs/newquip-poc-final-implementation-matrix.md`, the template page comment "deliberately not the Rules & Templates editor", and the 2026-10-17 direction note "do not build yet: rules admin, template designer") describe Grower as read-only. Please supply the approved document, or confirm that the 8 requirements stated on 6 Dec are the specification.
3. Who may author vs publish (proposal: Estimator drafts, Manager approves and publishes).
4. Rule kinds beyond the list above that real NewQuip rules need (Sean's ventilation engine is a separate protected engine and is not in this scope).
5. Whether templates are per organisation (proposal) or shared across Spark customers (not recommended).
