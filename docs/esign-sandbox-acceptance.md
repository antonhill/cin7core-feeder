# E-sign live sandbox acceptance procedure (G3 / PR9)

Status: **prepared, not run.** Synthetic data only: Spark Demo, DocuSeal **Test mode**, recipient
`testing@sparkconsulting.co.za`, the Spark-owned synthetic template (design record §16.6) and the
SBX quotes (§16.7). No production database, no customer data, no production deployment. Each step
records evidence (timestamps, request ids, state transitions, HTTP status codes). Evidence never
contains a token, bypass, API key, signing URL or PDF bytes.

## Environment (existing and isolated; PR9 creates nothing new)

| Part | Where |
|---|---|
| Toolbox (designated Preview) | `https://cin7core-feeder-git-feature-esign-sandbox-live-spark18.vercel.app` (Vercel-protected; branch `feature/esign-sandbox-live`) |
| Database | Supabase branch `esign-sandbox-live` (`amnfolaqejwbclhuuxgw`), isolated, 0131 applied, empty |
| Signing app | Vercel project `esign-signing-app-sandbox`, Preview `https://esign-signing-app-sandbox-e6ovz6me1-spark18.vercel.app` (= `ESIGN_SIGNING_APP_ORIGIN`) |
| Webhook relay | Vercel project `esign-webhook-relay-sandbox`, Preview `https://esign-webhook-relay-sandbox-okox019pm-spark18.vercel.app/api/docuseal` |
| UI | `/esign` (request list), `/esign/requests/<id>` (status, documents, cancel, check status), `/esign/send` (send, Reconcile now) |
| Production safety | On both sandbox projects: a firewall rule denies **all** production traffic (403), builds refuse any target but Preview, and production domain auto-assignment is off (design record §16.10) |

## Owner setup checklist (these are the only owner actions, in order)

Steps 1 to 4 need no secret. **Steps 5 and 6 happen on the day of the run**, immediately before A0,
so no credential sits unused. Credentials go into a hidden prompt on your own machine, never into
chat, email or a file.

1. **Your account and TOTP (org A).** Sign in to Vercel, then open the Toolbox Preview URL.
   - On **Start your free trial**, enter `testing@sparkconsulting.co.za` and the organisation name
     `E-sign Sandbox A`, then confirm the email code.
   - Go to **Settings → Security → Set up two-factor authentication** and scan the code with your
     authenticator app.
2. **Second login (org B).** In a private window, repeat step 1 with a second address you control
   and the organisation name `E-sign Sandbox B`. Org B is never opted in.
3. **Spark Demo in org A.** Go to **Settings → Instances → Add instance** and enter the Spark Demo
   Account ID and Application Key. They are encrypted with the branch's own key.
4. **Synthetic template and SBX quotes.** In Spark Demo (Cin7 Core):
   - create the template exactly as in design record §16.6;
   - create SBX-1 to SBX-5 as in §16.7, each with the template PDF attached.

   Then send engineering the five SO numbers.
5. **DocuSeal, on the day.** In the DocuSeal console, in **Test mode**:
   1. **Settings → API:** copy the Test API key.
   2. **Settings → Webhooks:** set the URL to the relay URL above, enable the form completed,
      viewed, started and declined events, and copy the signing secret.
   3. Turn signer emails **off** (O13).

   Then, from `~/dev/cin7core-feeder`, run each command and paste the value at the hidden prompt:
   ```
   vercel env add DOCUSEAL_API_KEY preview --git-branch feature/esign-sandbox-live --sensitive --project cin7core-feeder --scope spark18
   vercel env add DOCUSEAL_WEBHOOK_SECRET preview --git-branch feature/esign-sandbox-live --sensitive --project cin7core-feeder --scope spark18
   vercel env add ESIGN_SANDBOX_ATTESTATION preview --git-branch feature/esign-sandbox-live --sensitive --project cin7core-feeder --scope spark18
   ```
   The attestation value is your own dated statement that the key is a Test-mode key, for example
   `2026-12-08 A. Hill: DocuSeal API key is Test mode`.
6. **Resend, on the day.** In the Resend dashboard, go to **API Keys → Create API key**, choose
   *Sending access* and restrict it to the verified sending domain. Then:
   ```
   vercel env add RESEND_API_KEY preview --git-branch feature/esign-sandbox-live --sensitive --project cin7core-feeder --scope spark18
   vercel env add RESEND_FROM_EMAIL preview --git-branch feature/esign-sandbox-live --project cin7core-feeder --scope spark18
   ```
   Use a sender address on that verified domain.

Engineering does everything else, on the branch only:
- the P6 SQL;
- sets `ESIGN_SANDBOX_CIN7_INSTANCE_ID` to org A's branch instance id;
- merges the reviewed PR8 head into `feature/esign-sandbox-live` and redeploys the Preview;
- re-runs G1 for the recorded gaps only: discount, zero-VAT, and the `--pdf` match on SBX-5;
- runs A0 to A13. You stay on hand for the email code (A4) and the signature (A5).

## Preconditions (engineering view)

| # | Item | Owner of the step |
|---|---|---|
| P1 | DocuSeal Test API key and webhook secret on the designated Preview (checklist 5) | Owner, on the day |
| P2 | DocuSeal webhook URL set to the relay; O13 settings (checklist 5) | Owner, on the day |
| P3 | `ESIGN_SANDBOX_ATTESTATION`, dated, in the owner's own words (O1); never invented | Owner, on the day |
| P4 | `RESEND_API_KEY` and `RESEND_FROM_EMAIL` (checklist 6) | Owner, on the day |
| P5 | Owner account, org A and TOTP; org B second login (checklist 1, 2) | Owner |
| P6 | Branch-only SQL: org A `subscription_status = active` and `esign_org_settings.enabled = true`; org B present and not opted in | Engineering, after P5 |
| P7 | Spark Demo connected in org A (checklist 3); `ESIGN_SANDBOX_CIN7_INSTANCE_ID` set; redeploy | Owner, then engineering |
| P8 | Template and SBX-1 to SBX-5 (checklist 4); G1 gap re-run gives `RESULT: PASS` | Owner, then engineering |
| P9 | PR8 (#314): request list and status, cancel, private downloads, throttles. Merged into the integration branch only after its independent review | Engineering |

## Sequence

| # | Step | Expected | Evidence |
|---|---|---|---|
| A0 | Infrastructure re-check | Toolbox Preview: 302 to Vercel login on every path without a bypass. Relay: GET → 405; unsigned or stale → 401 at the relay; a forged fresh signature → **401 from Toolbox's HMAC check** (now configured). Production URLs of both sandbox projects → 403. Signing-app headers: nonce CSP, no cookies. `cin7toolbox.com` unchanged | Status codes |
| A1 | Send SBX-5 (Cin7 attachment; recipient is the Cin7 contact) | `sent`; exactly **one** email, to the allow-listed address, with a signing-app link; **no** DocuSeal email. `/esign` lists it as *Sent* with a TEST badge | Request row, email headers, page |
| A2 | Duplicate prevention and throttle | Sending SBX-5 again is refused ("active request"). Two concurrent sends for SBX-1 give one request and one envelope. More than 5 sends by one user in 15 minutes gives "Too many requests" | Rows, DocuSeal submissions by `external_id` |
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
