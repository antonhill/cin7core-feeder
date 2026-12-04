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

## Owner actions, Phase A (shortest path; engineering asks for each when it is next)

**Why the Preview needs its own login and organisation.** The Preview runs against the isolated
Supabase branch, and logins and organisations live in that database. The login page only signs in
users who already exist there (`shouldCreateUser: false`), and the branch is empty by design. The
alternative, pointing the Preview at the production database, would put the e-sign schema and test
data into production, which is not allowed. So the owner signs up once on the Preview with their
**usual** login email; nothing is copied from production.

**No two-factor enrolment.** The Settings → Instances screen requires two-factor. Engineering
bypasses that screen, not the control: it inserts the Spark Demo instance directly into the
isolated branch database, encrypted under a new branch-only key. The branch database held no
encrypted data, and no application security control changes. E-sign itself never requires
two-factor.

**Existing Spark Demo data.** No new Cin7 customers, templates or quotes are created:
- an existing AUTHORISED, ESTIMATED Spark Demo quote, e.g. `SO-00406` (ABC Customer Test, the same
  customer as SO-00785);
- printed with the existing corrected Spark Demo template (the one that produced SO-00785, which
  passed hygiene and every matcher check);
- uploaded on the send screen with a reason, so no Cin7 attachment step is needed;
- recipient `testing@sparkconsulting.co.za` as a manual recipient (allow-listed).

Steps:

1. **Sign up on the Preview.** Sign in to Vercel, then open
   `https://cin7core-feeder-git-feature-esign-sandbox-live-spark18.vercel.app/signup`, enter your
   usual login email and the organisation name `Spark Demo`, and confirm the email code.
   Engineering then sets the org active and opted in, on the branch only.
2. **On the day: DocuSeal and Resend consoles.**
   - **DocuSeal, Test mode:**
     - **Settings → API**: copy the Test API key.
     - **Settings → Webhooks**: URL = the relay URL above; enable the form completed, viewed,
       started and declined events; copy the signing secret.
     - Signer emails off.
   - **Resend:** **API Keys → Create API key**, *Sending access*.
3. **On the day: one setup command.** Run `node <scratchpad>/provision/esign-sandbox-setup.mjs`
   (engineering gives the exact path). At hidden prompts it asks for:
   - the Spark Demo Account ID and Application Key;
   - the DocuSeal key and webhook secret;
   - the Resend key and sender;
   - your typed `YES` attestation that the key is Test mode (recorded with the date).

   It stores everything as branch-scoped sensitive Preview variables and prints nothing secret.
   Engineering inserts the instance and redeploys, then runs A0.
4. **Print the quote.** In Spark Demo, print the chosen quote with the corrected template to PDF.
5. **Send and sign.** On `/esign/send`:
   - enter the SO number;
   - upload the PDF with the reason "Spark Demo test print";
   - set the recipient to `testing@sparkconsulting.co.za` and send.

   Then open the emailed link, enter the email code and sign. Engineering verifies A5 and A6.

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
