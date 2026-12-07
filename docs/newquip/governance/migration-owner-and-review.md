# NewQuip Phase 1A: migration owner and independent reviewer

Status: NOMINATED, NOT YET CONFIRMED by Anton Hill (2026-12-07). Nothing here authorises a hosted change.
Basis: owner decisions D5/D6 (7 Dec 2026) and the 7 Dec "continue execution" instruction: nominate one technical migration owner and an independent reviewer, and record their responsibilities before any hosted change. CLAUDE.md principle 11 (single stream owner for migrations) applies.

## 1. Nominations

| Role | Nominee | Standing |
|---|---|---|
| Technical migration owner (Phase 1A) | The Claude builder stream working on `feature/newquip-builder-catalogue` (the stream that wrote 0135-0139) | Nominated, to be confirmed by Anton Hill |
| Independent reviewer | A separate reviewer session/agent that did not author the migration under review; for the 0134 revoke it is the reviewer that already approved it | Nominated, to be confirmed by Anton Hill |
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
1. Confirm or replace the technical migration owner nominee.
2. Confirm the independent reviewer arrangement.
3. Approve the cost of the dedicated test Supabase project (about US$10/month, to be confirmed on the creation screen); no hosted work can start before this.
4. Confirm that no production migration of 0134-0139 is requested for December.
