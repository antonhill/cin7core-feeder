# E-sign sandbox pilot: design record (PR0)

| | |
|---|---|
| **Status** | Proposed. Awaiting owner approval (gate G0). |
| **Scope** | Controlled **sandbox** pilot only. Production is NO-GO until the production gate in §13 passes. |
| **Initial provider** | DocuSeal (Pro API, embedded signing), behind a provider-neutral interface. |
| **Base** | `origin/main` at `ef1193b5`. |
| **Change type** | Documentation only. No code, migration, configuration or deployment. |

This record is the reference for PR1–PR9. Each later PR cites the section it implements. If an
implementation PR needs to depart from this record, the PR says so and the record is amended in
that PR, not silently.

---

## 1. Purpose and non-goals

**Purpose.** A Toolbox user sends an existing, validated Cin7 quotation PDF to a customer for
electronic acceptance. The customer signs on a Toolbox-hosted, organisation-branded page. Toolbox
keeps tamper-evident evidence of what was signed, by whom, and that the quotation had not changed.

**Non-goals (pilot):**

- No Toolbox quotation PDF generator. The Cin7-printed PDF is the document (decision 5).
- No Cin7 writes of any kind, and no quote-to-order conversion (decision 13).
- No changes to NewQuip, its portal, its acceptance flow, or `src/lib/newquip-quotes/**`.
- No production email, live DocuSeal keys, production deployment or production database change.
- No real customer or third-party documents in the DocuSeal sandbox.

## 2. Approved decisions and where each is implemented

Owner-approved on 2026-12-03 ("Sandbox pilot authorisation"). Numbering matches that approval.

| # | Decision | Mechanism | PR |
|---|---|---|---|
| 1 | One shared DocuSeal Pro integration for many Toolbox organisations | One server-held API key; every submission tagged with the request UUID as `external_id` and the org ID in metadata; Toolbox enforces tenancy (§8) | PR1, PR4, PR6 |
| 2 | Email 2FA required by default | `require_email_2fa: true` on every submitter; per-org setting defaults to `email`; turning it off is not offered in the pilot | PR4, PR8 |
| 3 | Toolbox-hosted, per-organisation branded signing page | `/sign/[token]` renders the org header and colour tokens, and embeds the DocuSeal form | PR5, PR8 |
| 4 | Existing Cin7 quotation PDFs from the customer-approved Cin7 template | User selects the Cin7 sale attachment, or uploads the Cin7-printed PDF | PR2, PR4 |
| 5 | No Toolbox PDF generation | Out of scope. The PDF matcher validates the Cin7 PDF instead | PR2 |
| 6 | Fresh read-only Cin7 validation before sending | `GET /sale` at send time, contract validation, then the PDF matcher; any FAIL blocks the send with no override | PR2, PR4 |
| 7 | Immutable snapshot, commercial hash, original PDF hash | Frozen at send; immutability enforced by a database trigger | PR2, PR3 |
| 8 | Re-check the commercial snapshot before recognising acceptance | Fresh `GET /sale` and hash comparison at page load and at completion; a mismatch never becomes `accepted` | PR5, PR6 |
| 9 | Verified HMAC webhooks, deduplication, independent API reconciliation | Signature check, unique dedup key, re-read of the submission from the API before any state change, plus a fallback poller | PR1, PR6, PR7 |
| 10 | Private signed-document and audit-evidence storage | Private bucket `esign-documents/{org_id}/{request_id}/…`; provider download URLs never reach the browser | PR3, PR6, PR8 |
| 11 | Strict cross-organisation isolation; server-only provider credentials | RLS on every table, org check on every read and download, `import "server-only"` on all provider code | PR1, PR3, PR8 |
| 12 | Explicit handling of duplicate, expired, archived, superseded and API-completed submissions | Claim-before-create, reconcile by `external_id`, final states are terminal, API completion rejected (§6) | PR4, PR6 |
| 13 | No automatic Cin7 quote-to-order conversion | Import-boundary test forbids Cin7 write modules in `src/esign/**`; acceptance is recorded in Toolbox only | PR1 onward |

## 3. Facts this design relies on

### 3.1 Repository (`origin/main` `ef1193b5`)

| Fact | Location | Consequence |
|---|---|---|
| `/api/webhooks/*` is excluded from the middleware matcher | `src/middleware.ts:300` | The DocuSeal webhook route needs no middleware change |
| HMAC-plus-zod webhook pattern exists | `src/app/api/webhooks/lemonsqueezy/` | PR6 copies its shape |
| Public pages are matched with `startsWith` against `PUBLIC_PATHS` | `src/middleware.ts:14,84` | The entry **must be `"/sign/"` with the trailing slash**. `"/sign"` would also make `/signup` (already public) and any future `/sign…` route public by prefix |
| One global header rule, `source: "/:path*"`, sets CSP, `X-Frame-Options: DENY` and others | `next.config.ts:24-35`, `src/lib/csp.ts` | See §9.2: a later `/sign/:path*` rule overrides the same header keys for that route only |
| Module visibility and authorisation | `MODULES` in `src/app/module-nav.tsx`; `requireModuleAccess` / `requireModuleWrite` in `src/lib/authorization.ts:62,115` | The e-sign module is hidden by default and every action is gated server-side |
| Cin7 HTTP client distinguishes reads from writes | `cin7Request` in `src/cin7/http.ts:119,150` | `src/esign/**` may call it with `GET` only |
| Email sending | `sendEmail` in `src/lib/email/resend.ts:26` | PR4 reuses it; production email stays OFF |
| Only storage bucket is the public `org-logos` | — | PR3 adds a new **private** bucket |
| Migrations on `main` end at `0125`; `0126`–`0129` are in use on in-flight branches | `supabase/migrations/` across `origin/*` | PR3's number must be **reserved by the migration-stream owner** (CLAUDE.md principle 11) |

### 3.2 DocuSeal behaviour observed in Phase 0 (test mode, 2–3 Dec 2026)

Labels: **VERIFIED** = observed live in test mode; **DOCUMENTED** = vendor statement or docs only.

| Behaviour | Status | Design consequence |
|---|---|---|
| Create a submission from a PDF; `external_id` and metadata echoed unchanged; lookup by `external_id` works | VERIFIED | `external_id` = request UUID is the reconciliation key |
| **Create is not idempotent**: the same `external_id` twice gives two submissions | VERIFIED | Claim the row before create; reconcile by `external_id` after an ambiguous failure; archive any extra (§5.1) |
| Browser sign and decline; audit log carries IP, browser and the view → start → complete chain | VERIFIED | Audit log is stored as evidence |
| Signed PDF has an `adbe.pkcs7.detached` signature (DocuSeal LLC, Netrust CA) that fails after a 1-byte change; repeat downloads are byte-identical | VERIFIED | Signature check and hash stored with the document |
| Audit log contains SHA-256 of the original and signed PDFs, and both matched our own files | VERIFIED | Ingest compares the audit-log original hash with the stored original PDF hash |
| **API completion** is possible and marked "completed via API" with no IP or browser data | VERIFIED | API completion is never valid acceptance → `rejected_api_completion` |
| **Expired and archived submissions can still be completed through the API** | VERIFIED | Expired, archived and superseded are terminal in Toolbox; any later completion → `needs_review` |
| Webhooks: header `X-Docuseal-Signature: <ts>.<hex HMAC-SHA256(full whsec_ secret, "<ts>.<raw body>")>` | VERIFIED (genuine test-mode delivery, after the webhook was saved under **test** mode) | 300 s tolerance, constant-time compare. Test-mode and live-mode webhooks and secrets are **separate** |
| Email 2FA in embedded mode: code gate before the document, re-shown after reload | VERIFIED | Default signer verification |
| Wrong 2FA code rejected | **Not evidenced** by the API | Re-test in PR5 |
| Per-client custom CSS via `data-custom-css` | VERIFIED | Colour tokens only, rendered into a fixed CSS template (§9.3) |
| Per-client `data-logo` | PARTIAL (shown on the 2FA screen only) | Toolbox page header carries the org identity regardless |
| Embed script origin `https://cdn.docuseal.com/js/form.js` | VERIFIED (used in Phase 0) | Other origins the component needs are captured in PR5, not assumed here |
| One Pro account may serve many clients; no per-client seat | DOCUMENTED (vendor, 2 Dec) | Decision 1 |
| Test mode shows a "Developer Sandbox" banner and stamps evidence "NOT LEGALLY BINDING" | VERIFIED | Sandbox evidence is never presented as legal acceptance |

### 3.3 Cin7 quotation

- Cin7 has **no print or render endpoint**: only sale attachments and template metadata.
- The corrected Spark Demo template produced SO-00785 with a printed grand total of R250, matching
  Cin7 (VERIFIED). The old template (unfilled `«QuoteNumber»`, printed Total 125 vs 250) and an
  invoice-type template (all zeros) both FAIL and become negative fixtures in PR2.
- The PDF's internal dates come from the Word template, so the PDF alone cannot be bound to a
  quote revision. Binding is done by the commercial hash at send time and the re-check at
  completion (decision 8).
- The corrected Demo template shows a real company's VAT, registration and bank details, so it
  **must not be uploaded to DocuSeal**. A Spark-owned sandbox template with fictitious letterhead
  is a G0 prerequisite (§12).

## 4. Architecture

### 4.1 Components

```mermaid
flowchart LR
  subgraph Toolbox["Toolbox (Next.js, server-side unless marked)"]
    UI["E-sign module UI<br/>src/app/esign (PR8)"]
    ACT["Server actions<br/>src/app/esign/actions.ts (PR4)"]
    SEND["Send orchestrator<br/>src/esign/send.ts"]
    QV["Quote validation + hashes<br/>src/esign/quote/* (PR2)"]
    SM["State machine + ingest<br/>src/esign/state-machine.ts (PR6)"]
    PORT["SigningProvider interface<br/>src/esign/provider.ts (PR1)"]
    DSA["DocuSeal adapter<br/>src/esign/docuseal/* (PR1)"]
    PAGE["Public signing page<br/>/sign/[token] (PR5)"]
    WH["Webhook route<br/>/api/webhooks/docuseal (PR6)"]
    POLL["Reconcile poller<br/>/api/esign-reconcile (PR7)"]
  end
  DB[("Supabase: esign_* tables<br/>+ private bucket (PR3)")]
  CIN7["Cin7 Core API<br/>GET only"]
  DS["DocuSeal API"]
  MAIL["sendEmail (Resend)"]

  UI --> ACT --> SEND
  SEND --> QV --> CIN7
  SEND --> PORT
  SEND --> MAIL
  PAGE --> QV
  PAGE --> PORT
  WH --> SM
  POLL --> SM
  SM --> QV
  SM --> PORT
  PORT --> DSA --> DS
  SEND & SM & PAGE & UI --> DB
```

### 4.2 Code layout and boundaries

```
src/esign/
  provider.ts            # SigningProvider interface + provider-neutral types (no vendor imports)
  registry.ts            # returns the configured provider; the only place that names an adapter
  docuseal/              # client, adapter, webhook-signature, types — the only DocuSeal-aware code
  quote/                 # contract, normalize, validate, canonical-hash, pdf-match — no provider imports
  send.ts  state-machine.ts  ingest.ts  evidence.ts  tokens.ts  email.ts  guards.ts
```

Boundary rules, each enforced by an automated import test added in PR1 and extended as
directories appear:

1. Nothing outside `src/esign/docuseal/` imports from it, except `src/esign/registry.ts`.
2. `src/esign/quote/**` imports nothing from `src/esign/docuseal/**` or `src/esign/provider.ts`.
3. `src/esign/**` does not import `src/newquip/**`, `src/lib/newquip-quotes/**`, or any Cin7 write
   module (`sale-quote-write`, `markSaleShipped`, `updateSaleShipBy`, and any module whose calls to
   `cin7Request` pass a non-GET method).
4. Every file under `src/esign/**` that touches credentials starts with `import "server-only"`.
5. No `src/esign/**` code converts a quote into an order or writes to `quotes.status`.

### 4.3 Provider-neutral interface (PR1 contract)

Sketch only; PR1 finalises names and types.

```ts
export type ProviderCapabilities = {
  embeddedSigning: boolean;
  emailOtp: boolean;
  signedWebhooks: boolean;
  lookupByExternalId: boolean;
  distinguishesApiCompletion: boolean; // required: see §6
  auditLogWithDocumentHashes: boolean;
};

export interface SigningProvider {
  readonly id: "docuseal";                     // union widens when another adapter is added
  readonly capabilities: ProviderCapabilities;
  createEnvelope(input: CreateEnvelopeInput): Promise<EnvelopeRef>;          // never sends provider email
  getEnvelope(ref: EnvelopeRef): Promise<EnvelopeSnapshot>;                  // normalised status + events
  findByExternalId(externalId: string): Promise<EnvelopeSnapshot[]>;         // returns ALL matches
  archiveEnvelope(ref: EnvelopeRef): Promise<void>;
  getSignerSession(ref: EnvelopeRef): Promise<SignerSession>;                // embed URL, server-side only
  fetchEvidence(ref: EnvelopeRef): Promise<{ signedPdf: Buffer; auditLog: Buffer }>;
  verifyWebhook(rawBody: Buffer, headers: Headers, now: Date): WebhookVerification; // pure, no I/O
  parseWebhook(rawBody: Buffer): ProviderEvent;                              // only after verification
}
```

Normalised envelope status: `pending | viewed | completed | declined | expired | archived`, plus
`completion: "signer" | "api" | null` and an ordered event list. Toolbox semantics (accepted,
needs review, superseded and so on) live only in the Toolbox state machine, never in an adapter.

**Switching provider (e.g. NomaSign).** A new adapter implements `SigningProvider` and declares
its capabilities. Sending is blocked if a capability that this design depends on is `false`
(email OTP, signed webhooks or a reliable poll, lookup by external ID, API-completion
detection, audit log with document hashes). Requests already in flight stay bound to the
provider recorded on their row (`provider` column, PR3), so both adapters can run side by side
during a switch. Nothing in `quote/`, the state machine, the tables or the UI changes.

## 5. Data flows

### 5.1 Send (PR4)

1. `requireModuleWrite` for the e-sign module; feature flag and sandbox guards (§10) checked.
2. Fresh Cin7 `GET /sale`; validate against the quote contract and status policy (PR2).
3. Obtain the PDF: the selected Cin7 sale attachment, or an uploaded Cin7-printed PDF.
4. Run the PDF matcher. **Any FAIL or UNVERIFIED check blocks the send. There is no override.**
5. Build the normalised snapshot (allow-listed fields only; `AverageCost`, COGS and internal
   fields dropped) and compute the commercial SHA-256 (canonical JSON, `LastModifiedOn`
   excluded) and the original-PDF SHA-256.
6. **Claim**: insert the `esign_requests` row in `claimed` with a new request UUID. The partial
   unique index (one active request per org, sale and commercial hash) makes a double click or
   a concurrent send fail on the second insert.
7. `createEnvelope` with `send_email: false`, `require_email_2fa: true`, `external_id` = request
   UUID, metadata `{ org_id, request_id }`.
8. On success, store provider IDs and move to `sent`. On an **ambiguous** failure (timeout,
   5xx, network), `findByExternalId`: exactly one match → adopt it; none → mark the claim
   failed and allow a retry; more than one → keep the earliest, archive the rest, record it.
9. Issue a signing token (§9.1) and email the **Toolbox** link with `sendEmail`. A provider
   signing URL is never emailed.

### 5.2 Signing page (PR5)

1. Hash the token from the path and look it up. Not found, expired, or request not in
   `sent`/`viewed` → one generic "link not available" page (no distinction an attacker can
   probe).
2. Fresh Cin7 `GET /sale` and commercial-hash comparison. Changed → `superseded`, archive the
   envelope, show "this quotation has changed".
3. Render the org header and colour tokens; obtain the signer session server-side and render
   the embed. The embed URL is a per-signer bearer credential: it necessarily reaches the
   signer's browser as the component's `data-src`, but never appears in a Toolbox URL, an email,
   a log line or an analytics event. Email 2FA is the second factor protecting it.
4. Record `viewed` (first view only).

### 5.3 Webhook (PR6)

1. Read the raw body; `verifyWebhook` (HMAC, 300 s window, constant-time). Failure → 401, no
   writes beyond a rate-limited rejection counter.
2. Insert the dedup key (`provider|event_type|object_id|timestamp`) into `esign_webhook_events`.
   Duplicate → 200 and stop.
3. **Re-read** the envelope from the provider API. The webhook body is a hint, never the source
   of truth.
4. Map to a request by `external_id`, then **cross-check** the org in provider metadata against
   the row's org. Mismatch → `needs_review` and a security event; no other change.
5. Apply the state machine (§6).
6. On completion that reaches `accepted` or `needs_review`: fetch evidence, store it in the
   private bucket, verify the PDF signature, and check the audit-log original hash equals the
   stored original-PDF hash. Any evidence failure → `needs_review`.

### 5.4 Poller (PR7)

Selects non-terminal requests older than N minutes (bounded batch), re-reads each envelope and
applies exactly the same state machine as §5.3 steps 3–6. Also applies Toolbox-side expiry.

## 6. State machine

| State | Terminal | Meaning |
|---|---|---|
| `claimed` | no | Row reserved; envelope not yet confirmed |
| `sent` | no | Envelope exists; Toolbox link emailed |
| `viewed` | no | Signer opened the Toolbox page |
| `completed_pending_recheck` | no | Provider reports signer completion; Cin7 re-check and evidence pending |
| `accepted` | **yes** | Signer completion, Cin7 hash unchanged, evidence stored and verified |
| `declined` | **yes** | Signer declined |
| `expired` | **yes** | Toolbox or provider expiry reached |
| `archived` | **yes** | Cancelled by a Toolbox user |
| `superseded` | **yes** | Cin7 quote changed after send |
| `rejected_api_completion` | **yes** | Provider reports completion via API, not by the signer |
| `needs_review` | **yes** (manual) | Anything inconsistent; never auto-promoted to `accepted` |

Transition rules:

- Only these forward transitions are allowed: `claimed → sent`; `sent → viewed`;
  `sent|viewed → completed_pending_recheck | declined | expired | archived | superseded`;
  `completed_pending_recheck → accepted | needs_review`; any non-terminal → `needs_review`.
- **Terminal states never change.** A provider completion that arrives for a request already in
  `expired`, `archived` or `superseded` moves nothing; it is recorded as an event and the
  request is flagged for review (`needs_review_reason` set, state unchanged).
- Provider completion with `completion = "api"` → `rejected_api_completion`, whatever the
  current non-terminal state.
- `completed_pending_recheck → accepted` requires all of: fresh Cin7 hash equals the frozen
  hash; evidence stored; PDF signature valid; audit-log original hash equals stored hash.
  Otherwise `needs_review`.
- Transitions are applied with a compare-and-set on the current state, so a webhook and the
  poller racing on the same request produce one transition.

## 7. Data model (detail is PR3's)

| Table | Purpose | Key constraints |
|---|---|---|
| `esign_requests` | One row per send | `org_id`, `cin7_instance_id`, `sale_id`, `order_number`, unique `external_id`, `provider`, provider IDs, `state`, frozen snapshot JSON, `commercial_sha256`, `original_pdf_sha256`, matcher report, timestamps. Trigger makes snapshot and hash columns immutable. Partial unique index on `(org_id, sale_id, commercial_sha256)` where state is non-terminal |
| `esign_webhook_events` | Inbound events | Unique dedup key; verification result; processing state; no raw secrets or signing URLs |
| `esign_documents` | Stored evidence | Storage paths, SHA-256 of each object, signature-check result |
| `esign_org_settings` | Per-org config | `enabled`, `otp_mode` (default `email`), colour tokens only, no free-form CSS |
| `esign_signing_tokens` | Toolbox link tokens | SHA-256 of the token, request FK, `expires_at` |

RLS: org members may read their own org's rows; only the service role writes. Private bucket
`esign-documents/{org_id}/{request_id}/…` with no anonymous access. PR3 is applied **only to an
isolated Supabase branch database** until the owner approves anything further.

## 8. Threat model

| # | Threat | Control | PR | Test |
|---|---|---|---|---|
| T1 | Customer signs a document that does not match the Cin7 quote | Fresh GET + label-anchored matcher; any FAIL blocks; no override | PR2, PR4 | Old-template and invoice-template fixtures FAIL |
| T2 | Quote changed in Cin7 after sending | Commercial hash re-checked at page load and at completion | PR5, PR6 | Edit the Demo quote mid-flow → `superseded` |
| T3 | Org A reads or downloads org B's request or evidence | RLS; org check plus `external_id` match on every read; private bucket; no provider listing exposed | PR3, PR8 | Cross-org read and download denied |
| T4 | Forged or replayed webhook | HMAC over `ts.body`, 300 s window, constant-time compare, unique dedup key, API re-read | PR1, PR6 | Wrong secret, tampered, stale, malformed, duplicate |
| T5 | Webhook for org B's submission rewritten to claim org A | `external_id` lookup **and** metadata org cross-check | PR6 | Org-mismatch case |
| T6 | Signature obtained without the customer (API completion) | Completion source checked; API completion → `rejected_api_completion`; Toolbox has no code path that calls provider completion | PR1, PR6 | Phase 0 API-completion replay |
| T7 | Completion after cancel or expiry (provider gap, VERIFIED) | Terminal states never change | PR6 | Archive then API-complete; expire then API-complete |
| T8 | Duplicate envelopes from double click, retry or race | Claim-before-create; unique index; reconcile by `external_id` | PR3, PR4 | Concurrent send produces one envelope |
| T9 | Signing-token guessing or enumeration | 256-bit random token, stored hashed, expiry, rate limit, uniform error page, `noindex` | PR5 | Invalid/expired/superseded token cases |
| T10 | Forwarded or intercepted signing link | Email 2FA required by default | PR4, PR5 | 2FA gate shown; wrong code rejected |
| T11 | Provider API key or webhook secret leak | `server-only`; Preview env only; never logged; error bodies redacted; no key in client bundles | PR1 | Bundle grep; redaction unit test |
| T12 | CSS or HTML injection through org branding | Colour tokens validated as `#RRGGBB` and rendered into a fixed CSS template; no free-form CSS | PR3, PR8 | Injection strings rejected |
| T13 | Widening the global CSP or framing policy | CSP override for `/sign/*` only, appended after the unchanged global rule; `frame-ancestors 'none'` kept | PR5 | Exactly one CSP header on `/sign/x`; unchanged policy on another route |
| T14 | New public route exposes more than intended | `"/sign/"` (trailing slash) in `PUBLIC_PATHS`; middleware-matcher test | PR5 | `/signup` behaviour unchanged; `/signx` not public |
| T15 | Server-action module fails at runtime (`"use server"` non-function export) | Async-only exports; production-start request check | PR4, PR8 | `next build && next start` + real request |
| T16 | Sandbox build reaches real customers or uses a live key | Sandbox guards (§10) | PR1, PR4 | Non-allowlisted recipient refused; non-Demo instance refused |
| T17 | Internal cost data reaches the customer or the provider | Snapshot allow-list drops `AverageCost`, COGS; matcher reads only allow-listed fields | PR2 | Normaliser unit test |
| T18 | Provider evidence URL leaked to the browser | Evidence fetched server-side and copied to the private bucket; downloads streamed or 60 s signed URLs after org check | PR6, PR8 | Response bodies contain no provider URL |
| T19 | Personal data processed by an offshore operator | Out of pilot scope: POPIA operator agreement and cross-border basis are production-gate items | — | — |

## 9. Security detail

### 9.1 Signing tokens

32 random bytes, base64url, in the path `/sign/<token>`. Only `SHA-256(token)` is stored. A
token is bound to one request, expires with it, and stops working once the request is terminal.
It is not single-use, because the signer may reload during the 2FA step.

### 9.2 Route-scoped CSP

The installed Next.js (16.3.0) documents that when two `headers()` rules match the same path
and set the same key, **the last rule's value overrides** the earlier one
(`next/dist/docs/01-app/03-api-reference/05-config/01-next-config-js/headers.md`, "Header
Overriding Behavior"). PR5 therefore:

- leaves the global `/:path*` rule unchanged;
- appends, **after** it, a `/sign/:path*` rule that sets `Content-Security-Policy` only. The value
  is the global policy built by `src/lib/csp.ts` plus only the DocuSeal origins the embed is
  observed to need (O7). `frame-ancestors 'none'` and `X-Frame-Options: DENY` stay;
- adds a test asserting that `/sign/x` returns **exactly one** CSP header with the DocuSeal
  origins, and that any other route returns the unchanged global policy.

The ordering fails safe: if the rules were ever reordered, the global policy would win on
`/sign/*` and the embed would be blocked, not the rest of the app loosened.

### 9.3 Branding

Per-org settings hold a logo (reusing `org-logos`) and validated colour tokens. The CSS passed
to `data-custom-css` is generated from a fixed template. Toolbox's own page header carries the
org identity, because DocuSeal's `data-logo` is only VERIFIED on the 2FA screen.

### 9.4 Secrets

`DOCUSEAL_API_KEY`, `DOCUSEAL_WEBHOOK_SECRET` and `DOCUSEAL_API_BASE` (`https://api.docuseal.com`
or `https://api.docuseal.eu` only; no redirects followed) are server-only, set in Vercel
**Preview** scope only, and never logged. Activity logging uses explicit allow-listed fields
only (CLAUDE.md NewQuip guardrail applies equally here).

## 10. Feature flag and sandbox guards

- `ESIGN_ENABLED` defaults off. Off means: actions refuse, the signing page and webhook return
  404, the poller does nothing.
- The module is hidden by default through `disabled_modules`.
- While the pilot is sandbox-only, sending additionally requires all of:
  - the Cin7 instance is the Spark Demo instance (checked by stored instance ID, not by name);
  - every recipient is on `ESIGN_RECIPIENT_ALLOWLIST`;
  - the provider reports a test-mode key (see open item O1).

## 11. PR sequence

```
PR0 design record ─┬─> PR1 provider adapter ───────┐
                   └─> PR2 quote validation/hash ──┤
                       PR3 schema + private bucket ┤  (needs a reserved migration number)
                                                   ├─> PR4 send flow ─> PR5 public signing page
                                                   └─> PR6 webhook + reconcile ─> PR7 fallback poller
                                  PR4+PR5+PR6 ─> PR8 Toolbox UI ─> PR9 sandbox acceptance run
```

One branch and one worktree per PR (`~/dev/cin7core-feeder-esign-NN-<slug>`). PR1, PR2 and PR3
can run in parallel after G0. Every PR stops at PR-ready; nothing is merged or deployed without
the owner's approval. Reviews required: PR1 independent integration; PR2 financial correctness;
PR3 RLS and storage security; PR4, PR5, PR6 independent security (each crosses a credential or
public boundary); PR7 integration plus owner approval of the `vercel.json` cron (shared
infrastructure); PR8 UI and download security.

## 12. Gates

| Gate | After | Must hold |
|---|---|---|
| **G0** | PR0 | This record approved; migration number reserved for PR3; Spark-owned sandbox quote template with fictitious letterhead available in Spark Demo; sandbox recipient list agreed |
| **G1** | PR1, PR2 | Live DocuSeal test-mode contract check passes; live read-only Cin7 check passes on ≥ 5 Spark Demo quotes (discount, additional charge, No-VAT line); both defective fixtures FAIL |
| **G2** | PR3 | RLS and storage review signed off on the isolated branch database |
| **G3** | PR4, PR5, PR6 | Independent security reviews done; live sandbox run end to end with email 2FA and a genuine webhook |
| **G4** | PR9 | Acceptance pack with two-org isolation and every lifecycle case |
| **Production** | separate | Legal, POPIA and commercial sign-off; live keys; production email enabled; a customer-approved template per client; explicit owner merge and deploy approval |

G0 also does not block PR1 or PR2 (no migration, no real documents), only PR3 and PR4.

## 13. Open items

| # | Item | Blocks | Owner |
|---|---|---|---|
| O1 | **How to detect a DocuSeal test-mode key.** Phase 0 did not establish a mechanism. PR1 must find a verifiable signal (for example a documented account or mode field). If none exists, the guard falls back to Preview-only secret scoping plus a recorded owner attestation, and the design is amended to say so. Not claimed until verified | PR4 sandbox guard | PR1 (engineering) |
| O2 | Migration number for PR3 | PR3 | Migration-stream owner |
| O3 | Spark-owned sandbox quote template (fictitious letterhead) in Spark Demo | PR2 live check on real PDFs, PR4 | Owner |
| O4 | Sandbox recipient allowlist | PR4 | Owner |
| O5 | Wrong 2FA code rejection not evidenced by the API | G3 | PR5 re-test |
| O6 | Whether DocuSeal intends `data-logo` on the signing and completion screens | Cosmetic; Toolbox header covers it | Owner with DocuSeal |
| O7 | Exact DocuSeal origins for the `/sign/*` CSP | PR5 | PR5 (observed, not assumed) |
| O8 | Signer-verification policy for production (email OTP, SMS OTP with South Africa delivery unconfirmed, or other) | Production gate | Owner |
| O9 | POPIA operator agreement, cross-border transfer basis, DocuSeal Pro terms, licensing | Production gate | Owner |

## 14. What this record does not change

No source, configuration, migration, environment variable, cron, Vercel setting, Supabase
object, DocuSeal setting, Cin7 data or NewQuip file is touched by PR0.
