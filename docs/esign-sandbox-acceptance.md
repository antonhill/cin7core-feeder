# E-sign live sandbox acceptance sequence (G3 / PR9)

Status: **prepared, not run.** Synthetic data only: Spark Demo, DocuSeal **Test mode**, recipient
`testing@sparkconsulting.co.za`, the Spark-owned synthetic template (design record §16.6) and the
SBX quotes (§16.7). No production database, no customer data, no production deployment. Each step
records evidence (timestamps, request ids, state transitions, HTTP status codes). Evidence never
contains a token, bypass, API key, signing URL or PDF bytes.

## Environment

| Part | Where |
|---|---|
| Toolbox (designated Preview) | `https://cin7core-feeder-git-feature-esign-sandbox-live-spark18.vercel.app` (protected; branch `feature/esign-sandbox-live`) |
| Database | Supabase branch `esign-sandbox-live` (`amnfolaqejwbclhuuxgw`), isolated, 0131 applied |
| Signing app | Vercel project `esign-signing-app-sandbox`, Preview URL set as `ESIGN_SIGNING_APP_ORIGIN` |
| Webhook relay | Vercel project `esign-webhook-relay-sandbox`, Preview URL + `/api/docuseal` |
| Reconciliation | "Reconcile now" on `/esign/send` (owner/admin) or the signed `/api/esign/internal/reconcile` |

## Preconditions

| # | Item | Who | Status |
|---|---|---|---|
| P1 | DocuSeal **Test-mode** API key, `DOCUSEAL_API_BASE`, webhook secret set on the designated Preview (sensitive, branch-scoped; entered with hidden input, never in chat) | Owner | Open |
| P2 | DocuSeal console: webhook URL = relay `/api/docuseal`; account settings per the O13 checklist (no signer emails from DocuSeal) | Owner | Open |
| P3 | `ESIGN_SANDBOX_ATTESTATION`: the owner's **dated** reference that the key is Test mode (O1). Never invented | Owner | Open |
| P4 | `RESEND_API_KEY` / `RESEND_FROM_EMAIL` on the designated Preview (sandbox email only to the allow-list) | Owner | Open |
| P5 | Owner signs up on the designated Preview (branch auth, email code), creates the sandbox org and **enrols TOTP** (write-enabled owners are redirected to enrolment) | Owner | Open |
| P6 | Branch-only SQL: the sandbox org's `subscription_status = active` and `esign_org_settings.enabled = true`. A second synthetic org B (second login) for isolation, **not** opted in | Engineering (after P5) | Open |
| P7 | Owner connects Spark Demo on the Preview (Settings → Cin7 instances; encrypted with the branch's own key). Engineering then sets `ESIGN_SANDBOX_CIN7_INSTANCE_ID` to that branch instance id and redeploys | Owner, then engineering | Open |
| P8 | O3: synthetic template and SBX-1…SBX-5 in Spark Demo, PDFs attached. G1 re-run for the recorded gaps only (discount, zero-VAT, `--pdf` match on SBX-5) → `RESULT: PASS` | Owner | Open |
| P9 | PR8 minimum: request list/status, **cancel** (`sent`/`viewed` → `archived` + envelope archive) and **private evidence download** (short-lived signed URL, owner/admin, org-scoped) | Engineering | Not built |

## Sequence

| # | Step | Expected | Evidence |
|---|---|---|---|
| A0 | Infrastructure re-check | Toolbox Preview still behind Vercel login without a bypass. Relay: an unsigned or stale webhook → 401 at the relay; a forged, fresh signature → **401 from Toolbox HMAC** (now configured). Signing-app headers (nonce CSP, no cookies) | Status codes, Toolbox log reasons |
| A1 | Send SBX-5 (Cin7 attachment, recipient = Cin7 contact) | `sent`; exactly **one** email to the allow-listed address, with a signing-app link; **no** DocuSeal email | Request row, email headers |
| A2 | Duplicate prevention: send SBX-5 again; then two concurrent sends for SBX-1 | Second send refused ("active request"); the concurrent pair yields one request and one envelope | Rows, DocuSeal submissions by `external_id` |
| A3 | Open the link | Branded page, embed loads. Record every origin the embed loads (**O7**) and tighten the CSP to exactly that set. A reload within 60 s makes no extra Cin7 call | Browser network log, Toolbox resolve logs |
| A4 | Email OTP | A wrong code is rejected (**O5**); the correct code unlocks the form | Screenshots, DocuSeal audit |
| A5 | Sign | Webhook via relay → `completed_pending_recheck` → **`accepted`**. `esign_documents` has `signed_pdf` + `audit_log`; `evidence_retain_until` ≈ +30 days (Test mode); webhook event `done`. **O14**: note whether DocuSeal retries carry a fresh signature (force one 503 by briefly toggling `ESIGN_ENABLED` and observe) | Rows, storage listing, hold timestamp, relay/Toolbox status codes |
| A6 | Private downloads | Storage objects are not publicly reachable (public URL fails; an anon or other-org request is denied). Owner/admin download via a short-lived signed URL works and the hashes match `esign_documents` | Status codes, hashes |
| A7 | Cancellation (needs P9) | Send SBX-1, cancel: `archived`, envelope archived at DocuSeal, link shows "not available"; a later completion would only set the late flag | Rows, DocuSeal status |
| A8 | Expiry | Send SBX-2 with `ESIGN_REQUEST_TTL_DAYS=1`; after expiry run Reconcile now → `expired` (no provider read needed), envelope archived, link "not available" | Rows, poller counts |
| A9 | Quote changed | Send SBX-3, then edit it in Spark Demo; open the link → "quotation has changed", `superseded`, envelope archived. A Cin7 outage never supersedes ("try again") | Rows, page text |
| A10 | Cross-org isolation | Org B: `/esign/send` 404, actions refused with the neutral message. Org B's session cannot read org A's e-sign rows (RLS) or storage objects. Org A's token resolves only org A's request | Status codes, SQL as org-B user |
| A11 | Reconciliation | Interrupt a send after claim (or simulate an ambiguous create) → `create_unconfirmed` → Reconcile now adopts the envelope (one email). Empty lookups ≥ 3 over ≥ 30 min → `send_failed`; any late envelope archived by the sweep | Lookups, poller counts |
| A12 | Webhook security | Duplicate delivery → 200, not reprocessed. Forged or replayed → 401. Unknown submission → recorded `ignored` | Event rows |
| A13 | Teardown | Delete the relay project and its bypass; rotate or revoke the signing-app bypass and HMAC key; remove the integration branch variables; delete the Supabase branch after evidence capture | Listings showing removal |

**Pass:** every step meets its expectation. **Never** acceptable: an `accepted` request without
all five §6 conditions; any change to a terminal request other than the late flag; an email to a
non-allow-listed address; a secret in any log, URL, email or evidence pack.
