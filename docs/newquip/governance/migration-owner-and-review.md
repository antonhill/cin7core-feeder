# NewQuip Phase 1A: migration owner and independent reviewer

Status: NAMED PEOPLE NOT YET ASSIGNED (2026-12-07, revised). Nothing here authorises a hosted change.
Owner instruction (7 Dec): ONE accountable Spark migration engineer (a named person) and a SEPARATE independent reviewer, with a record of who approves environment targeting, migration application, rollback and verification. No names are invented below. Until Anton Hill names people, the Claude builder stream and the reviewer agents act only as technical executors and reviewers, and Anton Hill is the sole approver.
Basis: owner decisions D5/D6 (7 Dec 2026) and the 7 Dec "continue execution" instruction: nominate one technical migration owner and an independent reviewer, and record their responsibilities before any hosted change. CLAUDE.md principle 11 (single stream owner for migrations) applies.

## 0. Accountability record (to be completed by Anton Hill)

| Role | Named person | Status |
|---|---|---|
| Accountable Spark migration engineer | **[NAME: TO BE NAMED BY ANTON HILL]** | Not yet named |
| Independent reviewer (must not be the engineer or author) | **[NAME: TO BE NAMED BY ANTON HILL]** | Not yet named |
| Technical executor (interim, not accountable) | Claude builder stream: writes migrations, runs local rehearsals, prepares evidence | Executor only |
| Technical reviewers (interim, advisory) | Claude reviewer agents that did not author the migration under review | Reviewer input only; does not replace the named reviewer |

Who approves what (all by Anton Hill alone, until he delegates in writing):

| Decision | Approver | Evidence they must see first |
|---|---|---|
| Environment targeting (which Supabase project a change may touch) | Anton Hill | Target project ref, confirmation it is a test project, ledger comparison |
| Migration application (any hosted environment) | Anton Hill | Reviewer approval of the exact commit, rehearsal results, backup/restore point |
| Rollback (decision to roll back, and the rollback script to run) | Anton Hill | Tested rollback script, impact statement |
| Verification sign-off (post-apply checks passed) | Anton Hill | Post-apply check output, API-log check where relevant |
Neither the engineer nor the reviewer may approve targeting, application or rollback. No hosted migration happens without Anton Hill's explicit approval for that specific change.

## 1. Interim nominations (superseded by section 0 once names are given)

| Role | Nominee | Standing |
|---|---|---|
| Technical executor (interim) | The Claude builder stream working on `feature/newquip-builder-catalogue` (the stream that wrote 0135-0139) | Executor only until Anton names the engineer |
| Independent reviewer (interim, advisory) | A separate reviewer session/agent that did not author the migration under review; for the 0134 revoke it is the reviewer that already approved it | Executor only until Anton names the engineer |
| Human approver for every hosted change | Anton Hill | Fixed by the owner's rules: no hosted migration without his explicit approval |

Rule: the migration owner and the reviewer for a given migration must be different parties. Neither may approve a hosted change; only the human approver may.
If Anton prefers a named human engineer as technical owner, this record is replaced by that name; the responsibilities below stay the same.

## 2. Technical migration owner: responsibilities
1. Numbering and ordering. Allocate every Phase 1A migration number. Current state: 0134 = revoke anon EXECUTE (security branch); 0135-0139 = builder catalogue, rules, templates, rev counter and separation-of-duties guards; 0131-0133 stay reserved for the e-sign stream (0132 signup race). Next free builder number is 0140. No other workstream applies or numbers schema changes.
2. Schema compatibility with main and the RC base, and with the e-sign stream's reservation. Re-check numbering before every push.
3. Clean bootstrap. Replay the full migration history (excluding only 0095, the other-customer seed) on the rehearsal harness, plus the builder `db-test.mjs` and `full-history-check.mjs`, after every migration change.
4. Rollback and recovery. Every migration has a tested rollback or a documented reason it is forward-only, and a recovery path.
5. Environment targeting. State the exact target project reference for any run; never run against production.
6. Migration ledger verification. Compare the target's applied-migration list with the committed source before and after; record differences.
7. Evidence for the reviewer: the commands run, results, the rollback test, and the ledger comparison.

## 3. Independent reviewer: responsibilities and required evidence
Responsibilities: review the actual commit to be applied (not a summary); try to defeat the guards (triggers, grants, RLS, immutability); confirm the migration is idempotent where required and the rollback restores the prior state; confirm no data loss and no widened access; confirm numbering is clear of other streams; re-review on the revised commit after any fix, since earlier approval does not carry over.
Evidence required before approval: commit SHA reviewed; db-test and full-history results; privilege/ACL output where grants change; list of findings ranked; explicit APPROVE or CHANGES REQUIRED. Approval is conditional on the hosted-change checklist below.
Past reviews on record: 0134 APPROVE (conditional on test-environment validation); B1/B2 APPROVE at 66e6092e; B3/B6 CHANGES REQUIRED at 4ae1159c, then APPROVE at 4cc32313 with two low-severity follow-ups (SoD trigger insert bypass, non-atomic reference re-resolution).

## 4. Hosted-change checklist (all must be ticked before any hosted migration)
- [ ] Anton Hill has confirmed the owner and reviewer named above, in writing.
- [ ] Target is a TEST project, never production; project ref verified against the approved list (test ref recorded here: TBD).
- [ ] Applied-migration ledger of the target compared with committed source; differences explained.
- [ ] Rollback plan written and rehearsed locally; backup or restore point taken on the target.
- [ ] Independent reviewer approved the exact commit being applied.
- [ ] Hosted-equivalent verification script prepared (0134: `scripts/verify-0134/hosted-verification.sql` and API-log check).
- [ ] Applied to the test environment first; post-apply checks run and recorded.
- [ ] Anton Hill gives separate explicit approval for any production application. Not requested now.

## 5. Open items for Anton to confirm
1. Name the accountable Spark migration engineer (section 0).
2. Name the separate independent reviewer (section 0).
3. Approve the cost of the dedicated test Supabase project (about US$10/month, to be confirmed on the creation screen); no hosted work can start before this.
4. Confirm that no production migration of 0134-0139 is requested for December.

## 6. Record for the UAT test-project bootstrap (project `bsjxshhpsvdecwtevrer`, 2026-12-07)

Owner approval (Anton Hill, chat, 7 Dec 2026): "Proceed with preparation of the isolated test database bootstrap for Supabase project `bsjxshhpsvdecwtevrer` only." Approval to execute is conditional on the pre-conditions in `docs/newquip/architecture/uat-bootstrap-plan.md` section 8, after which he approves bootstrapping the "**schema and functions only**" into this isolated project. He excluded "real customer records, production users, Cin7 credentials or storage files" and said "Do not modify the production Supabase project."

| Role for THIS bootstrap | Nominee | Standing |
|---|---|---|
| Technical migration engineer | The Claude builder stream (nominated technical executor) | Executes only the manifest in `scripts/newquip-uat-bootstrap/manifest.json`; human accountability: Anton Hill |
| Independent reviewer | A separate reviewer agent that did NOT author the plan, the manifest or the migrations | Reviews the execution and rollback plan, then the post-flight evidence; advisory, cannot approve |
| Approver: environment targeting, application, rollback, verification sign-off | Anton Hill | Sole approver (section 0 table) |

Scope limits (binding): project `bsjxshhpsvdecwtevrer` only; never `pnzwjqjovxxdikxtfngq` (production); migrations only from the checksummed manifest (135 files, 0095 excluded); no data copied from production; no Cin7 credentials; no storage files; email and Cin7 writes stay disabled.
Named human engineer and reviewer remain to be named by Anton Hill (section 0); this record does not replace that.
