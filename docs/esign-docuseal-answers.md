# DocuSeal written answers (received 2026-12-06)

Source: reply from DocuSeal (a named DocuSeal contact, copied to support and sales) at 12:55 UTC, 8 minutes after the owner's
questions of 12:47 UTC. The mail is in the owner's mailbox; this is a record of the answers, not a contract. Nothing has been
purchased or signed. Where the reply points at a page, the page is a vendor statement, not a binding term.

| # | Question | DocuSeal's answer | Impact |
|---|---|---|---|
| 1a | Email OTP with our own link | `require_email_2fa: true` on the submitter works with `send_email=false` | **Confirmed.** Matches the adapter |
| 1b | Who sends the code | DocuSeal sends it by default. A custom-SMTP route exists "for SaaS projects" and can be requested | OTP emails (signer addresses) pass through DocuSeal and its mail sub-processor. Whether Pro qualifies for custom SMTP is **not answered** |
| 1c | Code properties | 6 digits, single use, valid 10 minutes; resend up to 2 times per 45 seconds; 20 wrong attempts in 23 hours locks that signer until the window passes; 100 wrong attempts in total locks permanently | Matches the owner's six-digit, single-use requirement. A permanent lock needs a runbook step (resend a new submission) |
| 1d | Fee | No additional fee for email 2FA | **Confirmed** |
| 2a | Permanent deletion | `DELETE /submissions/{id}?permanently=true` supported on both clouds; removes documents and data from database and storage | **Confirmed.** Toolbox does not call it yet (workflow designed, not built) |
| 2b | Backups | Backups keep the data for 30 days; only signed-PDF checksums remain in logs | A deletion is complete only 30 days later. Checksums persist |
| 2c | Auto-delete | Not available | Deletion must be driven by us |
| 3a | Regions | docuseal.com and docuseal.eu are separate systems; account data cannot be migrated; a Pro subscription can be transferred | Choose the region once. **Test and live must be on the EU system** |
| 3b | EU API | `https://api.docuseal.eu`, USD pricing | The adapter accepts this host (see below) |
| 3c | Hosting | AWS Dublin; backups within the EU; documents, signer data and audit logs stored and processed in AWS Ireland. Remote support and engineering access can occur outside the EU under the SCCs | Remote access outside the EU is a counsel point |
| 3d | Sub-processors | Listed on the vendor's GDPR page (AWS, Stripe, Twilio, HubSpot, Rollbar, Google, eID Easy, Veratad) | Which of them touch signer data (mail, error logs) is **not answered** |
| 4a | DPA | Reviewable at `console.docuseal.eu/dpa`; includes full SCCs (Module 2), audit rights, deletion or return on termination | **The page is behind the console login; we could not read it.** See the legal section of the approval pack |
| 4b | Breach notice | 72 hours (vendor's breach notification policy); sub-processor changes notified by email | Longer than POPIA s22's "as soon as reasonably possible" and than our own duty as operator |
| 4c | SOC 2 Type II | Available at the vendor's trust site | The trust site returned 403 to automated reads; access request needed |
| 5a | SLA | **None** on self-service plans. Support by email, usually within a few hours. Status page: status.docuseal.net | Operating plan: `docs/esign/infra/provider-outage-and-no-sla-plan.md` |
| 5b | Rate limits | None on Pro. Recommends at most 5 simultaneous API calls | Our code is far below that (see below) |
| 5c | Webhooks | Retried as documented | As planned |
| 6 | Costs | $20/user/month or $200/user/year; $0.20 per completed API document, billed monthly; no minimum commitment; USD only; US-based vendor relying on reverse charge for B2B, so VAT not collected; volume discounts only above 60,000 API documents a year | See VAT note in the approval pack |

## Adapter check against the EU region (code read on the rehearsal merge of the whole stack; no tests repeated)

| Area | Result |
|---|---|
| API client | **Supports** `api.docuseal.eu` (host allow-list `api.docuseal.com`, `api.docuseal.eu`; no redirects; no path). Tested in `client.test.ts` |
| Sending and signing links | The signing host is derived from the API host (`appHostFor`: `api.docuseal.eu` becomes `docuseal.eu`), so the embed source in the descriptor is `https://docuseal.eu/s/<slug>` |
| Webhook verification | **Region independent.** HMAC with the webhook secret and a fresh-timestamp window; no host is involved. The handler tests use the `.com` base only, which does not affect the HMAC path |
| Reconciliation and poller | **Region independent.** They use the same configured client. They run one batch at a time, examine rows sequentially and make at most two parallel calls, far below the vendor's recommended five |
| Evidence and file download | Uses the configured API host |
| **Signing app (separate Vercel project)** | **NOT region ready (blocker for EU).** `signing-app/lib/embed-policy.ts` pins the frame, form action and connect origin to `https://docuseal.com` and the script to `https://cdn.docuseal.com`; `allowedEmbedSrc` accepts only `docuseal.com`. A `https://docuseal.eu/s/<slug>` link would be **refused** and the page would show "unavailable". The adapter also hard-codes the `cdn.docuseal.com` script origin in the descriptor, which the signing app checks for equality |
| Unknown for EU | The EU embed script URL, whether the web component needs a host attribute for docuseal.eu, and the host of the page-image bucket (the US one is `docuseal.s3.amazonaws.com`; the EU bucket name is not published). DocuSeal's embedding docs mention a host attribute for "docuseal.eu Cloud" but give no EU script path |

**Consequence:** choosing the EU region needs a small, reviewed change to the signing-app embed policy and the adapter descriptor
(region taken from one setting, with exact allow-lists per region, failing closed), and **one observed EU test-mode run** to record the
real origins before anything is trusted (the same method used for O7 in the sandbox). This is a release blocker for the EU choice,
not new feature work. It needs no purchase if the EU account's test mode is available on the free tier, and DocuSeal can state the
origins in writing (drafted follow-up in the approval pack).

## Not answered
- Custom SMTP for OTP on Pro.
- Which sub-processors receive signer personal data (mail, error logs).
- The EU embed origins.
- The DPA text itself (login gated) and trust-site access.
- The contracting DocuSeal entity, governing law and liability terms.

---

# Second reply (received 2026-12-06 13:21 UTC) to the follow-up of 13:07 UTC

| # | Question | DocuSeal's answer | Consequence |
|---|---|---|---|
| 1a | EU embed script | `https://cdn.docuseal.eu/js/form.js` | Filled into both region tables |
| 1b | Host attribute | Yes: `data-host="docuseal.eu"` on the component | Built by the signing app from its own policy, never copied from Toolbox |
| 1c | Hosts | Scripts, styles and fonts: `https://cdn.docuseal.eu` and `https://docuseal.eu`. Frame, API calls, manifest and worker: `https://docuseal.eu`. Page images and files: `https://docuseal-eu.s3.eu-west-1.amazonaws.com`. `https://id.eideasy.com` for frames and connections, only for eID signing. Full CSP on the vendor's FAQ page (read; it matches) | All filled in except eID (we never use it). **Vendor-stated, not yet observed on a real EU run** |
| 2 | DPA | PDF attached (16 pages, "DocuSeal LLC - Data Processing Agreement", last updated 28 Aug 2026) | **Read in full; see `docs/esign-docuseal-dpa-terms-review.md`** |
| 3 | Trust centre | SOC 2 Type II report downloadable at `docuseal.com/soc` and the trust centre, **no access request or NDA**. The breach notification policy is on the same page | Report not yet read. EU-service coverage still to confirm from the report |
| 4 | OTP via our SMTP | Yes on Pro: set up SMTP at the EU settings page, then request the feature from support@docuseal.com | Removes the mail sub-processor from OTP delivery. Optional |
| 5 | Sub-processors | On docuseal.eu, signer data (names, emails, IPs, documents, audit logs) is stored and processed by AWS in Ireland **only**. Stripe, HubSpot, Rollbar and Google handle billing, CRM, error logs and support email and "don't process document contents or signer submissions". Remote support and engineering access can occur outside the EU under the SCCs | Written statement to rely on; ask counsel whether it should also be confirmed in the DPA |
