# NewQuip Phase 1: staged acceptance matrix v2 (7 Dec 2026, after owner decisions D1-D8)

Supersedes the scope split in `newquip-phase1-acceptance-matrix.md` (6 Dec), which stays as the evidence base for items verified there. Nothing here is hosted or live UAT evidence unless stated. No production change has been made.

**Phase 1A (December) is a staged delivery. It is NOT the completed self-service Product and Template Builder.** The full builder remains mandatory in Phase 1B (January 2027).

## 1. Owner decisions recorded (7 Dec 2026)
| ID | Decision |
|---|---|
| D1 | Option B approved as the December scope (Phase 1A). Full builder (dynamic forms, comprehensive product authoring, second end-to-end template) is mandatory Phase 1B in January 2027. Not a permanent scope reduction. |
| D2 | Do not invent a second template or its rules. Recommend from the real register and sources; incomplete candidate stays an unpublished draft; must not block Grower House acceptance. |
| D3 | Prepare a dedicated isolated NewQuip test Supabase environment. Boolean-only inspection of Cin7 write, Toolbox quote write and production email flags approved. Verify UAT Cin7 credential identity by non-secret evidence. Until proven, current UAT is treated as NOT isolated; no unrestricted staff UAT, external email or Cin7 writes. A paid project needs an exact cost and separate approval. |
| D4 | Harden the Toolbox quote write switch: fail closed; needs deployment environment, explicit authorisation and approved integration target; an env var alone must not permit live writes. Independent review, regression and negative tests. Production writes not enabled. |
| D5 | One named technical migration owner for the Phase 1 workstream (numbering, compatibility, bootstrap, rollback, environment targeting, ledger, review evidence). No other stream applies schema changes. **Name must be confirmed before any hosted migration (open).** |
| D6 | Validate 0134 in an isolated test environment only (function ownership/grants, anon and PUBLIC, authenticated compatibility, RLS, API logs, rollback). Fix the header nit. Not applied to production without separate approval. |
| D7 | Continue the dedicated-database rehearsal (identities, permissions, storage hashes, transaction integrity, auth and MFA re-enrolment, measured times, encryption-key portability with a re-encryption or rotation path). No live ENCRYPTION_KEY in the deposit or reports. No cutover, purchase or production migration. |
| D8 | PR #323 stays draft until independently validated. Complete deployment profile and filtered export. Resolve the 11 export test failures (or document and independently validate profile-specific exclusions); filter unrelated customer references; prove an independent build. No permanent fork. |

## 2. Eight product requirements split by phase
| # | Requirement | Status 7 Dec (class from 6 Dec verification) | Phase 1A (31 Dec) target | Phase 1B (Jan 2027) target |
|---|---|---|---|---|
| 1 | Create products/packages without programming | NOT BUILT | Versioned product and package catalogue as data (B1) with Cin7 SKU check; authoring UI for the minimal catalogue | Comprehensive product authoring UI |
| 2 | Genuine SKUs, BOMs, approved pricing, quantity rules | PARTIAL | Rules-as-data foundation and generic evaluator (B2); Grower rules ported with golden-test parity | Full rule authoring forms for all rule kinds, test panel |
| 3 | Create/copy/edit/version/approve/publish templates | NOT BUILT | Template lifecycle: draft, review, publish, version, retire, pin (B3) | Copy/edit UX polish, configurable sections |
| 4 | Grower House through the configurable system | NOT BUILT | Grower seeded as template data, calculations unchanged, parity proven | Grower input form rendered from schema (B4) |
| 5 | A genuinely different template end to end | NOT BUILT | Candidate held as an **unpublished draft** only (section 4); no acceptance claim | Second template published and run end to end (B5) |
| 6 | Published templates flow Rep, Estimator, Manager | BUILT AND VERIFIED for Grower workflow | Preserved; published template versions flow through the existing state machine | Verified with second template |
| 7 | Approved quotes create frozen baselines | BUILT AND VERIFIED | Preserved; baseline records template/rule/product version ids and hashes | Same for second template |
| 8 | Later changes cannot alter approved quotes | PARTIAL | Publish immutability triggers and regression tests (B6): new template version, mapping, rule, price changes leave baselines unchanged | Extended to second template |

### Phase 1A exit criteria (31 Dec)
- Tagged, CI-green release candidate; Grower House runs through the versioned template configuration; catalogue and rules-as-data in place.
- Existing quotation-to-project workflow re-verified.
- Secure isolated UAT evidence; deployment profile; independently buildable escrow package (no unresolved validation items); restore and continuity test evidence.
- Known-issues list and Phase 1B backlog.

## 3. Phase 1B (January 2027) backlog
B4 dynamic input forms; full Product Builder; full Template Builder with configurable forms; second migrated template (B5); end-to-end new product/package and template creation without programming. Estimate from the design doc: B4 6-8 days, B5 5-7 days after inputs, plus authoring UI completion. Phase 1B dates are set after the 15 Dec gate and the second-template inputs arrive.

## 4. Second template candidate (D2)
**Evidence searched:** the repository (templates, mappings, seeds, snapshot, rule register, pricing, handoff docs), the Spark Knowledge vault, SharePoint and Outlook (read-only). **Finding: the register contains exactly one NewQuip template (Grower House).** No weaner, farrowing, finisher or other template, rule set, SKU list, price list or test case exists in any location searched. The only product-line hints are: Cin7 item descriptions ("CUP DRINKERS (NEW TYPE) GROWER & FINISHER", a weaner exclusion in the feeder SKU matcher) and the master snapshot (21 Grower SKUs). The Outlook thread "Grower product mappings" (12 Nov) concerns Grower only. (Documents attached to emails and any NewQuip-held workbooks were not opened or may not be accessible; they may hold more.)

| Candidate | Engineering rules | Real SKUs/prices | Commercial importance | Builder reuse | Test cases | Assessment |
|---|---|---|---|---|---|---|
| Finisher house (sibling of Grower) | Not documented; likely overlaps Grower rule kinds (per-pen, area/25 lighting, drinker ratio), **unconfirmed** | Partial overlap with Grower SKUs (same feeder/drinker/light families), unconfirmed | Unknown; to be stated by NewQuip | High for the generic evaluator but **not "genuinely different"** if it only changes parameters | None | Weak as proof of generality |
| Weaner house | Not documented | Not documented | Unknown | Likely different layout/rules | None | Information absent |
| Farrowing house | Not documented | Not documented | Unknown | Likely different and richer rule kinds (stronger test of the builder) | None | Information absent |

**Recommendation (not a decision, and based on absence of evidence):** do not select a template on the current record. For Phase 1B the most useful proof is a template with a different rule structure (farrowing or weaner), with the finisher house only a low-risk fallback. NewQuip (Sean, Shirnel) must nominate which product line has the largest quote volume and the most complete costing workbook. Status: **candidate not selected; no draft created; Grower acceptance unaffected.**

**Outstanding information required from NewQuip (per candidate):**
1. The existing quotation or costing workbook for the product line (the equivalent of the Master workbook sheets used for Grower), with the sheets that hold part codes and quantities.
2. Written quantity and sizing rules with confirmation of each rule's status (verified, suggested, default) and which values the estimator overrides.
3. Real Cin7 SKUs for every component and the approved price source (supplier cost currency, freight, markup, the FX treatment used for Grower).
4. At least 3 to 5 representative past quotations with inputs and final BOMs as regression cases, including one edge case.
5. Customer-facing section layout and wording, tax treatment, and any items that require supplier quotes or engineering review.
6. Named NewQuip owner who signs off the rules and the test cases.
If items 1 to 4 are incomplete when work starts, the template stays an unpublished draft.

## 5. Dated critical path to 31 December
Working days 7-11, 14-18, 21-24, 28-31 Dec. Owner of each item is the Phase 1 workstream unless stated.
| Dates | Item | Gate |
|---|---|---|
| 7-9 Dec | Environment flag inspection (boolean-only), UAT Cin7 identity check, test Supabase cost quote to owner | Owner approves any purchase |
| 7-10 Dec | Name the migration owner; second-template information request sent to NewQuip | Name confirmed before any hosted migration |
| 7-14 Dec | Deployment profile switch; 11 export guard tests profile-aware; customer-reference filtering | Independent review of exclusions |
| 8-14 Dec | D4 fail-closed Toolbox quote write gate with negative tests; independent review | Reviewer APPROVE |
| 8-24 Dec | B1 catalogue, B2 rules-as-data and evaluator, Grower parity | Golden tests byte-identical |
| 10-15 Dec | Test Supabase set-up (after approval); 0134 validation on it; DB rehearsal on a real test project | 15 Dec dedicated-DB decision gate |
| 14-28 Dec | B3 template lifecycle, pinning, approval, publish, retire | Migrations only via named owner |
| 21-30 Dec | B6 immutability regression tests | Pass |
| 22-30 Dec | Staff UAT on the isolated RC | Isolation proof first |
| by 23 Dec | Security gates S4-S8 | Independent reviews |
| by 29 Dec | Restore test, escrow export Level 2, SBOM, secrets and env manifest, clean-machine build | No unresolved validation items |
| 31 Dec | rc-1 tag, evidence pack, known issues, Phase 1B backlog | Owner review |

## 6. Risks to the milestones
| Risk | Effect | Mitigation |
|---|---|---|
| B1+B2+B3+B6 is about 22-28 engineer-days against about 17 effective days | December slip | Parallel worktrees on separable slices; cut B1 UI to minimum; Grower parity is the non-negotiable item |
| Second-template information does not exist yet | Phase 1B delay | Request issued 7-10 Dec; January start depends on delivery |
| Migration owner not named | No hosted migration, blocks test environment and builder tables | Owner to name the engineer |
| UAT isolation unproven; flag values unread | UAT cannot begin | D3 inspection; test Supabase approval and cost |
| Year-end shutdown at NewQuip and Spark | Reviewer and sign-off availability | Book independent reviews early |
| Encryption-key portability for credentials | Dedicated DB dependent on Spark key | Re-encryption/rotation path designed in rehearsal |
| Export guard tests and customer references unresolved | Escrow not a PASS | Section 9 of the v1 matrix remains open until closed |
| Hidden Phase 1 specification absent | Dispute over scope | Eight requirements stated 6 Dec treated as the specification; staged per D1 |

## 7. Genuine blockers needing the owner
1. Name of the migration owner (D5).
2. Approval and exact cost of the dedicated test Supabase project, once quoted.
3. NewQuip nomination of the second template and delivery of its information (section 4).
No other decisions are being reopened.
