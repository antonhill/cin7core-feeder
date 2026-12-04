# E-sign live sandbox acceptance procedure (G3 / PR9)

Status: **prepared, not run.** Synthetic data only: Spark Demo, DocuSeal **Test mode**, recipient
`testing@sparkconsulting.co.za`, the Spark-owned synthetic template (design record §16.6) and the
SBX quotes (§16.7). No production database, no customer data, no production deployment. Each step
records evidence (timestamps, request ids, state transitions, HTTP status codes). Evidence never
contains a token, bypass, API key, signing URL or PDF bytes.

## Environment (existing and isolated; PR9 creates nothing new)

| Part | Where |
|---|---|
| Toolbox (designated Preview) | `https://cin7core-feeder-git-feature-esign-sandbox-live-spark18.vercel.app` (Vercel-protected; branch `feature/esign-sandbox-live`, at the approved PR8 head `d63aaed5` via `632d29c3`) |
| Database | Supabase branch `esign-sandbox-live` (`amnfolaqejwbclhuuxgw`), isolated, 0131 applied, empty |
| Signing app | Vercel project `esign-signing-app-sandbox`, Preview `https://esign-signing-app-sandbox-e6ovz6me1-spark18.vercel.app` (= `ESIGN_SIGNING_APP_ORIGIN`) |
| Webhook relay | Vercel project `esign-webhook-relay-sandbox`, Preview `https://esign-webhook-relay-sandbox-okox019pm-spark18.vercel.app/api/docuseal` |
| UI | `/esign` (request list), `/esign/requests/<id>` (status, documents, cancel, check status), `/esign/send` (send, Reconcile now) |
| Production safety | On both sandbox projects: a firewall rule denies **all** production traffic (403), builds refuse any target but Preview, and production domain auto-assignment is off (design record §16.10) |

## Phases

- **Phase A: first complete signature.** One organisation (org A), one synthetic quote, only the
  settings this signature needs. Steps A0, A1, A3, A4, A5 and A6. Toolbox's send flow itself
  refuses any quote that fails the quote contract, PDF hygiene or the printed-PDF match (there is
  no override), so the separate five-quote G1 run is not needed before Phase A.
- **Phase B: full acceptance.** Org B, the remaining SBX quotes and G1 coverage, then A2 and A7 to
  A13.

## Owner actions, Phase A (status 2026-12-04)

**Done (engineering):**
- **Preview login and organisation.** The owner's login (usual email) and organisation `Spark Demo` exist on the isolated branch database; signup was verified end to end.
  - Signup fixes, also needed in production: PR #316. Duplicate-organisation race: #317.
  - Branch auth email: Resend SMTP with sender `testing@ops.sparkconsulting.co.za`, using the owner's key.
- **Organisation set to `active` and opted in to e-sign,** on the branch only.
- **Quote:** Spark Demo `SO-00406`, an existing AUTHORISED quote for the test customer `ABC Customer Test`.
  - Engineering produced a print with a fictitious letterhead (§16.6 values). The Cin7 template prints carry real third-party company letterheads, so they are not used.
  - Toolbox's own code checked it offline against the live Cin7 data: quote validation 18/18 PASS, PDF hygiene PASS, printed-PDF match 15/15 PASS.
  - It is uploaded on the send screen with a recorded reason. Recipient: `testing@sparkconsulting.co.za`, manual and allow-listed.
- **Day-of setup command:** `esign-sandbox-setup.mjs`.
  - `--check`: all prerequisites PASS.
  - Fake credentials: stops at the first provider check, changes nothing.
  - Store-and-verify path: proven with a throwaway variable.

**Owner, on the day (the only remaining steps):**
1. **Two-factor on the Preview.** Sign in, then follow **Settings → Security → Set up two-factor authentication**. Toolbox requires two-factor for every owner of an active (write-enabled) organisation, and e-sign sending requires an active organisation. This is an existing security control, not bypassed.
2. **DocuSeal console, Test mode:**
   - **Settings → API**: copy the Test API key.
   - **Settings → Webhooks**: URL = the relay URL above; enable the form completed, viewed, started and declined events; copy the signing secret.
   - Signer emails **off**.
3. **One command:** `node <scratchpad>/provision/esign-sandbox-setup.mjs`. It:
   - checks prerequisites;
   - checks each credential with its provider before storing anything (Cin7 must be "Spark Demo Company"; DocuSeal must be on docuseal.com; Resend key must be real);
   - stores the values as branch-only sensitive variables and verifies each one from Vercel's metadata;
   - prints only masked values.

   It asks for the Spark Demo Account ID and Application Key, the DocuSeal key and webhook secret, the Resend key, and a typed `YES` attestation. It is safe to rerun.
4. **Final business acceptance** of the evidence pack.

**Engineering after step 3:**
1. Insert the instance; redeploy; run A0.
2. Send `SO-00406` with the sandbox print.
3. Sign as the authorised test signer (`testing@sparkconsulting.co.za`).
4. Verify the webhook, `accepted`, the signed PDF, the audit log, the private downloads and the hashes.
5. Confirm the intended Cin7 outcome: **no Cin7 write**. The quote stays as it was (decision 13: acceptance is recorded in Toolbox only).

## Owner actions, Phase B

1. **Org B (isolation test only).** Engineering provisions a second organisation and member on the
   branch database; you sign in once as that member in a private window. Org B is never opted in.
2. **Remaining quotes.** Create SBX quotes so that, with the Phase A quote, there are five. Between
   them they cover a line discount, an additional charge and a zero-rated (No VAT) line. Attach
   each printed PDF. Send engineering the SO numbers.
3. **G1 run.** Run the read-only contract check (`scripts/esign-cin7-contract-check.ts`) with
   hidden credential input, as engineering will specify at that point.
4. **On hand** for the steps that need your sign-in: A2 (duplicate send), A7 (cancellation) and the
   org B session in A10.

Engineering does everything else on the branch only: the P6 SQL, `ESIGN_SANDBOX_CIN7_INSTANCE_ID`,
redeploys, A0 to A13 and the evidence pack.

## Preconditions (engineering view)

| # | Item | Owner of the step |
|---|---|---|
| P1 | DocuSeal Test API key and webhook secret on the designated Preview (Phase A steps 2–3, one setup command) | Owner, on the day |
| P2 | DocuSeal webhook URL set to the relay; O13 settings (Phase A steps 2–3, one setup command) | Owner, on the day |
| P3 | `ESIGN_SANDBOX_ATTESTATION`, dated, in the owner's own words (O1); never invented | Owner, on the day |
| P4 | `RESEND_API_KEY` and `RESEND_FROM_EMAIL` (Phase A steps 2–3, one setup command) | Owner, on the day |
| P5 | Owner sign-up on the Preview (org `Spark Demo`, no two-factor needed); org B for Phase B | Owner (one email code) |
| P6 | Branch-only SQL: org A `subscription_status = active` and `esign_org_settings.enabled = true`; org B present and not opted in | Engineering, after P5 |
| P7 | Spark Demo instance inserted on the branch DB from the setup command; `ESIGN_SANDBOX_CIN7_INSTANCE_ID` set; redeploy | Engineering |
| P8 | Phase A: template and one quote (send flow enforces contract, hygiene and match). Phase B: five SBX quotes; G1 gives `RESULT: PASS` | Owner, then engineering |
| P9 | PR8 (#314) approved for sandbox testing; merged into the integration branch only (`632d29c3`), PR stays unmerged | Done |

## Sequence

| # | Step | Expected | Evidence |
|---|---|---|---|
| A0 | Infrastructure re-check | Toolbox Preview: 302 to Vercel login on every path without a bypass. Relay: GET → 405; unsigned or stale → 401 at the relay; a forged fresh signature → **401 from Toolbox's HMAC check** (now configured). Production URLs of both sandbox projects → 403. Signing-app headers: nonce CSP, no cookies. `cin7toolbox.com` unchanged | Status codes |
| A1 | Send the Phase A quote (uploaded Cin7 print with reason; manual recipient `testing@sparkconsulting.co.za`) | `sent`; exactly **one** email, to the allow-listed address, with a signing-app link; **no** DocuSeal email. `/esign` lists it as *Sent* with a TEST badge | Request row, email headers, page |
| A2 | Duplicate prevention and throttle | Sending the Phase A quote again is refused ("active request"). Two concurrent sends for SBX-1 give one request and one envelope. More than 5 sends by one user in 15 minutes gives "Too many requests" | Rows, DocuSeal submissions by `external_id` |
| A3 | Open the link | Branded page; the embed loads. Record every origin the embed loads (**O7**) and tighten the CSP to exactly that set. A reload within 60 s makes no extra Cin7 call | Browser network log, resolve logs |
| A4 | Email OTP | A wrong code is rejected (**O5**); the correct code unlocks the form | Screenshots, DocuSeal audit |
| A5 | Sign | The webhook goes through the relay; the request moves `completed_pending_recheck` → **`accepted`**. `esign_documents` holds `signed_pdf` and `audit_log`; `evidence_retain_until` is about +30 days; the webhook event is `done`. The detail page shows *Accepted*, both documents and "signature valid". **O14**: note whether DocuSeal retries carry a fresh signature (force one 503 by toggling `ESIGN_ENABLED`) | Rows, storage listing, page |
| A6 | Private downloads | An org A member downloads `signed_pdf` and `audit_log` from `/esign/requests/<id>/documents/…` as attachments, and each file's SHA-256 equals `esign_documents.sha256`. Bodiless 404 for org B's session on org A's id and for a wrong kind; signed out goes to login. The object's public bucket URL fails. More than 60 downloads in 10 minutes gives 429 | Status codes, hashes |
| A7 | Cancellation | Send SBX-1. On `/esign/requests/<id>`, tick the confirmation and choose **Cancel request**: the request shows *Cancelled*, the envelope is archived at DocuSeal, the link shows "not available" and the tokens are revoked. A repeat cancel says "already cancelled". Cancelling a `create_unconfirmed` request is refused. **Residual (PR8 review):** a signature in the instant between Toolbox's final read and the archive call would be archived at DocuSeal; record whether an archived, completed DocuSeal submission's evidence can still be downloaded | Rows, DocuSeal status, page |
| A8 | Expiry | Send SBX-2 with `ESIGN_REQUEST_TTL_DAYS=1`. More than 15 minutes after expiry, run Reconcile now: `expired` with no provider read, the envelope archived, the link "not available" | Rows, poller counts |
| A9 | Quote changed | Send SBX-3, then edit it in Spark Demo. Opening the link shows "quotation has changed"; the request is `superseded` and the envelope archived. A Cin7 outage never supersedes ("try again") | Rows, page text |
| A10 | Cross-org isolation | Org B: `/esign`, `/esign/send` and `/esign/requests/<A's id>` → 404; every action → the neutral "not available". Org B's session reads no org A rows (RLS, SQL as org B) and no storage object. Org A's token resolves only org A's request | Status codes, SQL as the org B user |
| A11 | Reconciliation | Simulate an ambiguous create to get `create_unconfirmed`. **Check status** on the detail page, or Reconcile now, adopts the envelope (one email). At least 3 empty lookups over at least 30 minutes give `send_failed`; the sweep archives any late envelope | Lookups, poller counts |
| A12 | Webhook security | A duplicate delivery gets 200 and is not reprocessed. A forged or replayed delivery gets 401. An unknown submission is recorded as `ignored` | Event rows |
| A13 | Teardown | Delete the relay project and its Toolbox bypass. Revoke the signing-app bypass and rotate the HMAC key. Remove the integration-branch variables, including the DocuSeal and Resend values. Delete the Supabase branch after the evidence is captured | Listings showing the removals |

**Pass:** every step meets its expectation. **Never acceptable:**
- an `accepted` request without all five §6 conditions;
- any change to a terminal request other than the late flag;
- an email to an address that is not on the allow-list;
- a secret in any log, URL, email or evidence pack;
- any response from a sandbox project's production deployment other than 403.

## Production-release requirements (not sandbox blockers)

- **#309:** the dependency audit fails on `main` (cross-spawn via eslint; Next advisory).
- **#315:** cancellation archive race. A7 records whether evidence of an archived, completed
  DocuSeal submission is still downloadable; if it is not, a mitigation is required before
  production.

## Phase A result (2026-12-04): PASS

Request `472cdb1b-f116-4a66-baee-44e57be97bb5`: Spark Demo `SO-00406`, Test mode, sandbox Preview `feature/esign-sandbox-live`.

| Step | Result | Evidence |
|---|---|---|
| A0 | PASS | Production URLs of both sandbox projects return 403. Relay: GET 405, unsigned POST 401. A forged signature reached Toolbox and was refused (Toolbox log `webhook_rejected signature_mismatch`, 401). Toolbox Preview without bypass: 302 |
| A1 | PASS | `sent` at 16:13:35; envelope created; 1 token; original PDF stored, SHA-256 equal to the uploaded file. Exactly one email, from Toolbox (Resend) to the allow-listed address with a signing-app link; no DocuSeal invitation |
| A3 | PASS after fix | Branded page and embed. **O7:** page images come from `https://docuseal.s3.amazonaws.com`, which the CSP blocked (blank pages). Fixed in PR5 `e1775349` (img-src only). Signing app redeployed as a Preview (`…3zm6ybpon…`) |
| A4 | PASS | Wrong code: "Invalid code" (O5). The DocuSeal Test-mode code unlocked the form |
| A5 | PASS | Signed by the owner (confirmed). Webhooks: `form.viewed` ×2, `form.started`, `form.completed`, all `done`. `viewed → completed_pending_recheck → accepted` at 16:16:13. `signed_pdf` (signature valid) and `audit_log` stored. Retention until 2027-01-03. No review notes, no late flag |
| A6 | PASS (org A part) | All three documents: 200, attachment, `-TEST` filename, `no-store`, `nosniff`, CSP sandbox, SHA-256 equal to `esign_documents`. Another request's id, an unknown kind or a malformed id: empty 404. Bucket private, no policies |
| Cin7 outcome | PASS | `SO-00406` unchanged: ESTIMATED, quote AUTHORISED, no order, last modified 2025-10-08 (decision 13: no Cin7 write) |

**Defects found and fixed during the run:**
1. PDF hygiene `PARSE_ERROR` on Vercel. pdf.js's font folder was located via `pdfjs-dist/package.json`, which the deployment bundle omitted. Fixed in PR8 (`outputFileTracingIncludes` plus a plain app-root path).
2. O7 CSP, above.

**Left for Phase B:** org B cross-org checks, the download throttle, A2 and A7 to A13, and G1 coverage.

## Phase B results (2026-12-04)

Same isolated environment. Sandbox branch code at `4d844416` after propagating the fixes below.

| Step | Result | Evidence |
|---|---|---|
| O7 page images | PASS | SO-00208 opened on the redeployed signing app (`…3zm6ybpon…`): the document pages render (letterhead, line, subtotal, VAT, total) |
| A2 duplicate | PASS | Second send of SO-00208 while active: "This sale already has an active signing request" |
| A2 send throttle | PASS | 6th send by one user in the 15-minute window: "Too many requests for this organisation"; the server log has no send record for it (refused before any work) |
| A6 download throttle | PASS | Past 60 downloads in 10 minutes: 429 |
| A7 cancellation | PASS | Required confirmation tick enforced. Cancel: "Cancelled. The signing link no longer works." (provider archive confirmed); `archived`; tokens 1/1 revoked; link "not available"; no cancel control afterwards. `create_unconfirmed` requests offer no cancel, only Check status. Residual race (#315): not testable without direct provider API access |
| A8 expiry | PASS (simulated clock) | SO-00310: timestamps moved back on the sandbox DB inside one guarded transaction. "Reconcile now": "1 expired"; state `expired`; link "not available" |
| A9 quote changed | PASS (simulated change) | SO-00130: stored commercial hash altered inside one guarded transaction (a plain UPDATE is refused: "immutable column changed"). Link: "This quotation has changed"; state `superseded` |
| A10 database isolation | PASS | As a signed-in user of another org: 0 requests, 0 documents, 0 storage objects; tokens and webhook events not granted. Anonymous: no grant. Owner control: 5 requests. No end user can read storage directly. **HTTP, as org B (`E-sign Isolation B`, signed up as `testing@…`, not opted in):** `/esign`, `/esign/send`, A's request page: 404 with no A data; A's signed PDF and audit log: empty 404. Signed out: downloads redirect to sign-in |
| A11 adopt | PASS (simulated lost response) | SO-00160 reverted to `create_unconfirmed` without envelope. Check status: lookup `one:1`, envelope adopted, `sent`. (A second email went out because the injection followed a real send; in a genuine lost response it is the only email) |
| A11 send_failed | PASS | Injected `create_unconfirmed` request whose create never reached DocuSeal. Lookup times are set by the database clock (backdated values are ignored). Per-request Check status only adopts; after 5 real empty lookups spanning 31 minutes, "Reconcile now" reported "1 marked send failed" and the state is `send_failed` |
| A12 webhooks | PASS (partial) | A forged signature via the relay gets 401 from Toolbox. Every DocuSeal event stored once, 1 attempt, `done`; unique (provider, dedup_key). A live duplicate and an unknown submission cannot be produced without the webhook secret; covered by automated tests |
| G1 coverage | PARTIAL | Existing Spark Demo quotes: 6 valid (SO-00130, 00160, 00208, 00250, 00310, 00406); additional charge (SO-00310); live sends of numeric-SKU quotes. **No existing quote has a line discount or a zero-VAT line** (also none in the earlier 300-sale scan); covered by synthetic matcher tests only |

**Fixes from Phase B:**
1. **Numeric-SKU matcher gap.** SO-00130 (SKU `2222`) and SO-00310 (`11112233`) were refused (`line_rows_in_pdf`).
   - Fixed in PR2 `b554abf4`, then tightened after independent review in the next PR2 commit: the SKU cell is accepted once per row, only under SKU / Code / Item / Product / Description headings.
   - The reviewer's counter-examples are refusal tests.
2. **PDF font path and O7 CSP** moved to their origin branches (PR2, PR5) and merged up the stack 02 → 04 → 05 → 06 → 07 → 08 → sandbox.

**Cin7 outcome, Phase B:** no authorised Spark Demo quote was modified on 2026-12-04 (Cin7 sale list filtered by update date), so there were no Cin7 writes.

**Automated suites at PR8 head:**
- app: 5680 passed;
- signing app: 63 passed;
- relay: 23 passed;
- type-check clean.

CI on #307 and #310–#314 passes except the known dependency scan (#309).

## Release-readiness work (2026-12-04, evening)

Owner instruction: Phase B accepted as a controlled sandbox test; complete the production-release
requirements; no merge, no production change, no NewQuip.

### #315 cancellation race: resolved

DocuSeal behaviour, from its source (`docusealco/docuseal` master `50e7ff7`, 2026-11-30):
- archive (`DELETE /submissions/{id}`) only sets `archived_at` (`api/submissions_controller.rb:126-133`); documents, audit trail and submitters are kept; `permanently=true` destroys and is never sent by Toolbox;
- `GET /submissions/{id}` and `/documents` are not archive-scoped (`lib/ability.rb:14-15`) and return fresh document URLs;
- a signer cannot complete an archived submission through the form (`submit_form_controller.rb:63-64`); `PUT /submitters` could, and Toolbox's client allow-list never calls it;
- completion webhooks are not suppressed by archive (`process_submitter_completion_job.rb`).

Fail-safe strategy (signed evidence is never lost, a late signature is never accepted):
1. PR6 `1c01e85c`: a completion for a terminal request is flagged late and its signed PDF and audit log are copied into the private bucket (insert-only rows, retention hold). Fetch/store failures retry.
2. PR8 `49510636`, `53b89ffd`: one envelope read after every cancel archive, including repeat cancels.
3. PR7 `7a23b865`: one read after the poller's expiry archive, and a late sweep over archived, superseded and expired requests (7 days) with no signed evidence, which also covers the supersede archive.
4. PR3 `c08e1e14`: held evidence files can be neither removed nor replaced in the bucket.

### A12 webhooks: PASS (live)

| Case | Result | Evidence |
|---|---|---|
| Live duplicate | PASS | DocuSeal "Resend" of the SO-00160 `form.completed` at 18:54:38: Toolbox 200, no new event row, attempts still 1, request and documents unchanged |
| Live unknown submission | PASS | Test-mode template "webhook-unknown-submission-test" (synthetic PDF, Sign yourself, no email): `form.viewed` for submission 14499536 recorded `ignored`, linked to no org or request; request count unchanged |
| Replay after 300 s, re-timestamped signature, unknown/non-UUID ids, duplicate completion, late completion of a cancelled request | PASS (controlled integration) | PR6 `f3fc1fb6` `webhook/__tests__/integration.test.ts`: real DocuSeal verifier and parser, real handler and lifecycle engine, store with the schema's unique and CAS semantics; synthetic secret |

Additional live acceptance: the owner signed SO-00160 (request `faf54ff2`) at 18:52; `accepted` with a valid signed PDF and audit log.

### Wrapped long product names

Synthetic layouts showed two false negatives: amounts centred between two name lines, and no SKU column.
- PR2 `3de756a1` fixed them.
- Independent review found the first fix could take a product name from a neighbouring line (W1).
- PR2 `d0086b94` replaced it with a strict rule: the row plus a contiguous set of continuation lines must equal the Cin7 name exactly; identifier columns only; each continuation line belongs to one item.
- 14 tests; the reviewer's exploits fail on `3de756a1` and pass now.
- The six real Spark Demo quotes still PASS.
- A real Cin7 print with a wrapped name is pending Cin7 access.

### Independent security review of the combined stack

- No blocker.
- **S1, late evidence depending on a single webhook:** fixed, see #315 above.
- **S2, held files not protected:** fixed with the trigger on `storage.objects`; tested on the isolated branch in rolled-back transactions and in CI.
- **S3, any member could read requests via PostgREST, even with opt-in off:** reads now require owner/admin and an enabled opt-in, in both the RLS (PR3) and the app gate (PR4 `a2c75666`).
- The S2 and S3 schema changes are **not applied** to the isolated sandbox DB; they apply when 0131 is applied.

### #309 dependencies: resolved in draft PR #319

| Package | Advisory | Exposure | Fix |
|---|---|---|---|
| cross-spawn 7.0.6 | GHSA-ghv9-86vm-4v8m (critical), GHSA-m6qr-m48x-3xhh | dev/CI only (eslint), Windows only | 7.1.2 (lockfile) |
| next 16.4.3 | 7 moderate (`use cache`, `unstable_cache`, root params, cacheComponents, `_next/image` SVG, edge `x-middleware-set-cookie`, HTTP/1.1 desync) | runtime; none applicable on Vercel with this code | 16.4.5 (app #319, signing app PR5 `d444e7ec`) |
| minimatch 10.2.5, typescript-eslint 8.62 | GHSA-g3hv-75wg-m249, GHSA-c859-jr93-m5j4 | dev only | 11.0.10 / 8.74.0 |
| uuid 8.3.2 via exceljs 4.4.0 | GHSA-w5hq-g745-h8pq | runtime (reports export) but not exploitable: exceljs calls `v4()` without a buffer | override uuid ^11.1.1 |

#319 result: `npm audit` 0 vulnerabilities, every CI check green, runtime server-action check OK.

### G1 discount and zero-VAT quotes: pending

Creating the two synthetic Spark Demo quotes needs a Cin7 Core session. The connector is read-only, and Toolbox must not write to Cin7.

## Final release preparation (2026-12-04, late)

### B. Latest security migration applied to the isolated sandbox branch: PASS

The owner approved applying the 0131 delta (PR3 `c08e1e14`) to `amnfolaqejwbclhuuxgw` only. Applied:
- the `esign_storage_hold_guard` trigger on `storage.objects`;
- the policies `esign_{requests,documents,review_notes}_admin_read` (owner/admin AND enabled opt-in) and `esign_org_settings_admin_read`;
- the `member_read` policies were dropped.

Re-verified on the live branch data. Write tests ran inside rolled-back transactions; afterwards there were 9 objects and 9 documents, and states were unchanged.

| Check | Result |
|---|---|
| Spark Demo owner: requests / documents / settings | 6 / 9 / 1 |
| Spark Demo owner, direct storage read | 0 objects |
| Org B owner (other org): requests / documents / notes / settings / storage | 0 / 0 / 0 / 0 / 0 |
| Plain (non-admin) member of Spark Demo | 0 / 0 / 0 |
| Anonymous | permission denied |
| Spark Demo owner with the opt-in switched off | 0 / 0 |
| Owner writes a request | permission denied |
| service_role edits a signed-PDF hash, deletes an audit-log row, changes an accepted request's state or commercial hash, shortens a hold, deletes a held request, truncates documents | all refused (insert-only, immutable column, hold, delete guard, no truncate grant) |
| Storage API path deletes, overwrites or renames held evidence files | all refused ("retained evidence (hold active)") |
| Control: delete an unheld file | allowed (rolled back) |

### C. #316 account enumeration: resolved

- `2336c18d`: `/login` answers an unknown email exactly like a sent code ("If an account exists for …, we've sent it a 6-digit code"); any code then gets the standard "incorrect or expired" refusal.
- Live on the sandbox Preview `ee744e95` with a fictitious address: neutral code step, then the standard refusal. No email was sent, because no account exists.

## Live Cin7 validation: discount, zero-VAT, wrapped name (2026-12-04, late)

Spark Demo only. New fictitious customer "E-sign Test Customer (Fictitious)" (email: the allow-listed testing address). Cin7 writes: the customer and two quotes, each quote authorised and printed. No order, approval or email.

| Quote | Content | Live Cin7 | Printed PDF |
|---|---|---|---|
| SO-00812 `2422815d…` | 2 × Clos Malverne Sparkling Sauvignon Blanc Brut at 822.00 **less 10%** = 1,479.60; 1 × The Cipher Red Blend 2020 - Stellenbosch 1,122.00 | ESTIMATED, quote AUTHORISED, exclusive; tax 390.24, total 2,991.84 | "Sale Quote" (Cin7 default) and "CR Sale Quote" |
| SO-00813 `42481de0…` | 1 × Pinotage Reserve 2021 at 762.00 standard VAT; 2 × Syrah Reserve 2020 at 762.00 **Zero Rate** (tax 0.00) | ESTIMATED, quote AUTHORISED; tax 114.30, total 2,400.30 | both templates |

The printed PDFs are byte-identical to Cin7's attachments (SHA-256 checked). Toolbox's own validation, PDF hygiene and matcher were run on the real prints.

| Check | Default "Sale Quote" template | "CR Sale Quote" template |
|---|---|---|
| Quote validation (live data) | PASS (both) | PASS (both) |
| PDF hygiene | PASS (both) | PASS (both) |
| Match, before fix | BLOCKED: the three-column totals block was misread | BLOCKED |
| Match, after fix `9f2c1b59` + review fix `1c0ed742` | **PASS** for discount (SO-00812) and zero-VAT (SO-00813) | **BLOCKED, correctly**: the template labels the line-total column "Price Incl VAT" but prints VAT-exclusive amounts, and it omits the payment terms |
| Wrapped long name | not wrapped in this template | Wraps for real: "…Sauvignon Blanc" / "Brut" 11 units below. The row is identified (via the printed code), and the continuation is neither an item nor a contradiction. With the column-label issue isolated, line rows, table header and item count all PASS |

**Defect found and fixed:** Cin7's default template could never pass. The totals block (Quote Lines / Additional Cost / Total Quote, Prepayments Total, Due / (Credit)) is now verified column by column, and those labels are checked wherever they appear. Independent review: no blocker; its should-fix items are fixed. Tests: quote suite 599, full suite 5758.

**Template finding:** "CR Sale Quote" prints a different company's letterhead and bank details. Its PDFs are kept local only, never committed or shared.

## Owner decision: quotation templates approved for signing (2026-12-04)

- The e-sign functional test gate is **closed**: the discount, zero-VAT and wrapped-name scenarios passed.
- **"CR Sale Quote" is NOT approved for signing.** Its "Price Incl VAT" heading sits over VAT-exclusive amounts, it omits payment terms, and it carries another company's letterhead and bank details. The matcher already blocks it. Do not use it for e-sign until the template is corrected and re-validated.
- **Approved (validated) template:** Cin7's default **"Sale Quote"**, as printed for SO-00812 and SO-00813.
- Any other template is used only after it passes the same live validation (an authorised Spark Demo quote, printed, then validation, hygiene and match).
