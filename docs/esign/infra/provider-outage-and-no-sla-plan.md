# Operating without a DocuSeal SLA

Facts: DocuSeal states there is no formal uptime or support SLA on self-service plans; support answers by email, usually within a few hours;
status page `https://status.docuseal.net/`; webhooks are retried as documented; no API rate limits, but at most 5 simultaneous API calls
are recommended. Our code makes at most two parallel provider calls per reconcile run and processes requests one at a time.

## What an outage does and does not break
| Component | During a DocuSeal outage | After recovery |
|---|---|---|
| New sends | Refused with a clear message; no partial request is left (create-unconfirmed requests are reconciled) | Retry the send |
| Signing | Signers cannot open or finish the embedded form; links stay valid until they expire (7 days) | Signers continue; no data lost on our side |
| Evidence already stored | **Unaffected.** Signed PDFs and audit logs are in Supabase and the locked off-site bucket | None |
| Status of in-flight requests | Frozen | Webhook retries (up to 48 hours) and the 15-minute reconcile converge |
| Toolbox, quoting, other modules | **Unaffected** (e-sign is isolated; kill switch available) | None |

## Operating rules
1. **Do not promise availability** in customer-facing terms, onboarding text or signer notices. State that e-signing depends on a third-party provider and may be unavailable.
2. **Detection** (no SLA means we must notice ourselves):
   - subscribe primary and backup engineer and the owner to status.docuseal.net;
   - provider health probe: the reconcile run already calls the provider. Alert P2 when two consecutive runs report provider errors or timeouts (`[esign] poller` events with `errors > 0` or `timeouts > 0`), and P1 if the send path returns provider-unavailable for 30 minutes during business hours;
   - the DocuSeal webhook "Failed" log is reviewed weekly (already in the plan).
3. **Response targets (business hours, SAST):**
   - under 4 hours: wait and monitor; tell the owner if a customer is waiting;
   - 4 hours to 1 business day: tell affected customers, extend a quote's validity manually if needed, and contact DocuSeal support by email (record the time sent);
   - over 1 business day: use the manual fallback below and consider the kill switch so no new requests start;
   - never ask DocuSeal for credentials or share keys in a support message.
4. **Manual fallback:** the customer accepts the quotation by the existing non-e-sign route (signed PDF by email). The Toolbox request is cancelled, not completed, so no false evidence record exists.
5. **Vendor lock-in and exit:** the adapter is provider-neutral and holds the signed documents, audit logs and hashes. If DocuSeal fails badly or is withdrawn, no completed record depends on it. Switching the provider affects only new requests.
6. **Concurrency:** keep at most 5 simultaneous calls. At pilot volume (about 40 documents a month) the design cannot approach this. Add a small in-flight cap only if volume passes about 500 documents a month or webhook bursts are seen.
7. **Support contact:** support@docuseal.com (named account contact exists but is not an SLA). Record every vendor support case with date, request id and outcome in the incident log.
8. **Review:** after any outage over 4 hours, review whether the owner wants a different provider tier or provider. Revisit this plan quarterly with the recovery test.

## OTP lock-out runbook (from DocuSeal's limits)
- A signer who fails 20 attempts in 23 hours is locked until the window passes. Ask them to wait; do not retry on their behalf.
- A signer locked permanently (100 attempts in total) needs a **new request**; cancel the old one so there is one live request per quote.
