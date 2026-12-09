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

All four apply on a database without 0135 to 0141 and still apply when 0135 to 0141 follow (checked locally in both orders). They are written for 0141's rules: no `anon` or `authenticated` table grants; each function lists its grants.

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

**Deploy order when approved.** (1) Application code, which works without the migrations. (2) 0144 and 0145, then check that new notifications carry a tag. (3) 0146 with the control still OFF. (4) 0147, then separately switch the portal with `NEWQUIP_PORTAL_DB_MODE=rpc` on a preview first. Stored PDFs are read from Storage, so the portal project still holds a storage-capable credential until the issued PDF is made available some other way.
