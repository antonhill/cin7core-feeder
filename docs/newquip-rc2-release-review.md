# NewQuip RC-2: release review

Design and plan only. Nothing here has been executed: no migration, deployment or Cin7 write.

## 1. Integration path

`#333` (RC-2) → `feature/newquip-rc-1-integration` → `#328` → `feature/newquip-rc-base` → `#323` → `main`.

- Merging `#333` deploys nothing. The `newquip-uat` project deploys from its own branch.
- Merging to `main` **deploys Toolbox production**. Treat `#323` as a production release, not as housekeeping.
- `#329` to `#332` are superseded by `#333`. Close them without merging.
- RC-2 adds no migrations. The stack below it contains the NewQuip Builder migrations (0135 to 0140) and 0134, which are not in the production migration history. The Builder screens need them; the quotation flow reads a Builder column only on template-pinned quotations. Decide whether to apply them or keep the Builder unavailable before `#323` merges.
- This branch has automatic Vercel builds switched off in `vercel.json` (`git.deploymentEnabled`). The entry names this branch only and has no effect elsewhere.

## 2. Commercial readiness: effect on existing documents

| Path | Effect of RC-2 |
|---|---|
| Download an issued document | None |
| Customer acceptance link | Readiness is not checked. An expired document can no longer be **accepted** |
| Verify a pending acceptance | Refused only if the customer responded after expiry |
| Existing Project | None |
| Re-send or retry an issued real document | Needs Manager readiness approval, and must not be expired |
| Record an acceptance manually | Refused if the customer's response date is after expiry |
| Budget Quotation preview and send, outside test mode | Needs Manager readiness approval |
| Issue a new real version | Needs Manager readiness approval |

There is no blanket block. Readiness gates producing or sending a customer document, not viewing or accepting one already sent.

### Transition plan (run at each cut-over)

1. Read-only, list the real documents that could still need re-sending:

   ```sql
   select d.quote_ref, d.version, d.content->'quote'->>'validUntil' as valid_until
   from newquip_quote_documents d
   where coalesce(d.content->>'testOnly', 'false') <> 'true'
     and not exists (select 1 from newquip_quotes q where q.id = d.quote_id and q.project_id is not null);
   ```

   It deliberately includes expired and rejected-acceptance cases, because a Manager's extension or a fresh send can revive them.

2. If the list is empty, no action is needed.
3. Otherwise a Manager opens each quotation and approves readiness, before the first re-send. Test or Missing items must be corrected first; that is intended.
4. Rollback: redeploy the previous build. Approvals are additive records that older code ignores.

## 3. Design: save versus Cin7 submit (Toolbox Quotes module)

**Scope.** `src/app/quotes`, not the NewQuip quotation flow. The window already exists on `main`; RC-2 narrows it. For the NewQuip organisation, production submit is controlled by `NEWQUIP_TOOLBOX_QUOTE_WRITES_ENABLED`; check its production value before relying on it being off.

**Remaining window.** A save passes its "still draft" check, the submit then claims and re-reads, and the save then replaces the lines. Cin7 receives the old lines while the app shows the new ones.

**Migration `0142_toolbox_quote_atomic_save_submit`** (one stream owner):

- `quotes.content_version integer not null default 0`.
- `toolbox_quote_save(org, quote, header jsonb, lines jsonb)`: locks the quote row (`for update`), requires `status = 'draft'`, updates the header, replaces the lines and increments `content_version`, in one transaction.
- `toolbox_quote_begin_submit(org, quote, expected_version)`: locks the row, requires the version to match and the status to be submittable, sets `submitting`, and returns the header and lines. The Cin7 payload is built **only** from what it returns.
- Both functions: pinned `search_path`; execute revoked from `public`, `anon` and `authenticated`; granted to `service_role` only.

**Idempotency (unchanged).** One claim per quote and instance, ExternalID `QUOTE-<quote id>`, search before any retry, and no retry until the earlier attempt has settled.

**Reconciliation.** For quotes already submitted, a read-only report compares each Cin7 sale's lines with the stored lines. Differences are reviewed by a person; nothing is rewritten.

**Tests.** Two real database sessions, interleaved at each step, in the existing SQL test job.

**Rollback.** Redeploy the previous application first, then drop the two functions. The column can stay.

## 4. Design: replacing a voided Cin7 Sale or invoice

**Today.** A recorded void is kept with a reason, but one Sale per project and one posting per claim are enforced by the database, so no replacement is possible. A voided invoice still counts as billed.

**Migration `0143_project_cin7_supersede`:**

- Add `generation integer not null default 1`, `superseded_at`, `superseded_by_email` and `superseded_reason` to `project_cin7_sale_links`, `project_cin7_sale_creations` and `project_claim_cin7_postings`.
- Replace `unique (project_id)` (links, creations) and `unique (claim_id)` (postings) with unique indexes `where superseded_at is null`.
- Keep `unique (org_id, cin7_sale_id)`, `unique (org_id, external_id)`, `unique (org_id, memo)` and `unique (org_id, idempotency_key)` as they are: a voided document can never be linked or matched again.
- Immutability triggers allow the superseded columns to be set once, and only on a row that already carries a recorded void.
- Add the same void evidence to `project_cin7_sale_links`: a Sale linked by hand or by recovery has no creation row, so today its void is recorded only in the activity log.
- Change the database rules that look at all rows: the creation-intent guard (0105) must ignore superseded links, or no replacement Sale can be requested; the closure function (0106) must count live rows only; the posting insert guard (0104) must require a live link.

**Idempotency.** Generation 1 keeps today's ExternalID and memo. Generation n ≥ 2 appends `:Rn`, so a search for the new document cannot find the voided one. The key is written before any Cin7 call, as now.

**Rules for superseding.** Manager only, with a reason. A fresh read-back shows VOIDED. No live document carries either reference. The settle period has passed. A Sale can be superseded only after every invoice on it is voided and superseded.

**Code.** Every read of the three tables takes the live row only, including billed totals, profitability and project closure. This needs a call-site inventory and a test per total.

**Reconciliation.** Superseded rows stay visible as history with their Cin7 numbers.

**Rollback.** Before the first supersede: redeploy and restore the old constraints. After it: redeploy with the action hidden and **keep** the schema, because restoring the constraints would require deleting history. Older code must not run against superseded rows, so roll forward.

## 5. Controlled live Cin7 acceptance plan (not executed)

**What is already shown.** Sale creation and draft invoice posting were run and reconciled on the NewQuip UAT organisation on 26 and 27 November 2026, on pre-RC-2 code. RC-2 changed the posting and recovery code, and void handling has never run live.

**Where.** The writers only work on a Preview, or the dedicated `newquip-uat` deployment, wired to the main Supabase project. The January test database cannot write, by design. So: deploy the exact RC-2 commit to `newquip-uat`. Never to January UAT.

**Approvals needed first**

1. The deployment to `newquip-uat`, and the build to restore afterwards.
2. Written confirmation that the connected Cin7 company is a test company. If it is not, stop: a real company needs a separate plan.
3. The writes flag for the test window only.

**Disposable records** (all prefixed `ZZ-RC2`): one customer; one quotation taken through to a Project; one claim on the first stage. Before starting, record the stock figures for every SKU on the Sale, and confirm that no accounting export picks up draft documents.

The in-app pre-flight checklist cannot be used here: on a production-type deployment it reads nothing from Cin7 and fails.

**Steps and expected effects**

| # | Step | Expected in Cin7 | Financial effect |
|---|---|---|---|
| 1 | By hand, read-only: confirm the customer, location, tax rule, revenue account and SKUs exist, and no Sale carries the ExternalID | Nothing | None |
| 2 | Create the Sale | One Advanced Sale, order **AUTHORISED**, total equal to the Project contract, ExternalID `NEWQUIP-PROJECTS-SALE:<project ref>` | No ledger entry. Stock may be allocated or back-ordered |
| 3 | Press create again; repeat from a second browser | Still one Sale | None |
| 4 | Post the claim | One invoice, **DRAFT**, memo `NEWQUIP-PROJECTS:<project ref>:<claim>`, amount equal to the claim plus VAT | None while draft |
| 5 | Press post again; repeat from a second browser | Still one invoice with that memo | None |
| 6 | Reconcile in the app | App shows the same numbers and amounts | None |

Do not authorise the invoice, record a payment or ship anything.

**Reversal** (by a person, in Cin7)

1. Void the draft invoice. In the app, a Manager records it as voided with a reason.
2. Void the Sale. Record it the same way.
3. Check that stock figures match the starting record, searches by ExternalID and memo show only voided documents, and no accounting export happened.
4. Switch the writes flag off and restore the previous deployment.

Expected afterwards: the app states that it cannot replace the voided documents (section 4). The test Project remains as a record.

**Stop at once if** a second document appears, any amount differs, a status is other than stated, or the app reports an uncertain outcome that its recovery check cannot settle.

**Not covered live:** an ambiguous network failure cannot be forced safely, so it stays covered by automated tests only.

## 6. Hardening cycle (`feature/newquip-hardening`): what changed, switches and deploy order

Nothing in this section is applied, deployed or enabled anywhere. Every new database object below is in the repository only.

**Application changes (no migration needed)**

| Change | Effect |
|---|---|
| Verification independence | A person who created, handed off, sent, issued the response link for or recorded an acceptance cannot verify it. Rejecting stays allowed. A staff acceptance still waiting for its evidence file blocks verifying a competing emailed acceptance. |
| Direct approval paths | When the approvals engine is off, claim, variation and quotation approval refuse the preparer. The engine's own audited override is unchanged. |
| Invoice posting | Requires the single active instance and the linked Sale instance to be the pinned one. |
| Test email | The UAT test-PDF email goes through the shared email policy. |

**Migrations (numbering: 0142 and 0143 stay reserved for the designs in sections 3 and 4)**

| Migration | Purpose | Depends on | Notes |
|---|---|---|---|
| 0144 | Serialises claim approval per project (advisory lock inside the existing guard). | 0101, 0103 | Replays the 0103 function plus one statement; a test fails if they drift. Two-session race script: `supabase/tests/claim-approval-race.sh`. |
| 0145 | `origin_env` on the notification and send outboxes; write-once; `approval_enqueue` stores it. | 0110 (0117 for sends) | Nullable. Existing rows stay untagged. The application works before and after it. |
| 0146 | Single-use Manager confirmations for Production Cin7 writes. | organisations | Service role only. |
| 0147 | Three token-verified functions for the public portal. The recording function re-checks the quotation state, revision, baseline, current document, validity, existing acceptances and contact details itself, and builds recipients (staff on the quotation), notification kind, audit entry and tag in SQL. | 0117, 0110, 0145 | The portal uses them only with `NEWQUIP_PORTAL_DB_MODE=rpc`. |
| 0148 | A write-once database copy of each issued PDF and `portal_link_pdf` (secret-verified, bound to the link's own document, checked against the quotation's state, revision and baseline), so the rpc portal needs no Storage credential. | 0147, 0141 | `service_role` may insert and select only. Older documents need the owner-approved backfill. |

All five apply on a database without 0135 to 0141 and still apply when 0135 to 0141 follow (checked locally in both orders). They are written for 0141's rules: no `anon` or `authenticated` table grants; each function lists its grants.

**Switches (all default OFF or unchanged; none is set anywhere)**

| Variable | Meaning |
|---|---|
| `NEWQUIP_PRODUCTION_CIN7_WRITES_ENABLED` | Exactly `true`: the Production Cin7 write control may permit a write. Separate from the Preview/UAT switch and from the Toolbox quote switch. |
| `NEWQUIP_PRODUCTION_CIN7_WRITE_ALLOWLIST` | Server-only list of `orgId:instanceId:cin7AccountId`. Empty or any malformed entry denies everything. |
| `NEWQUIP_PORTAL_DB_MODE` | Exactly `rpc` selects the scoped portal functions; anything else keeps the service-role path. |

**Production Cin7 write control.** In an unrestricted Production, a write for the NewQuip organisation or instance is refused by the Cin7 gateway unless the request holds a permit. A permit is issued only when the separate switch is on, the exact allowlist entry exists, the credential's Cin7 company is the approved one, the organisation has exactly one active instance, and a different Manager's single-use confirmation of that exact write (bound to organisation, instance, action and a hash of the payload, valid ten minutes) is spent. The audit entry is written before anything is sent. This also means the Toolbox quote switch cannot open Production by itself. Not built: the Manager confirmation screen and the wiring for Sale creation and invoice posting (they never run in Production today).

**Data step needing owner approval (not run).** After 0145, queued emails from before the migration have no tag and an unrestricted Production will not send them, and no environment changes their status (they stay PENDING). Decide whether to leave them, or to mark specific rows. Counting them first is read-only:

```sql
select channel, status, count(*) from approval_notifications where origin_env is null group by 1, 2 order by 1, 2;
select status, count(*) from newquip_quote_sends where origin_env is null group by 1 order by 1;
```

**Deploy order when approved.** See `docs/newquip-rc3-migration-rehearsal.md` (production-shaped rehearsal, rollback script, order rule) and `docs/newquip-rc3-pdf-backfill-plan.md`. In short: migrations 0144 to 0148 in numeric order on top of production's current state (0141 already applied; 0134 to 0140 still pending), then the application, then nothing else: every switch stays as it is. `NEWQUIP_PORTAL_DB_MODE=rpc` is a separate later decision after the PDF backfill and a preview test.

### 6.1 Completion of the release blockers (same branch)

| Blocker | What was done | Still open |
|---|---|---|
| Rep isolation | One policy (`src/lib/newquip-quotes/quote-access.ts`): a Manager (or organisation admin) sees every quotation; an Estimator sees quotations that have reached estimating plus their own; a Rep sees quotations they created or handed off. Enforced on the server in every quotation action (a source test fails if a new action takes a quotation id without the check), the six quotation download/preview/upload routes, the quotation list, the dashboard, every report, and the approvals queue, detail, history, submit, decide and reassign. A refusal reads exactly like "not found". No migration. | Projects, claims and variations are not Rep-scoped (Project creation is Manager-only). Reassigning a quotation to another Rep is not built: a Manager acts on it. Existing quotations with no recorded creator are visible to Managers only. |
| Portal Storage credential | Migration 0148 stores a write-once database copy of each issued PDF and adds `portal_link_pdf` (secret-verified, bound to the link's own document, checked against the quotation's state, revision and baseline). In rpc mode the portal never creates a service-role client. | Documents issued before 0148 have no copy until an owner-approved `backfillDocumentPdfCopies` run (it verifies each file against its issued SHA-256). Until then the portal in rpc mode says the PDF is unavailable. The key can be removed from the portal project only after the backfill and a preview test. |
| 0147 recipients, content, superseded quotations | Reviewed independently; two blocking findings fixed (recipients and content were caller-controlled; superseded quotations were not refused). Re-review requested after the fix; see the release report. | |
| Manager confirmation screen | Settings, Production write confirmations (Manager, two-factor, never Demo Mode). Shows the exact quotation, refuses unless the Production control would otherwise permit the write, issues a single-use ten-minute code bound to the reviewed content. The submitter pastes the code into Quotes; a different person must submit. Confirm and submit hash the same canonical payload. | Only Toolbox quotation submits are wired. Sale creation and invoice posting for Projects are protected by the Cin7 gateway guard but have no confirmation flow, and never run in Production today. |
| `NEWQUIP_TOOLBOX_QUOTE_WRITES_ENABLED` | See 6.2. | Value unreadable. |
| Independent approval restriction | See 6.3. | Owner confirmation. |
| Untagged queued emails | Left exactly as they are: nothing marks, releases, suppresses or re-queues them. An unrestricted Production does not send them; Preview and UAT now also leave other environments' rows untouched. | Owner decides later. |

**Order matters.** 0141 revokes `anon` EXECUTE on every function present when it runs, so applying 0141 after 0147 or 0148 would silently disable the portal functions (they fail closed). Production already has 0141 and lacks 0134 to 0140; that exact shape was rehearsed (`docs/newquip-rc3-migration-rehearsal.md`).

### 6.2 `NEWQUIP_TOOLBOX_QUOTE_WRITES_ENABLED` (inspected, not changed)

Read-only inspection with the Vercel CLI (metadata only, no value requested, nothing pulled):

| Project | Environment | Entry |
|---|---|---|
| cin7core-feeder | Production | exists; type "Secret" (Vercel sensitive: the value is write-only and is never returned by the API, the CLI or the dashboard); last set about 12 days before this check |
| cin7core-feeder | Preview, Development | not present |

So the setting exists but its value cannot be read by anyone, including the owner. **Treat it as unknown.** The only ways to learn it are a controlled read-only observation (not possible without attempting a write, which is not allowed) or to overwrite it, which is a production change that needs your approval. The Production write control in this branch makes the question moot once deployed: the Cin7 gateway refuses every NewQuip write in an unrestricted Production unless the separate switch, allowlist, company check and a different Manager's confirmation all hold, whatever this variable says. Until that deployment, a `true` value could allow Toolbox quotation submits to reach Cin7. If you want certainty before then, the safe change is to set it to `false` (your decision; not done).

### 6.3 The independent-approval restriction

Scope, from the code: the verification rule (nobody who created, handed off, sent, issued a link for or recorded an acceptance may verify it) is in the NewQuip quotation module, which no other customer uses. The "preparer cannot approve" rule on the direct (non-engine) paths applies to NewQuip quotations and variations (NewQuip-only actions) and, after this change, to claims only for NewQuip organisations; every other organisation keeps its previous behaviour. The direct paths run only when the approvals engine is off or its migration is missing; with the engine on, the engine's own rules apply as before, including its audited override.

One-person organisations: with the engine on, a single person can still approve with the engine's audited override. With the engine off, the direct path has no override, so a one-person NewQuip organisation cannot approve its own claim, variation or quotation. A one-person organisation can never verify its own customer acceptance (no override exists). That is deliberate for a commercial control, but it is **your decision to confirm**: the alternative is an audited override for verification, reason recorded, Manager only.

### 6.4 RC-3 integration gate (what was verified, and exact limitations)

Added in this gate: the review's should-fix items on 0147/0148 and the dashboard approvals count; the SQL tests for 0145, 0146 and 0147/0148 are now transactional CI tests (order-independent, proven by five orderings and a before/after schema fingerprint); a production-shaped migration rehearsal with a tested rollback script (`docs/newquip-rc3-migration-rehearsal.md`); a dry-run-first, count-guarded PDF backfill script and plan (`docs/newquip-rc3-pdf-backfill-plan.md`); claim separation scoped to NewQuip organisations; a test of the one-person-organisation consequences.

Controls confirmed OFF (nothing was changed): the Production Cin7 write switch and allowlist are unset (code default: every NewQuip write refused in an unrestricted Production, tests `production-write-control` and `write-confirmation`); `NEWQUIP_PRODUCTION_EMAIL_ENABLED` is unset, so Production sends no application email; `NEWQUIP_PORTAL_DB_MODE` is unset in the portal project, so the portal uses the existing service path and no migration or function is in use; `NEWQUIP_TOOLBOX_QUOTE_WRITES_ENABLED` exists as a write-only value and stays UNKNOWN (section 6.2). The queued-email rows that pre-date 0145 are not touched by any code or migration (the rehearsal carried one through rollback and roll-forward unchanged).

**Exact limitations that remain.**
* Rep isolation is quotation-scoped. Projects, claims and variations are not Rep-scoped, there is no reassignment feature, and quotations with no recorded creator are visible to Managers only.
* The Manager confirmation screen covers Toolbox quotation submits only. Sale creation and invoice posting for Projects are protected by the gateway guard but have no confirmation flow, and do not run in Production.
* rpc portal mode removes the Storage credential only after the PDF backfill; until then rpc mode shows "PDF unavailable" for older documents. The key stays in the portal project until a separate approval.
* `claim-approval-race.sh` and the two-session race it proves are not in CI.
* The one-person-organisation consequence (sections 6.3) needs the owner's confirmation.
* Migrations 0134 to 0140 (builder) are not part of this PR and are still pending in production; 0144 to 0148 were rehearsed on top of them.
