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

## Owner actions, Phase A (one at a time; engineering asks for each when it is next)

Credentials go into a hidden prompt on your own machine, never into chat, email or a file.

1. **Account, org A and two-factor.** Sign in to Vercel, then open
   `https://cin7core-feeder-git-feature-esign-sandbox-live-spark18.vercel.app`.
   - On **Start your free trial**, enter `testing@sparkconsulting.co.za` and the organisation name
     `E-sign Sandbox A`, then confirm the email code.
   - Go to **Settings → Security → Set up two-factor authentication** and scan the code. Toolbox
     requires two-factor before an instance can be connected.
2. **Spark Demo in org A.** **Settings → Instances → Add instance**: enter the Spark Demo Account
   ID and Application Key (encrypted with the branch's own key).
3. **One synthetic quote.** In Spark Demo:
   - create the synthetic template (design record §16.6) and the customer
     `Sandbox Customer Ltd (fictitious)`, contact email `testing@sparkconsulting.co.za`;
   - create one AUTHORISED, tax-exclusive ZAR quote with one or two lines;
   - print it with the synthetic template and attach that PDF to the sale.

   Send engineering the SO number. Engineering then enables org A on the branch database, sets the
   instance id and redeploys.
4. **DocuSeal and Resend, on the day of the signature** (so no credential sits unused):
   - **DocuSeal, in Test mode:**
     - **Settings → API**: copy the Test API key.
     - **Settings → Webhooks**: set the URL to the relay URL above; enable the form completed,
       viewed, started and declined events; copy the signing secret.
     - Turn signer emails **off**.
   - **Resend:** **API Keys → Create API key**, *Sending access*, restricted to the verified
     domain.
   - Then, from `~/dev/cin7core-feeder`, run these and paste each value at the hidden prompt:
     ```
     vercel env add DOCUSEAL_API_KEY preview --git-branch feature/esign-sandbox-live --sensitive --project cin7core-feeder --scope spark18
     vercel env add DOCUSEAL_WEBHOOK_SECRET preview --git-branch feature/esign-sandbox-live --sensitive --project cin7core-feeder --scope spark18
     vercel env add ESIGN_SANDBOX_ATTESTATION preview --git-branch feature/esign-sandbox-live --sensitive --project cin7core-feeder --scope spark18
     vercel env add RESEND_API_KEY preview --git-branch feature/esign-sandbox-live --sensitive --project cin7core-feeder --scope spark18
     vercel env add RESEND_FROM_EMAIL preview --git-branch feature/esign-sandbox-live --project cin7core-feeder --scope spark18
     ```
     The attestation is your own dated statement, for example
     `2026-12-08 A. Hill: DocuSeal API key is Test mode`. The sender is an address on the verified
     domain.
5. **Send and sign.** Engineering redeploys and runs A0. Then on `/esign/send` you send the quote
   to `testing@sparkconsulting.co.za`, open the emailed link, enter the email code and sign.
   Engineering verifies A5 and A6.

## Owner actions, Phase B

1. **Org B.** In a private window, sign up with a second address you control and the organisation
   name `E-sign Sandbox B`. Org B is never opted in.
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
| P1 | DocuSeal Test API key and webhook secret on the designated Preview (Phase A step 4) | Owner, on the day |
| P2 | DocuSeal webhook URL set to the relay; O13 settings (Phase A step 4) | Owner, on the day |
| P3 | `ESIGN_SANDBOX_ATTESTATION`, dated, in the owner's own words (O1); never invented | Owner, on the day |
| P4 | `RESEND_API_KEY` and `RESEND_FROM_EMAIL` (Phase A step 4) | Owner, on the day |
| P5 | Owner account, org A and TOTP; org B second login (Phase A step 1; Phase B step 1) | Owner |
| P6 | Branch-only SQL: org A `subscription_status = active` and `esign_org_settings.enabled = true`; org B present and not opted in | Engineering, after P5 |
| P7 | Spark Demo connected in org A (Phase A step 2); `ESIGN_SANDBOX_CIN7_INSTANCE_ID` set; redeploy | Owner, then engineering |
| P8 | Phase A: template and one quote (send flow enforces contract, hygiene and match). Phase B: five SBX quotes; G1 gives `RESULT: PASS` | Owner, then engineering |
| P9 | PR8 (#314) approved for sandbox testing; merged into the integration branch only (`632d29c3`), PR stays unmerged | Done |

## Sequence

| # | Step | Expected | Evidence |
|---|---|---|---|
| A0 | Infrastructure re-check | Toolbox Preview: 302 to Vercel login on every path without a bypass. Relay: GET → 405; unsigned or stale → 401 at the relay; a forged fresh signature → **401 from Toolbox's HMAC check** (now configured). Production URLs of both sandbox projects → 403. Signing-app headers: nonce CSP, no cookies. `cin7toolbox.com` unchanged | Status codes |
| A1 | Send the Phase A quote (Cin7 attachment; recipient is the Cin7 contact) | `sent`; exactly **one** email, to the allow-listed address, with a signing-app link; **no** DocuSeal email. `/esign` lists it as *Sent* with a TEST badge | Request row, email headers, page |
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
