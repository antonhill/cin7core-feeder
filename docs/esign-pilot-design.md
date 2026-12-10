# E-sign sandbox pilot: design record (PR0)

| | |
|---|---|
| **Status** | Proposed. Awaiting owner approval (gate G0). |
| **Scope** | Controlled **sandbox** pilot only. Production is NO-GO until the production gate in §12 passes. |
| **Revision** | r7: r5 plus implementation amendments from PR1 and PR2 (§16); see §15. |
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
| 3 | Toolbox-hosted, per-organisation branded signing page | The separately deployed signing app (§9.2a) renders the org header and colour tokens, and embeds the provider form | PR5, PR8 |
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
| Public pages are matched with `startsWith` against `PUBLIC_PATHS` | `src/middleware.ts:14,84` | Not changed: the signing page is a separate app (§9.2a), so no Toolbox page becomes public. (Had it been added, `"/sign"` would also have matched `/signup` by prefix.) |
| One global header rule, `source: "/:path*"`, sets CSP, `X-Frame-Options: DENY` and others; the app deliberately loads **no third-party scripts** | `next.config.ts:4-35`, `src/lib/csp.ts` | The DocuSeal embed script must **not** run on the authenticated Toolbox origin (§9.2) |
| Supabase SSR auth cookies are readable by JavaScript (no `HttpOnly`) | `@supabase/ssr` defaults; no override in `src/` | Any third-party script on the Toolbox origin can read the session (§9.2, T20) |
| Module visibility and authorisation | `MODULES` in `src/app/module-nav.tsx`; `requireModuleAccess` / `requireModuleWrite` in `src/lib/authorization.ts:62,115` | A new `MODULES` entry is **on** for every org unless seeded into `disabled_modules` (`module-nav.tsx:428-437`, default `'{}'`); `requireModuleWrite` is a plan gate with no role check |
| Cin7 HTTP client distinguishes reads from writes | `cin7Request` in `src/cin7/http.ts:119,150` | `src/esign/**` may call it with `GET` only |
| The only sale reader shares a file with Cin7 writers | `fetchSaleDetail` at `src/cin7/sales.ts:307`; `updateSaleShipBy` (PUT) `:323`; `markSaleShipped` (POST) `:368` | Boundary is enforced by **imported symbol**, not by file (§4.2 rule 3) |
| Vercel cron invokes Production deployments only; existing cron paths are excluded from the middleware matcher | `vercel.json`; `src/middleware.ts:280-300` | The pilot (Preview) has no scheduled poller (§5.4) |
| Framework version | `next` pinned at 16.4.3 (`package.json`); the main checkout's `node_modules` is stale at 16.3.0 | Framework claims in this record are re-verified against the 16.4.3 docs in the PR that relies on them |
| Email sending | `sendEmail` in `src/lib/email/resend.ts:26` | PR4 reuses it; production email stays OFF |
| Only storage bucket is the public `org-logos` | — | PR3 adds a new **private** bucket |
| Migrations on `main` end at `0125`; `0126`–`0130` are in use on NewQuip branches and applied to the hosted project | `supabase/migrations/` across `origin/*` | PR3's number must be **reserved by the migration-stream owner** (CLAUDE.md principle 11) |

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
| **Expired and archived submissions can still be completed through the API** | VERIFIED | Expired, archived and superseded are terminal in Toolbox; a later completion leaves the state unchanged and sets `late_completion_flag` (§6) |
| API completion is marked by an `api_complete_form` entry in the submission events | VERIFIED | The adapter's positive signal for `completionSource = "api"` |
| Audit-log original and result hashes are **base64url**, not hex | VERIFIED | The adapter normalises to hex before any comparison |
| Lookup by `GET /submitters?external_id=` | VERIFIED | Implements `findByExternalId` |
| Webhook payloads carry **no event ID**; `event_type|data.id|payload timestamp` deduplicated DocuSeal's manual Resend, which arrives with a fresh valid signature | VERIFIED | Adapter dedup key. Automatic retries are not verified (O14) |
| Provider download URLs expire after about 40 minutes | VERIFIED | Evidence is copied to the private bucket at ingest |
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
- Verified read-only contract (Spark Demo, 300 sales scanned, 18 in detail): `Quote.{Status,
  Lines, AdditionalCharges, TotalBeforeTax, Tax, Total, Memo, Prepayments}`,
  `Order.SaleOrderNumber` (the quote's identity; there are no top-level `*Number` fields),
  `Terms`, `TaxCalculation`, `TaxRule`, `CustomerCurrency`, `CurrencyRate`, `Customer`,
  `CustomerID`, addresses, `LastModifiedOn`. Lines: `SKU`, `Name`, `Quantity`, `Price`,
  `Discount` (percent), `Tax`, `TaxRule`, `Total`, and `AverageCost` (excluded). The arithmetic
  identities held in every sample. `Cin7SaleDetail` (`src/cin7/sales.ts`) does not yet model
  `Quote`; PR2 extends it additively.
- **No quote date, expiry or revision field exists**, and `LastModifiedOn` changes on
  non-commercial events, so it is not a revision.
- **The sale status can already be ORDERED, INVOICED or CREDITED while `Quote.Status` still
  shows AUTHORISED.** The status policy checks both.
- Every sample was tax-**Exclusive** and ZAR. Tax-inclusive and foreign-currency quotes are
  **refused** by the PR2 contract until verified; the refusal is a send block, not a guess.
- The corrected Spark Demo template produced SO-00785 with a printed grand total of R250, matching
  Cin7 (VERIFIED). The old template (unfilled `«QuoteNumber»`, printed Total 125 vs 250) and an
  invoice-type template (all zeros) both FAIL. PR2 commits them only as **synthetic
  reproductions** (fictitious letterhead, same defects); the real PDFs are used for the local
  live check only and are never committed.
- The PDF's internal dates come from the Word template, so the PDF alone cannot be bound to a
  quote revision. Binding is done by the commercial hash at send time and the re-check at
  completion (decision 8).
- The corrected Demo template shows a real company's VAT, registration and bank details, so it
  **must not be uploaded to DocuSeal**. A Spark-owned sandbox template with fictitious letterhead
  is a G0 prerequisite (§12).
- Matcher lessons from Phase 0 that PR2 must keep: (1) checks are anchored to labels, because
  "number appears anywhere" let a wrong printed Total pass; (2) spaces and commas count as
  thousands separators only in strict 3-digit groups, because a naive regex merged adjacent
  table cells.

## 4. Architecture

### 4.1 Components

```mermaid
flowchart LR
  BROWSER["Customer browser"]
  subgraph SignApp["Signing app (separate Vercel project, different registrable domain, PR5)"]
    PAGE["Signing page<br/>no cookies, no Toolbox secrets"]
  end
  subgraph Toolbox["Toolbox (Next.js, server-side unless marked)"]
    UI["E-sign module UI<br/>src/app/esign (PR8)"]
    ACT["Server actions<br/>src/app/esign/actions.ts (PR4)"]
    SEND["Send orchestrator<br/>src/esign/send.ts"]
    RES["Internal API<br/>POST /api/esign/internal/resolve (PR5)"]
    QV["Quote validation + hashes<br/>src/esign/quote/* (PR2)"]
    SM["State machine + ingest<br/>src/esign/state-machine.ts (PR6)"]
    PORT["SigningProvider interface<br/>src/esign/provider.ts (PR1)"]
    DSA["DocuSeal adapter<br/>src/esign/docuseal/* (PR1)"]
    WH["Webhook route<br/>/api/webhooks/docuseal (PR6)"]
    POLL["Reconciliation<br/>UI action + signed /api/esign/reconcile (PR7)"]
  end
  DB[("Supabase: esign_* tables<br/>+ private bucket (PR3)")]
  CIN7["Cin7 Core API<br/>GET only"]
  DS["DocuSeal API"]
  MAIL["sendEmail (Resend)"]

  BROWSER --> PAGE
  BROWSER -. "embedded form (vendor script)" .-> DS
  PAGE -- "signed request/response (SA-2)" --> RES
  UI --> ACT --> SEND
  SEND --> QV --> CIN7
  SEND --> PORT
  SEND --> MAIL
  RES --> QV
  RES --> PORT
  WH --> SM
  POLL --> SM
  SM --> QV
  SM --> PORT
  PORT --> DSA --> DS
  SEND & SM & RES & UI --> DB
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
3. `src/esign/**` does not import `src/newquip/**` or `src/lib/newquip-quotes/**`. From `src/cin7/**`
   it may import **only an explicit allow-list of read symbols** (initially `fetchSaleDetail` and
   the read-only attachment list added in PR2, plus types). Write symbols (`updateSaleShipBy`,
   `markSaleShipped`, anything in `sale-quote-write`) are denied by name, and direct use of
   `cin7Request` from `src/esign/**` must pass `method: "GET"` literally. The test checks imported
   symbols, not files, because `src/cin7/sales.ts` holds both readers and writers.
4. Every file under `src/esign/**` except `src/esign/quote/**` (pure functions) starts with
   `import "server-only"`.
5. No `src/esign/**` code converts a quote into an order or writes to `quotes.status`.

### 4.3 Provider-neutral interface (PR1 contract)

Sketch only; PR1 finalises names and types.

```ts
export type ProviderCapabilities = {
  embeddedSigning: boolean;
  emailOtp: boolean;
  signedWebhooks: boolean;
  reliablePoll: boolean;               // status re-read by id and by external id
  lookupByExternalId: boolean;
  distinguishesApiCompletion: boolean; // required: see §6
  auditLogWithDocumentHashes: boolean;
  providerSideExpiry: boolean;
};

// Completion source is a closed union. The adapter returns "signer" ONLY on positive evidence
// (signer session data: IP, user agent, view → start → complete chain). Anything else is
// "api" or "unknown", and "unknown" fails closed exactly like "api".
export type CompletionSource = "signer" | "api" | "unknown";

export type NormalisedEvidence = {
  signedPdf: Buffer;
  auditLog: Buffer;
  originalSha256FromProvider: string | null; // hash of the original the provider says was signed
  signedSha256: string;
  signatureValid: boolean;                   // adapter-specific check (DocuSeal: PKCS#7)
  completionSource: CompletionSource;
  signerVerification: { method: "email_otp" | "sms_otp" | "none"; passedAt: string | null };
  signerSession: { ip: string | null; userAgent: string | null; viewed: boolean; started: boolean; completed: boolean };
};

export type EmbedDescriptor = {               // everything the signing page needs, no vendor names in page code
  scriptSrc: string;
  element: string;                            // e.g. "docuseal-form"
  attributes: Record<string, string>;         // includes the per-signer embed URL
  cspOrigins: { script: string[]; connect: string[]; img: string[]; frame: string[]; style: string[] };
};

export interface SigningProvider {
  readonly id: "docuseal";                     // union widens when another adapter is added
  readonly capabilities: ProviderCapabilities;
  createEnvelope(input: CreateEnvelopeInput): Promise<EnvelopeRef>;  // never sends provider email; fields as neutral page coordinates; expiry = Toolbox expiry
  getEnvelope(ref: EnvelopeRef): Promise<EnvelopeSnapshot>;          // normalised status + completionSource + events
  findByExternalId(externalId: string): Promise<EnvelopeSnapshot[]>; // returns ALL matches
  archiveEnvelope(ref: EnvelopeRef): Promise<void>;
  getEmbed(ref: EnvelopeRef, branding: BrandingTokens): Promise<EmbedDescriptor>; // server-side only
  fetchEvidence(ref: EnvelopeRef): Promise<NormalisedEvidence>;
  verifyWebhook(rawBody: Buffer, headers: Headers, now: Date): WebhookVerification; // pure, no I/O
  parseWebhook(rawBody: Buffer): ProviderEvent;                      // only after verification; yields a provider-neutral dedup key
}
```

Normalised envelope status: `pending | viewed | completed | declined | expired | archived`, plus
`completionSource` and an ordered event list. Toolbox semantics (accepted, needs review,
superseded and so on) live only in the Toolbox state machine, never in an adapter. The adapter
also owns: vendor CSS selectors for branding, the PKCS#7 signature check, audit-log parsing,
the dedup key's composition and the embed element. Field placement is passed as neutral
page coordinates, so **no provider text tags are ever placed in a client's Cin7 template**.

**Switching provider (e.g. NomaSign).** A new adapter implements `SigningProvider` and declares
its capabilities. Sending is blocked if any capability above is `false`. Requests already in
flight stay bound to the provider recorded on their row (`provider` column, PR3), so both
adapters can run side by side during a switch. Webhook routes are per provider
(`/api/webhooks/<provider>`), each a thin shell over the same ingest. `quote/`, the state
machine, the tables and the signing page code do not change; the signing-origin CSP takes its
origins from the adapter's `EmbedDescriptor`.

## 5. Data flows

### 5.1 Send (PR4)

1. `requireEsignAccess` in write mode (§7: `requireModuleWrite` + opt-in row + `ESIGN_ENABLED`),
   **plus** an org role check (owner or admin only in the pilot, because `requireModuleWrite`
   alone has no role check); sandbox guards (§10) checked.
2. Fresh Cin7 `GET /sale`; validate against the quote contract and status policy (PR2).
3. Obtain the PDF. The **Cin7 sale attachment is the default**; it is fetched server-side from
   its `DownloadUrl` with a host allow-list, no cross-host redirects, and size and time limits.
   An uploaded Cin7-printed PDF is accepted only with a recorded reason. **Every** PDF,
   attachment or upload, must pass PDF hygiene (T1a): no annotations, JavaScript, embedded
   files, optional-content layers, forms or incremental-update revisions; size, page-count and
   parse-time limits enforced. (A Cin7 attachment is any file a Cin7 user attached, so its
   source proves nothing.)
4. Run the PDF matcher. **Any FAIL or UNVERIFIED check blocks the send. There is no override.**
5. Recipient: the address is taken from the Cin7 customer's contacts where one exists. A
   different address is allowed but recorded as `recipient_source = "manual"` and shown on the
   request and in the evidence pack (T21).
6. Build the normalised snapshot (allow-listed fields only; `AverageCost`, COGS and internal
   fields dropped) and compute the commercial SHA-256 (canonical JSON, `LastModifiedOn`
   excluded) and the original-PDF SHA-256.
7. **Claim**: insert the `esign_requests` row in `claimed` with a new request UUID, and store the
   original PDF bytes in the private bucket (no-upsert). The partial unique index (one active
   request per org, Cin7 instance and sale) makes a double click or a concurrent send fail on the
   second insert. A new send for a sale with an active request is refused; the user cancels the
   old one first (`sent`/`viewed` → `archived`). A request stuck in `claimed`,
   `create_unconfirmed` or `completed_pending_recheck` cannot be cancelled, because a signature may exist; it is
   resolved by a poller run, which an owner or admin can trigger from the UI (PR8).
8. `createEnvelope` with provider email off, email OTP required, `externalId` = request UUID,
   metadata `{ org_id, request_id }`, expiry = Toolbox expiry, and signature fields as neutral
   page coordinates (the DocuSeal adapter maps these to `send_email: false`,
   `require_email_2fa: true`, `external_id`, `expire_at`).
9. On success, store provider IDs and move to `sent`. A **definite** refusal → `send_failed`.
   Definite means only HTTP 400, 401, 403 or 422 with a parseable error body; the adapter
   declares this list. **Everything else** (timeout, network, 5xx, 408, 409, 429, any other
   status, unparseable response) is ambiguous → `create_unconfirmed`, which is **non-terminal**: it
   keeps the partial unique index, so no second send for that sale is possible, and it never
   issues a signing token or email. Reconciliation (§5.1a) decides the outcome; an empty
   immediate lookup decides nothing.
10. Issue a signing token (§9.1) and email the **signing-app** link with `sendEmail`, only for a
    request in `sent` with an adopted envelope, and only by the process whose compare-and-set
    moved it to `sent` (a late create that loses the race to the reconciler issues nothing). A
    provider signing URL is never emailed.

### 5.1a Reconciling an unconfirmed create

Safety rests on one property: **a customer can only reach an envelope through a Toolbox-issued
signing token, and tokens exist only for adopted envelopes** (provider email is always off). This
holds only if the DocuSeal account sends no signer emails of its own (O13) and console access is
restricted (T22). An envelope
Toolbox has not adopted is therefore unreachable, so waiting is safe and duplicates are harmless
until archived.

1. A `create_unconfirmed` request is reconciled by `findByExternalId` (all matches; never from
   a webhook body: a webhook only triggers the same lookup). Target schedule: immediately, then
   about 1, 5 and 15 minutes. **In the pilot there is no scheduler**, so lookups after the
   immediate one happen on manual "Reconcile now" runs and on webhooks; a request may sit in
   `create_unconfirmed`, holding its sale, until someone runs reconciliation. That is safe
   (nothing is reachable) and is shown in the UI.
2. Exactly one match → adopt it → `sent` → token and email (step 10). More than one → adopt the
   earliest-created, archive the others, record the duplicate.
3. No match: stay `create_unconfirmed` until **at least 3 lookups have actually been performed,
   the first and last at least 30 minutes apart**. Only then → `send_failed`. Each lookup is
   recorded on the request.
4. The external ID is never reused: a later send is a **new** request with a new UUID. The
   sweep in §5.4 keeps looking up the external IDs of `send_failed` requests for 7 days and
   archives any envelope that appears late. It is never adopted, because no token can be
   issued for a terminal request.
5. Toolbox **never retries `createEnvelope` automatically** for the same request. Retrying is
   what creates duplicates on a non-idempotent provider.
6. A user who wants to resend before the window ends sees "confirming with the signing
   provider". An owner or admin can run reconciliation immediately from the UI (PR8). Cancelling
   a `create_unconfirmed` request is refused, because the envelope may exist.

### 5.2 Signing page (PR5)

Each step names **where** it runs: the signing app (SA) or Toolbox's internal `resolve`
operation (TB). The signing app never touches Cin7, DocuSeal or the database.

1. **SA:** receives `GET <signing-app>/<token>`; responds with `Cache-Control: no-store`,
   `noindex`, `Referrer-Policy: no-referrer`; calls `resolve` with the token, client IP and user
   agent (SA-2).
2. **TB:** rate limits per token, per client IP and per key, in **Toolbox's** database
   (counter table, §7); the signing app may add a Vercel firewall rule on its own project as
   defence in depth. Hash the token and look it up. Not found, expired, or request not in
   `sent`/`viewed` → the uniform refusal; **SA** shows one generic "link not available" page.
3. **TB:** Cin7 re-check, at most once per token per cooldown window (so reloads and link
   scanners do not drain the org's shared Cin7 rate budget): fresh `GET /sale`, **full contract
   and status policy, then hash comparison**. Changed or failing policy → `superseded` and an
   envelope archive, refusal code "quote changed". **A Cin7 GET failure (timeout, 429, rate
   coordinator busy) → refusal code "try again later", never `superseded` or `needs_review`.**
4. **TB:** `getEmbed` from the provider; returns `{ branding, embed, expiresAt }`, signed (SA-2).
5. **SA:** verifies the response signature, renders the org header and colour tokens and the
   `EmbedDescriptor`. The embed URL is a per-signer bearer credential: it necessarily reaches
   the signer's browser, but never appears in a URL, an email, a log line or an analytics event.
   Email 2FA is the second factor protecting it.
6. `viewed` is recorded from the provider's own view event (via §5.3/§5.4), **not** from the
   page GET, so email link scanners do not create false views.

The token is in the signing app's URL path, so it appears in that project's request logs. This
is accepted for the sandbox and noted for the production gate.

### 5.3 Webhook (PR6)

1. Read the raw body; `verifyWebhook` (HMAC, 300 s window, constant-time). Failure → 401 and a
   log line with no body; **no database write** from unauthenticated traffic.
2. Upsert the adapter's dedup key into `esign_webhook_events`. If the existing row's
   `processing_state` is `done` → 200 and stop. Otherwise (new, or a previous attempt failed
   part-way) process it; the compare-and-set in §6 makes reprocessing safe. Mark `done` only
   after step 6 succeeds; on failure return 5xx so the provider retries.
3. **Re-read** the envelope from the provider API. The webhook body is a hint, never the source
   of truth.
4. Map to a request by `external_id`. **No matching request** (a submission Toolbox did not
   create, on the shared account) → record and ignore, 200. Match found → **cross-check** the
   org in provider metadata against the row's org. Mismatch → `needs_review` and a security
   event; no other change.
5. Apply the state machine (§6).
6. On provider completion: fetch `NormalisedEvidence`, store it in the private bucket
   (no-upsert), and evaluate the acceptance conditions in §6.

Whether DocuSeal retries re-sign with a fresh timestamp is **unverified**. If retries reuse the
original timestamp they fail the 300 s window after five minutes; the poller (§5.4) is then the
recovery path. PR6 verifies this.

### 5.4 Poller (PR7)

Selects non-terminal requests older than N minutes (bounded batch), re-reads each envelope and
applies exactly the same state machine as §5.3 steps 3–6. It also applies Toolbox-side expiry,
and moves stale `claimed` rows (the process died between claim and the create call's outcome;
"stale" means older than the adapter's maximum create timeout plus a margin, so a slow but live
create is never overtaken) to `create_unconfirmed`, which is then reconciled under §5.1a. A separate
bounded sweep runs `findByExternalId` for `send_failed` requests from the last 7 days and for requests with
recorded duplicates, and archives **only envelopes that are not the request's adopted
envelope**. The adopted envelope of an `accepted`, `declined` or `needs_review` request is
never archived.

**Authentication: dedicated and scoped. `CRON_SECRET` is never accepted.** `CRON_SECRET` is
shared by every existing cron route; anyone holding it could already trigger sync and deletion
jobs, so the e-sign route must neither reuse it nor widen what it unlocks.

- **Credential.** A dedicated `ESIGN_RECONCILE_SECRET` (≥ 32 random bytes), server-only,
  branch-scoped in Preview, with a key ID so two keys can be live during rotation. Used by
  nothing else.
- **Request signing, not a bearer token.** The caller sends `X-Esign-Key-Id`,
  `X-Esign-Timestamp`, `X-Esign-Nonce` (128-bit random) and
  `X-Esign-Signature = hex(HMAC-SHA256(secret, "POST\n/api/esign/reconcile\n<ts>\n<nonce>\n<sha256(body)>"))`.
  The route accepts only `POST` with an empty body, checks ±60 s skew, compares in constant
  time, and inserts the nonce into `esign_reconcile_nonces` (unique; rows expire after
  10 minutes). A replayed nonce is refused.
- **Scope.** The route does one thing: run one bounded reconciliation batch. It takes no
  parameters (no org, request or provider ID can be named by the caller), returns only counts,
  and cannot send, create, cancel or accept anything that the state machine would not already
  do. A run lock (advisory lock or lease row) stops overlapping runs.
- **Failure behaviour.** Any authentication failure → 401 with no body and no database write
  except the nonce insert, which happens only after the signature verifies.
- **Path and middleware.** Exactly `/api/esign/reconcile` (and, in PR5, exactly
  `/api/esign/internal/`) is added to the middleware matcher exclusion, never an `api/esign`
  prefix: later session-authenticated e-sign routes (such as PR8 downloads) must keep the
  user-session middleware (shared infrastructure; included in PR7's and PR5's reviews).

**Triggers.**

- **Pilot (Preview):** an owner/admin "Reconcile now" action in the Toolbox UI (PR8). It calls
  the reconciliation **function** directly, server-side, under the user's session and role
  check, **for the caller's org only**, with a per-org cooldown. It never goes through the HTTP route and needs no secret.
- **Scheduled, at the production gate:** Vercel cron can only send `Authorization: Bearer
  $CRON_SECRET`, so it **cannot** be the scheduler for this route. The scheduler must be one
  that can sign requests, for example Supabase `pg_cron` + `pg_net` with the secret in Supabase
  Vault, or a scheduled GitHub Actions workflow with the secret in an environment secret. This
  is chosen and approved at the production gate (O17). No `vercel.json` change is made in the
  pilot.

G3 and G4 must show convergence through both the webhook and a manual reconciliation run, plus
route tests: missing, stale, wrong and replayed signatures refused, and `CRON_SECRET` refused.

## 6. State machine

| State | Terminal | Meaning |
|---|---|---|
| `claimed` | no | Row reserved; create call not yet answered |
| `create_unconfirmed` | no | Create call failed ambiguously; envelope may or may not exist; under reconciliation (§5.1a); no token issued |
| `sent` | no | Envelope adopted; signing-app link emailed |
| `viewed` | no | The provider reports the signer viewed the form (not a page GET; §5.2 step 4) |
| `completed_pending_recheck` | no | Provider reports signer completion; Cin7 re-check and evidence pending |
| `accepted` | **yes** | Signer completion, Cin7 hash unchanged, evidence stored and verified |
| `declined` | **yes** | Signer declined |
| `expired` | **yes** | Toolbox or provider expiry reached |
| `archived` | **yes** | Cancelled by a Toolbox user |
| `superseded` | **yes** | Cin7 quote changed after send |
| `rejected_api_completion` | **yes** | Provider completion whose source is not positively the signer |
| `send_failed` | **yes** | Definite create refusal, or no envelope found across the whole reconciliation window; the user may send a new request |
| `needs_review` | **yes** | Anything inconsistent. Never becomes `accepted` (see "Review" below) |

Allowed transitions (anything not listed is refused):

| From | To |
|---|---|
| `claimed` | `sent`, `send_failed` (definite refusal only), `create_unconfirmed`, `needs_review` |
| `create_unconfirmed` | `sent` (envelope adopted), `send_failed` (only after the full window), `needs_review` |
| `sent` | `viewed`, `completed_pending_recheck`, `rejected_api_completion`, `declined`, `expired`, `archived`, `superseded`, `needs_review` |
| `viewed` | `completed_pending_recheck`, `rejected_api_completion`, `declined`, `expired`, `archived`, `superseded`, `needs_review` |
| `completed_pending_recheck` | `accepted`, `rejected_api_completion`, `needs_review` |

**Acceptance (fail closed).** `completed_pending_recheck → accepted` requires **all** of these,
evaluated on a provider re-read at the moment of the transition:

1. `completionSource === "signer"`. `"api"` → `rejected_api_completion`; `"unknown"` →
   `needs_review`.
2. Evidence shows a passed signer verification matching the request's required method (email
   OTP by default), with a `passedAt` timestamp taken from a provider event. **`passedAt` is
   never inferred from configuration** (for example from `require_email_2fa` having been set).
   Phase 0 saw `send_2fa_email` → `email_verified` → `view_form` in the audit events; that the
   API exposes this reliably for every completion is a G1 check (O15).
3. Evidence shows the signer session chain (view → start → complete) with IP and user agent.
4. Fresh Cin7 `GET /sale` passes the full contract and status policy, and its commercial hash
   equals the frozen hash.
5. Evidence stored in the private bucket; `signatureValid`; provider original-PDF hash equals
   the stored original-PDF hash (both normalised to hex).

**Transient failures are not evidence.** A failure to *obtain* an input (Cin7 GET, provider
re-read, evidence fetch, bucket write: timeout, 429, 5xx, network) leaves the request in
`completed_pending_recheck` for the webhook retry or the poller. The webhook returns 5xx and
leaves the event not `done`. `needs_review` is reserved for **definite negative evidence**: a
completed check that failed. Each condition has a dedicated failing test in PR6, and each
transient case has a test showing the state is unchanged.

**Late events.** **Terminal states never change.** A provider event for a request in **any**
terminal state moves nothing. It is stored in `esign_webhook_events`, and any provider
completion arriving for a terminal request other than `accepted` sets `late_completion_flag`
for the UI. That flag (and `updated_at`) is the only column the trigger allows to change on a
terminal row.

**Review.** `needs_review` has no outgoing transition. A reviewer may record an outcome
annotation (who, when, note) for audit, but the state stays `needs_review`. If the customer
still wishes to accept, the user sends a **new** request. This keeps "accepted" reachable only
through the automatic, fully-checked path.

**Concurrency.** Transitions are compare-and-set on the current state, so a webhook and the
poller racing on the same request produce one transition.

## 7. Data model (detail is PR3's)

| Table | Purpose | Key constraints |
|---|---|---|
| `esign_requests` | One row per send | `org_id`, `cin7_instance_id`, `sale_id`, `order_number`, unique `external_id`, `provider`, provider IDs, `state`, `recipient_email`, `recipient_source`, `required_verification`, frozen snapshot JSON, `commercial_sha256`, `original_pdf_sha256`, matcher report, `late_completion_flag`, timestamps. Trigger makes snapshot, hash, recipient and verification columns immutable and enforces the §6 transition table. Partial unique index on `(org_id, cin7_instance_id, sale_id)` where state is non-terminal |
| `esign_webhook_events` | Inbound events | Unique dedup key; verification result; `processing_state`; no raw secrets or signing URLs |
| `esign_documents` | Stored evidence (original PDF, signed PDF, audit log) | Storage paths, SHA-256 of each object, signature-check result. **Insert-only**: update and delete refused by trigger |
| `esign_review_notes` | Reviewer annotations on `needs_review` | Insert-only |
| `esign_org_settings` | Per-org config | `enabled`, `otp_mode` (default `email`), colour tokens only, no free-form CSS |
| `esign_signing_tokens` | Signing-link tokens | SHA-256 of the token, request FK, `expires_at` |
| `esign_internal_nonces` | SA-3 replay store for the internal API | Unique `(key_id, nonce)`; `expires_at` = insert + 10 min |
| `esign_reconcile_nonces` | §5.4 replay store for the reconcile route | Unique `(key_id, nonce)`; `expires_at` = insert + 10 min |
| `esign_rate_limits` | Per-token, per-IP and per-key counters for `resolve` (SA-4, T9) | Unique `(scope, subject_hash, window_start)`; no raw IPs or tokens, only hashes |
| `esign_reconcile_lease` | Single-row run lock for reconciliation | One row; `holder`, `expires_at`; taken by compare-and-set |
| `esign_create_lookups` | One row per reconciliation lookup of a `create_unconfirmed` request (§5.1a step 3) | Insert-only |

All of these are service-role only (RLS enabled, no policies for anon or authenticated). Expired
nonce, counter and lease rows are removed **globally** (not per org) in bounded batches by
every `resolve` call, every reconcile-route call and every reconciliation run, so they stay
small between the pilot's manual runs and no extra cron is needed. PR3 creates **every** e-sign table, including these, so the pilot needs no second e-sign
migration.

**RLS.** Org members may read their own org's rows; only the service role writes. Storage:
private bucket `esign-documents/{org_id}/{request_id}/…`; `storage.objects` policies grant **no**
anon or authenticated access at all (downloads are served by the server after the org check,
§8 T18); objects are written with no-upsert.

**Module visibility: opt-in, default hidden for every org, existing and new.** The existing
`disabled_modules` mechanism is opt-*out* (default `'{}'` = every module on), and `MODULES` is
read directly by several screens (home tiles `src/app/page.tsx`, the onboarding tour
`src/app/tour-steps.ts`, the member module picker `src/app/settings/members/`, the admin toggle
list `src/app/admin/page.tsx`), so any `MODULES` entry would appear for every org. E-sign
therefore follows the existing precedent of `SOLUTION_BUILDER_MODULE` and `DIAGNOSTICS_MODULE`
(`src/app/module-nav.tsx:589-595`):

- E-sign is **not** added to `MODULES`. It has its own `ESIGN_MODULE` config, and its nav link is
  rendered only when the org has an `esign_org_settings` row with `enabled = true`. No home
  tile, tour step, member-picker entry or admin module toggle is created for it. No row (the
  state of every existing org and every org created later) means hidden; nothing has to be
  remembered at org creation, because absence is the hidden state.
- `esign_org_settings.enabled` is written only by the service role through a Spark super-admin
  action (PR8). Org admins cannot enable it, and `disabled_modules` has no effect on it.
- `requireModuleAccess` allows hrefs that are not in `MODULES` (`src/lib/authorization.ts:58-60`),
  so it is **not** the gate. Every e-sign server action, route and page calls
  `requireEsignAccess` (PR4): an authenticated org member, **plus** the opt-in row check,
  **plus** `ESIGN_ENABLED`, and in write mode `requireModuleWrite`'s plan check and the role
  check (§5.1 step 1). Hiding is enforced on the server, not only in the nav.
- Tests (PR3/PR8): a newly created org cannot see or call e-sign; an existing org without a row
  cannot; an org with `enabled = false` cannot; changing `disabled_modules` does not reveal it;
  home tiles, tour, member picker and admin toggles never list it.

**Retention and deletion (O10, owner decision 2026-12-03: retention-aware).** Signed evidence
is protected by a time-bound **retention hold**, not by blocking organisation deletion
outright, so normal organisation deletion and expired-trial cleanup keep working.

- **Hold columns** on `esign_requests`: `evidence_retain_until` (timestamptz, null = no hold)
  and `legal_hold` (boolean, default false). The trigger allows `evidence_retain_until` to go
  from null to a value, or later, but never earlier; only the release function (below) shortens it.
- **When a hold starts.** The first time a signed PDF or audit log is stored for a request, the
  hold is set from the singleton `esign_retention_policy` row (written only by migration or the
  service role): **test-mode** evidence (every pilot row) → stored time + **30 days**;
  **live-mode** evidence → `'infinity'` until the owner sets the production retention period
  (production gate). Requests that never produced provider evidence (`send_failed`, `expired`,
  `archived` before signing, and so on) carry no hold, so their rows and original PDFs go with the org as
  normal.
- **Database backstop.** `esign_requests` and `esign_documents` delete triggers refuse a delete
  while `legal_hold` is true or `evidence_retain_until > now()`. Organisation deletion
  cascades through `esign_requests`, so a held row makes the whole `DELETE FROM organizations`
  statement fail and roll back: the database is never left half-deleted. `esign_documents`
  remains insert-only for direct statements: following the existing append-only precedent
  (`0107` `project_append_only_guard`, `0129` `org_member_module_audit_append_only`), a delete is
  accepted only when the parent `organizations` row no longer exists (that is, inside the
  organisation-deletion cascade) **and** the parent request holds no hold.
- **Pre-check before any side effect.** `deleteOrganizationById` first calls a read-only,
  service-role-only `esign_org_retention_blockers(org_id)` and, if anything is held, returns
  `{ ok: false, retained: true, error: "Signed e-sign evidence is retained until <date>" }`
  **before** it touches `org-logos`. Every org without e-sign rows (every org today) takes
  exactly the current path.
- **Expired-trial cron** already records a result per org and carries on. A held org is
  reported as `skipped_retention`, other orgs are deleted as before, and the held org is deleted
  on the first daily run after its hold lapses (at most 30 days for pilot data, versus the
  14-day trial grace).
- **Storage.** After the database delete succeeds, `deleteOrganizationById` removes
  `esign-documents/{org_id}/…` (best effort, like logos) and logs only a count of failures. A
  service-role orphan sweep (PR3 function, run from the reconciliation path) removes objects
  whose request row no longer exists. No anon or authenticated delete policy exists on the
  bucket.
- **Releasing a hold early** (a legal request, or data stored in error) is a Spark super-admin
  action with AAL2, a recorded reason and an audit row (PR8). It only shortens or clears the
  hold; deletion then follows the normal path. Org admins cannot change holds, and
  `legal_hold` can only be set or cleared by the same super-admin action.
- **Tests (PR3):** an org with no e-sign rows deletes exactly as before; a held org is refused
  by the pre-check before any logo is removed; a held org deleted with direct SQL rolls back
  completely; a lapsed hold cascades and removes storage; the cron skips a held org and still
  deletes the others; `legal_hold` blocks regardless of date; the hold cannot be shortened by an
  ordinary update; direct deletes of `esign_documents` are refused.

PR3 is applied **only to an isolated Supabase branch database** until the owner approves
anything further.

## 8. Threat model

| # | Threat | Control | PR | Test |
|---|---|---|---|---|
| T1 | Customer signs a document that does not match the Cin7 quote | Fresh GET + label-anchored matcher; any FAIL blocks; no override | PR2, PR4 | Old-template and invoice-template fixtures FAIL |
| T1a | Crafted upload whose extracted text passes the matcher but whose rendering differs (hidden text, layers, annotations, incremental updates), or a hostile PDF that exhausts the parser. **Residual limits are listed in §16.2** | Cin7 attachment by default; upload needs a recorded reason; PDF hygiene rejects annotations, JavaScript, embedded files, optional content, forms, >1 revision; size, page and parse-time limits | PR2, PR4 | One fixture per rejected feature; oversized and slow-parse fixtures |
| T2 | Quote changed, voided or converted in Cin7 after sending | Full contract, status policy and hash re-checked at page load and at acceptance; GET failure is "retry", not "changed" | PR5, PR6 | Edit the Demo quote mid-flow → `superseded`; simulated 429 leaves state unchanged |
| T3 | Org A reads or downloads org B's request or evidence | RLS; org check plus `external_id` match on every read; private bucket; no provider listing exposed | PR3, PR8 | Cross-org read and download denied |
| T4 | Forged or replayed webhook | HMAC over `ts.body`, 300 s window, constant-time compare, unique dedup key, API re-read | PR1, PR6 | Wrong secret, tampered, stale, malformed, duplicate |
| T5 | Webhook for org B's submission rewritten to claim org A | `external_id` lookup **and** metadata org cross-check | PR6 | Org-mismatch case |
| T6 | Signature obtained without the customer (API completion), or without the second factor | Acceptance requires positive `completionSource === "signer"`, a passed verification event and the signer session chain; `"unknown"` fails closed; Toolbox has no code path that calls provider completion | PR1, PR6 | API-completion replay; `unknown` source; evidence missing the 2FA event; each → not `accepted` |
| T7 | Completion after cancel or expiry (provider gap, VERIFIED) | Terminal states never change | PR6 | Archive then API-complete; expire then API-complete |
| T8 | Duplicate envelopes from double click, retry or race | Claim-before-create; unique index; reconcile by `external_id` | PR3, PR4 | Concurrent send produces one envelope |
| T9 | Signing-token guessing, enumeration, or reload abuse draining the org's Cin7 budget | 256-bit random token, stored hashed, expiry, named rate limiter, per-token Cin7 cooldown, uniform error page, `noindex`, `no-store` | PR5 | Invalid/expired/superseded token cases; repeated reloads make ≤ 1 Cin7 call per window |
| T10 | Forwarded or intercepted signing link | Email 2FA required by default | PR4, PR5 | 2FA gate shown; wrong code rejected |
| T11 | Provider API key or webhook secret leak | `server-only`; Preview env only; never logged; error bodies redacted; no key in client bundles | PR1 | Bundle grep; redaction unit test |
| T12 | CSS or HTML injection through org branding | Colour tokens validated as `#RRGGBB` and rendered into a fixed CSS template; no free-form CSS | PR3, PR8 | Injection strings rejected |
| T13 | Widening the Toolbox CSP or framing policy | Toolbox CSP unchanged; the signing app has its own strict CSP (SA-1); `frame-ancestors 'none'` on both | PR5 | Toolbox routes return the unchanged policy; signing app returns its own policy |
| T14 | New unauthenticated Toolbox surface exposes more than intended | No new public Toolbox page; the only new unauthenticated Toolbox routes are the signed internal API (SA-2..SA-4), the signed reconcile route (§5.4) and the provider webhook, each with its own authentication and matcher exclusion | PR5–PR7 | Each route refuses unauthenticated, Toolbox-session and other-secret requests |
| T15 | Server-action module fails at runtime (`"use server"` non-function export) | Async-only exports; production-start request check | PR4, PR8 | `next build && next start` + real request |
| T16 | Sandbox build reaches real customers or uses a live key | Sandbox guards (§10) | PR1, PR4 | Non-allowlisted recipient refused; non-Demo instance refused |
| T17 | Internal cost data reaches the customer or the provider | Snapshot allow-list drops `AverageCost`, COGS; matcher reads only allow-listed fields | PR2 | Normaliser unit test |
| T18 | Provider evidence URL leaked to the browser | Evidence fetched server-side and copied to the private bucket; downloads streamed or 60 s signed URLs after org check | PR6, PR8 | Response bodies contain no provider URL |
| T19 | Personal data processed by an offshore operator | Out of pilot scope: POPIA operator agreement and cross-border basis are production-gate items | — | — |
| T20 | Vendor script (supply-chain compromise or component XSS) runs with a Toolbox user's session, reading the JS-readable Supabase cookies or calling server actions | Separately deployed signing app on a different registrable domain, with no Toolbox cookies, secrets, actions or Supabase client (SA-1); the Toolbox origin keeps "no third-party scripts" | PR5 | Signing app sets no cookies and references no forbidden secret; Toolbox origin CSP unchanged; internal API refuses session cookies and `Origin`-bearing requests |
| T24 | Abuse of the internal signing API: forged calls, replay, scope creep, token enumeration, or a compromised signing app | SA-2 request and response signing with a dedicated rotatable key; SA-3 ±60 s window and stored nonces; SA-4 single operation, caller cannot name any ID, minimal output, uniform refusals, per-token/IP/key rate limits | PR5 | SA-6 test list |
| T25 | Reconciliation route abuse, or reuse of the shared `CRON_SECRET` | Dedicated signed `ESIGN_RECONCILE_SECRET`, nonce replay store, no parameters, bounded batch, run lock; `CRON_SECRET` refused (§5.4) | PR7 | Missing, stale, wrong, replayed and `CRON_SECRET` requests refused |
| T26 | Duplicate or orphan envelopes after an ambiguous create | `create_unconfirmed` holds the sale; reconciliation window before `send_failed`; no automatic re-create; tokens only for adopted envelopes; late envelopes archived (§5.1a) | PR4, PR7 | Timeout after a successful create → one envelope adopted, one email; empty first lookup does not end the request |
| T21 | Insider records acceptance on the customer's behalf (sends to their own address) | Recipient from Cin7 customer contacts by default; manual address recorded and shown in UI and evidence; pilot send restricted to owner/admin roles | PR4, PR8 | Manual address is flagged; member role refused |
| T22 | Shared-account side effects: account-level settings (completion or copy emails to signers bypassing `send_email:false`, retention), console users seeing all tenants, webhooks for submissions Toolbox did not create | Account settings reviewed and recorded in PR1; console access limited to 2 MFA admins (**to be verified**, O13); foreign submissions ignored (§5.3 step 4) | PR1, PR6 | Account-settings checklist in PR1; foreign-submission webhook ignored |
| T23 | Preview deployment protection blocks signers, webhooks, or the signing app's calls to the internal API; a bypass token placed in the webhook URL or held by the signing app becomes another secret | Reachability mechanism chosen in PR5/PR6 with the owner; any bypass token treated as a secret (§9.4), scoped to the pilot branch, rotated at pilot end | PR5, PR6 | Signer and webhook reach the Preview; token absent from logs |

## 9. Security detail

### 9.1 Signing tokens

32 random bytes, base64url, in the signing app's URL path. Only `SHA-256(token)` is stored. A
token is bound to one request, expires with it, and stops working once the request is terminal.
It is not single-use, because the signer may reload during the 2FA step.

### 9.2 Signing origin and CSP

**Requirement.** The DocuSeal embed is a third-party script (`cdn.docuseal.com/js/form.js`,
unversioned). It must not run on the authenticated Toolbox origin. That origin holds
JavaScript-readable Supabase session cookies and every server action, and its "no third-party
scripts" property (`next.config.ts:4-9`) is a recorded security decision. A route-scoped CSP
alone does not address this: it limits *which* scripts run, not *what they can reach* once
running.

**Decision (owner, PR #305 review, 2026-12-03): option A, a separately deployed signing
application, is the approved architectural direction.** Planning is authorised. **Creating the
new Vercel project, domain or any production infrastructure still needs separate owner
approval** (O11). The alternatives considered were B (a host-routed subdomain on the Toolbox
deployment: rejected, because every Toolbox route and server action still answers on that host
and it is same-site with Toolbox) and C (iframe-only embed: unverified, not pursued).

Subresource integrity on the CDN script is **not** an acceptable sole control: the script is
unversioned, so a pinned hash breaks on every vendor release.

### 9.2a Signing application security contract

**Components.**

```
customer browser ──HTTPS──> Signing app (separate Vercel project, own origin)
                              │  server-side only, signed request (SA-1..SA-4)
                              ▼
                            Toolbox internal API  /api/esign/internal/*  ──> Supabase, Cin7 (GET), DocuSeal
```

**SA-1 Separation from authenticated Toolbox sessions.**

- **Origin.** The signing app runs on a **different registrable domain** from Toolbox (not a
  Toolbox subdomain), so it is cross-site. Toolbox cookies, `SameSite=Lax` or not, are never
  attached to requests the signing page's scripts make to Toolbox, and the browser treats the
  two as unrelated sites. (If the owner chooses a Toolbox subdomain when approving the
  infrastructure, this record must be amended: same-site requests would then carry Lax cookies.)
- **No Toolbox code paths.** The signing app has **its own app root** (its own `package.json`,
  `app/` directory and build), so no Toolbox route, page, server action or middleware can be in
  its build. Deploying the Toolbox app a second time with different environment variables is
  **not** this option. It contains no Supabase client, no Toolbox middleware, no server actions, no Toolbox UI and no
  login. It sets **no cookies** at all; any state lives in the token in the path.
- **No Toolbox secrets.** It holds one application secret, its key for the internal API (SA-2),
  plus, only if O12 chooses that route, a Vercel protection-bypass token for reaching the Toolbox
  Preview (treated per §9.4). It holds no Supabase URL or keys, no Cin7 credentials, no DocuSeal key, no `CRON_SECRET`, no
  `ESIGN_RECONCILE_SECRET` and no email credentials. A test in its app root fails the
  build if any other secret-shaped environment variable is referenced.
- **Toolbox side.** The internal API refuses any request that carries a Toolbox session cookie
  or an `Origin` header (browsers send one; server-to-server calls do not). It is excluded from
  the user-session middleware (matcher exclusion, shared infrastructure) and authenticates only
  by SA-2. It is not reachable through, and does not accept, any Toolbox user credential.
- **Browser hardening on the signing origin.** CSP: `default-src 'none'`, plus only the
  `EmbedDescriptor` origins (O7) and `'self'`; the org logo is **proxied** through the signing
  app (fetched server-side from `org-logos` via `resolve`'s logo URL, size- and type-checked), so
  no Supabase origin is added; the script policy for the app's own framework (nonce-based, or
  `'unsafe-inline'` with a recorded reason, as on Toolbox) is fixed in PR5; `frame-ancestors 'none'`; `X-Frame-Options:
  DENY`; `Referrer-Policy: no-referrer`; `Cache-Control: no-store`; `X-Robots-Tag: noindex`;
  `Permissions-Policy` denying camera, microphone, geolocation, payment and USB.

**SA-2 Internal API authentication.**

- **Key.** `ESIGN_SIGNING_APP_KEY` (≥ 32 random bytes), held by the signing app and by Toolbox
  only, with a key ID so two keys can be live during rotation. Rotated at the end of the pilot
  and whenever a holder changes. Branch-scoped in Preview. Distinct from every other secret,
  including `ESIGN_RECONCILE_SECRET`; neither key is accepted by the other's route.
- **Request signing.** Every call sends `X-Esign-App-Key-Id`, `X-Esign-App-Timestamp`,
  `X-Esign-App-Nonce` (128-bit random) and
  `X-Esign-App-Signature = hex(HMAC-SHA256(key, "esign-req-v1\n<METHOD>\n<path>\n<ts>\n<nonce>\n<hex sha256(body)>"))`.
  Toolbox verifies in constant time over the exact bytes received.
- **Response integrity.** Toolbox signs its response with
  `HMAC-SHA256(key, "esign-resp-v1\n<request nonce>\n<ts>\n<hex sha256(body)>")`; requests use
  the prefix `esign-req-v1\n` before the method (domain separation), so a response signature can
  never be accepted as a request signature. Binding the request nonce means a response cannot
  be replayed onto a different request. The signing app refuses an unsigned, stale or
  mismatched response, so a misrouted or spoofed upstream
  cannot feed it a different embed.
- **Transport.** HTTPS only; the signing app calls one configured Toolbox origin, follows no
  redirects and has a short timeout.

**SA-3 Replay protection.**

- Timestamp skew ±60 s; outside it → refused.
- Nonce stored in `esign_internal_nonces` (unique on key ID + nonce, rows expire after
  10 minutes, i.e. longer than the skew window). A repeated nonce → refused. The nonce is
  inserted only after the signature verifies, so unauthenticated traffic writes nothing.
- The operations are also designed to be safe if replayed: resolving the same token twice
  returns the same result or a refusal, and the only write they can cause is the
  compare-and-set to `superseded`, which is idempotent.

**SA-4 Scope restriction.** The internal API has exactly these operations, and no other route
accepts `ESIGN_SIGNING_APP_KEY`:

| Operation | Input | Output | Server-side effects |
|---|---|---|---|
| `POST /api/esign/internal/resolve` | signing token (as received), client IP, user agent | Either `{ branding, embed: EmbedDescriptor, expiresAt }` or a refusal: one uniform code for invalid, expired, terminal or rate-limited tokens; for a valid token only, `quote_changed` or `retry_later` | Token lookup by hash; rate-limit counters (per token, per IP, per key); Cin7 re-check under the cooldown (§5.2); `superseded` + envelope archive if the quote changed |

- The input is validated with a strict schema; unknown fields are refused. **No org ID, request
  ID, sale ID, provider ID or URL can be supplied by the caller**: everything is derived from the
  token on the Toolbox side.
- The output contains only what the page renders: org display name, logo URL from `org-logos`,
  colour tokens, the `EmbedDescriptor`, and the expiry. It never contains the Cin7 snapshot,
  prices, hashes, internal IDs, customer email (other than what the embed itself requires),
  evidence or provider download URLs.
- Refusals are uniform (same status, body and timing class) for unknown, expired, terminal and
  rate-limited tokens, so the signing app cannot be used as an oracle. The only distinct codes,
  `quote_changed` and `retry_later`, are returned for a valid token, which the holder already
  possesses (256-bit), so they reveal nothing about other tokens.
- Toolbox rate-limits per token, per client IP (as reported in the signed request) and per key,
  so a compromised signing app key cannot enumerate tokens at speed. 256-bit tokens make
  enumeration infeasible in any case.
- A compromised signing app can therefore, at worst, resolve tokens it is given, which it would
  see anyway as the page host. It cannot read evidence, list requests, send, cancel, accept or
  reach Cin7 or DocuSeal directly.

**SA-5 Logging.** Neither side logs the token, the embed URL, the signature headers or the
request body. Toolbox logs the token's hash prefix, the outcome code and the key ID.

**SA-6 Tests and review (PR5).** Unsigned, stale, future-dated, wrong-key, wrong-signature,
replayed-nonce and tampered-body requests refused; `CRON_SECRET`, `ESIGN_RECONCILE_SECRET` and
a Toolbox session cookie refused on the internal API; `Origin`-bearing requests refused; the
signing app's build fails on a forbidden environment variable; signing-origin headers as above;
uniform refusals; the signing app sets no cookies. Mandatory independent security review before
any deployment.

**CSP on the Toolbox origin is unchanged.** Because the signing page no longer lives on Toolbox,
no `/sign/*` route, `PUBLIC_PATHS` entry or route-scoped Toolbox CSP is needed. (The
header-override behaviour noted in r2 — in Next.js the last matching `headers()` rule wins —
no longer applies.)

### 9.3 Branding

Per-org settings hold a logo (reusing `org-logos`) and validated colour tokens. The CSS passed
to `data-custom-css` is generated from a fixed template. The signing app's own page header carries the
org identity, because DocuSeal's `data-logo` is only VERIFIED on the 2FA screen.

### 9.4 Secrets

`DOCUSEAL_API_KEY`, `DOCUSEAL_WEBHOOK_SECRET` and `DOCUSEAL_API_BASE` (`https://api.docuseal.com`
or `https://api.docuseal.eu` only; no redirects followed) are server-only, set in Vercel
**Preview** scope only, **scoped to the pilot branch** (a plain Preview variable is exposed to
every preview branch deployment), and never logged. Any Vercel deployment-protection bypass
token used to let signers or webhooks reach the Preview is a secret on the same terms, and is
rotated at the end of the pilot. Activity logging uses explicit allow-listed fields only
(CLAUDE.md NewQuip guardrail applies equally here).

## 10. Feature flag and sandbox guards

- `ESIGN_ENABLED` defaults off. Off means: actions refuse, the internal `resolve` API refuses
  (so the signing app shows "link not available"), the webhook and reconcile routes return 404,
  and reconciliation does nothing. This flag and `esign_org_settings.enabled` are the real gates.
- The module is opt-in and hidden for every org, existing and new, unless Spark enables it for
  that org; the check is enforced server-side (§7).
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
public boundary); PR7 integration and security review of the dedicated reconciliation
authentication, plus owner approval of the middleware-matcher exclusion (shared
infrastructure; no `vercel.json` change in the pilot); PR8 UI and download security.

## 12. Gates

| Gate | After | Must hold |
|---|---|---|
| **G0** | PR0 | Architecture approved in principle (owner, 2026-12-03); PR1 and PR2 authorised; corrections r4 under review. Before PR3: migration number coordinated with the migration owner (O2) and the deletion behaviour decided (O10). Before PR4: sandbox template (O3) and recipients (O4). Before PR5: infrastructure approval for the signing app (O11) and Preview reachability (O12) |
| **G1** | PR1, PR2 | Live DocuSeal test-mode contract check passes, including a 2FA-passed event observable through the API (O15); live read-only Cin7 check passes on ≥ 5 Spark Demo quotes (discount, additional charge, No-VAT line); both synthetic defective fixtures FAIL |
| **G2** | PR3 | RLS and storage review signed off on the isolated branch database. **Met 2026-12-03 (§16.4)** |
| **G3** | PR4, PR5, PR6 | Independent security reviews done; live sandbox run end to end with email 2FA and a genuine webhook |
| **G4** | PR9 | Acceptance pack with two-org isolation and every lifecycle case |
| **Production** | separate | Legal, POPIA and commercial sign-off; live keys; production email enabled; a customer-approved template per client; explicit owner merge and deploy approval |

PR1 and PR2 need only this record's approval: they add no migration, PR2's committed fixtures
are synthetic, and real Cin7 PDFs are used locally only, never committed and never uploaded to
a provider.

## 13. Open items

| # | Item | Blocks | Owner |
|---|---|---|---|
| O1 | **How to detect a DocuSeal test-mode key.** Phase 0 did not establish a mechanism. PR1 must find a verifiable signal (for example a documented account or mode field). If none exists, the guard falls back to Preview-only secret scoping plus a recorded owner attestation, and the design is amended to say so. Not claimed until verified | PR4 sandbox guard | PR1 (engineering) |
| O2 | Migration number for PR3. `origin/main` ends at `0125`; `0126`–`0129` are used on NewQuip branches (PR #302). `0130` is taken (NewQuip `0130_newquip_approved_quote_billing_address_refresh`, already applied to the hosted project). The NewQuip stream plans nothing beyond `0130` and proposed **`0131`, provisional**: the NewQuip session cannot reserve numbers, so `0131` is used for PR3 unless the owner names another | PR3 | Migration-stream owner |
| O3 | **Decided (owner, 2026-12-04):** a Spark-owned synthetic template with fictitious company and customer details; no real customer information in DocuSeal. Specification in §16.6; the owner sets it up in Spark Demo | First live sandbox send | Owner (set-up) |
| O4 | **Decided (owner, 2026-12-04):** `ESIGN_RECIPIENT_ALLOWLIST=testing@sparkconsulting.co.za` only | — | — |
| O5 | Wrong 2FA code rejection not evidenced by the API | G3 | PR5 re-test |
| O6 | Whether DocuSeal intends `data-logo` on the signing and completion screens | Cosmetic; Toolbox header covers it | Owner with DocuSeal |
| O7 | Exact DocuSeal origins for the signing app's CSP | PR5 | PR5 (observed, not assumed) |
| O8 | Signer-verification policy for production (email OTP, SMS OTP with South Africa delivery unconfirmed, or other) | Production gate | Owner |
| O9 | POPIA operator agreement, cross-border transfer basis, DocuSeal Pro terms, licensing | Production gate | Owner |
| O10 | **Rule decided (owner, 2026-12-03): retention-aware hold (§7)** — time-bound hold on requests with provider evidence (test mode 30 days; live mode indefinite until set), database backstop, pre-check before any deletion side effect, cron skips held orgs. **Still open:** the production retention period | Production (period) | Owner |
| O11 | **Approved (owner, 2026-12-04):** prepare a separately deployed **Vercel Preview** signing application on its own isolated origin. No production deployment, no domain changes, no unapproved infrastructure charges. A `*.vercel.app` origin is cross-site from Toolbox (`vercel.app` is on the Public Suffix List), satisfying SA-1 | PR5 deployment (after its independent review) | — |
| O12 | **Decided (owner, 2026-12-04):** Toolbox Preview stays protected; the signing app's server reaches it with a **dedicated Vercel protection-bypass secret plus the SA-2 signed request**; only the isolated signing-app Preview is public; secrets Preview-scoped, never in a browser or URL. Live-tested 2026-12-04 (§16.7). DocuSeal webhooks (PR6) still need their own reachability decision | PR6 webhook reachability | Owner (PR6) |
| O13 | DocuSeal account-level settings that apply to every tenant (signer completion/copy emails, retention, decline) reviewed and recorded | PR1 | PR1 (engineering), owner confirms |
| O14 | Whether DocuSeal's **automatic** webhook retries carry a fresh timestamp (the manual Resend does) | PR6 | PR6 (engineering) |
| O15 | **Resolved 2026-12-03 (§16.1).** The API exposes a 2FA-passed event with a timestamp on a browser-signed completion | — | — |
| O16 | **Resolved 2026-12-04 (§16.5):** read-only check — the Spark Demo instance belongs to the "Spark Demo Test" org, `subscription_status = active` (the only write-allowed status) | — | — |
| O17 | Scheduler for the signed reconcile route at the production gate (Vercel cron cannot sign; e.g. Supabase `pg_cron` + `pg_net` with Vault, or a scheduled GitHub Actions workflow) | Production gate | Owner |
| O18 | **Decided for the sandbox (owner, 2026-12-04):** PDFs with hyperlinks stay refused. Revisit before real client templates | Real client templates | Owner |

## 14. What this record does not change

No source, configuration, migration, environment variable, cron, Vercel setting, Supabase
object, DocuSeal setting, Cin7 data or NewQuip file is touched by PR0.

## 15. Revision history

| Rev | Change |
|---|---|
| r1 | Initial record. |
| r2 | After independent review. **Blockers:** (B1) vendor script must not run on the authenticated Toolbox origin → signing origin decision O11, T20; (B2) acceptance now requires positive signer completion, a passed 2FA event and the session chain, with `unknown` failing closed. **Should-fix:** symbol-level Cin7 import boundary; complete transition table with `send_failed` and no exit from `needs_review`; full policy re-check and "GET failure ≠ changed"; dedup by processing state; poller trigger on Preview; Preview reachability (O12); insider and role controls (T21); PDF hygiene for uploads (T1a); rate limiter, Cin7 cooldown, `viewed` from provider events; insert-only evidence, storage policies, original PDF stored, deletion rule (O10); module-visibility gap; adapter-owned embed, evidence and dedup key; shared-account risks (T22). **Nits:** section reference, Next version, O3 scope, index columns, MFA redirect, provider expiry, server-only wording, retry timestamp (O14), no unauthenticated writes, orphan archiving. |
| r3 | After re-review (no blockers) and the Phase 0 session's handover. Signing-app credential scope and internal API (T24) under O11; option B same-site note; T20 per option; transient I/O failures stay in `completed_pending_recheck` (never `needs_review`); `passedAt` never inferred from configuration, 2FA event observability as G1 check (O15); poller never archives an adopted envelope; PDF hygiene on every PDF, attachment download limits; §3.2 late-completion wording aligned with §6; synthetic committed fixtures; late flag on every non-accepted terminal state and named as the trigger's only terminal-row update; stuck-state resolution; plan gate (O16); O10 deletion ordering. Handover facts: base64url audit hashes, `api_complete_form` marker, `GET /submitters?external_id=`, no webhook event ID, 40-minute download URLs, verified Cin7 contract, sale-status vs quote-status, Exclusive/ZAR-only coverage, matcher lessons. |
| r4 | Owner review of PR #305. (1) Reconciliation route uses a dedicated signed `ESIGN_RECONCILE_SECRET` with nonce replay store and no parameters; `CRON_SECRET` refused; pilot trigger is a session-authenticated UI action; production scheduler O17 (T25). (2) Ambiguous create → non-terminal `create_unconfirmed`; reconciliation window before `send_failed`; no automatic re-create; tokens only for adopted envelopes (§5.1a, T26). (3) E-sign module is opt-in: hidden for existing and new orgs, enforced server-side by `requireEsignAccess`. (4) Option A recorded as approved direction, with the signing app security contract SA-1..SA-6: session separation on a different registrable domain, signed internal API with response signing, replay protection, single-operation scope (§9.2a, T24). |
| r5 | Re-review of r4 (no blockers). E-sign kept out of `MODULES` (Solution Builder precedent) so no tile, tour step or toggle appears; `requireEsignAccess` is the gate. Diagram and §5.2 rewritten for the separate signing app (SA vs TB steps). Pilot reconciliation is manual, `send_failed` needs ≥ 3 recorded lookups over ≥ 30 min, stale-claim threshold above create timeout, only the compare-and-set winner emails. Definite-refusal status list. All nonce, rate-limit, lease and lookup tables listed for PR3. O12/T23 cover the signing app → internal API path. Signing app must have its own app root. Response signature bound to the request nonce with domain separation; logo proxied; wording aligned. |
| r5.1 | Final re-review (no blockers): refusal codes reconciled between §5.2 and SA-4; global clean-up of nonce/counter/lease rows; exact-path matcher exclusions; O12 wording. |
| r6 | §16.1 records PR1 implementation amendments accepted after independent review (interface additions, evidence-derived completion source, strict post-signature parser, O1 heuristic, O13 checklist, O14, O15 status). |
| r14 | §16.9 PR7 amendments to §5.4: reconcile endpoint path and credential, poller bounds and prioritisation. |
| r15 | §16.10 Vercel production-target incident root cause and the enforced safeguards; PR8 amendments (cancel, downloads, throttles, deferrals); PR9 procedure and owner checklist in `docs/esign-sandbox-acceptance.md`. |
| r13 | G1 gaps recorded exactly (§16.7); §16.8 live sandbox infrastructure (isolated Supabase branch, integration Preview, webhook relay instead of a URL-embedded bypass, production-target incidents); acceptance sequence in `docs/esign-sandbox-acceptance.md`. |
| r12 | §16.7 O12 decided and live-tested on Preview; G1 Cin7 status and exact pass criteria; §16.6 extended with the full synthetic test set. |
| r11 | §16.5 owner decisions of 2026-12-04 (O3, O4, O11, O16, O18; attestation stays mandatory) and PR4 completion; §16.6 O3 synthetic template specification. |
| r10 | §16.4 G2 signed off on a reconciled isolated database. |
| r9 | §16.3 PR3 amendments after two independent security reviews. |
| r8 | §17 PR3 plan added. O15 resolved with browser-signed evidence (§16.1). O10 decided by the owner as a retention-aware hold (§7): no blanket `RESTRICT`, database backstop, pre-check before side effects, cron skips held orgs. O2: `0131` provisional (`0130` taken by NewQuip); delete guard mirrors the `0107`/`0129` append-only cascade precedent. |
| r7 | §16.2 records PR2 implementation amendments and the complete T1/T1a residual list (accepted for the sandbox only, with conditions); O18 hyperlinks; production-gate re-assessment of residuals. |

## 16. Amendments from implementation

### 16.1 PR1 (provider interface and DocuSeal adapter), accepted after independent review

- **Interface additions** to §4.3: `detectTestModeMarkers()` returning `TestModeMarkers`
  (`"test_markers_present" | "not_proven"`, marked heuristic); `ProviderError` with
  `definite_refusal | ambiguous | not_found` (classification exactly as §5.1 step 9: definite
  only for 400/401/403/422 with a JSON **object** body; `not_found` only for GET 404; everything
  else, including body-read failures, ambiguous); an `archived` flag on the envelope snapshot;
  `providerTestModeStamp` on evidence; `missingCapabilities()`; concrete branding tokens.
- **Completion source** is decided from **evidence**, not from the status read: DocuSeal's API
  events carry no IP or user agent, so the snapshot never says `"signer"`; `fetchEvidence`
  parses the audit-log PDF and returns `"signer"` only with a bound audit log (envelope ID and
  result SHA-256 equal to the downloaded signed PDF), exactly one session with IP and user agent,
  and the view → start → complete chain. Unparseable or unbound → `"unknown"`, and session
  fields are nulled.
- **Signed-PDF check.** DocuSeal appends a long-term-validation update after signing (verified
  on real test-mode evidence). The check verifies the PKCS#7 digest over the ByteRange and then
  accepts only an appended DSS update: new objects only, contiguous, streams delimited by their
  top-level `/Length`, every xref entry parsed and landing on its own object header, no freed
  objects, `/Prev` chained to the signed revision's `startxref`, trailer keys limited to
  `Size/Root/Info/Prev/ID`, catalog unchanged except an added `/DSS` pointing at a new object,
  and DSS/Certs/OCSPs/CRLs/VRI referencing only new objects. Certificate-chain trust is not
  checked. Proven on three real completed test-mode PDFs.
- **O1 resolved as a heuristic.** `GET /user` on a test-mode key returns DocuSeal's built-in
  test-environment profile (three markers). It catches an accidentally configured live key but
  can be spoofed by an account admin, so PR4's sandbox guard also requires the Preview-only,
  branch-scoped secret and a recorded owner attestation (§10).
- **O13.** Account-level settings are not observable through the API; they are an owner console
  checklist (signer completion/copy emails and whether `send_email:false` suppresses them, BCC
  and reply-to, retention, decline/expiry notifications, console users and MFA, test- and
  live-mode webhooks, and leaving the test-mode profile name unchanged).
- **O14.** DocuSeal documents automatic webhook retries for production accounts only; whether
  test mode retries, and whether retries are re-signed, remains a PR6 item.
- **O15 resolved (2026-12-03).** Test submission 14419709 (email 2FA required) was signed by a
  person in the browser and read back with GET only through the PR1 adapter: status
  `completed`; events `otp_sent, otp_verified, viewed, started, completed_by_signer`; no
  `api_complete_form`; evidence completion source `signer` with the full session chain, IP and
  user agent; verification `email_otp` with `passedAt` from the provider event; strict signed-PDF
  check passed; the audit log's result SHA-256 equals the downloaded signed PDF and its original
  SHA-256 is present. 16 of 16 checks passed (evidence on PR #306). The DocuSeal side of G1 is
  met; the live Cin7 check remains.
- **Embed.** The signer form URL is built from the submitter slug and was verified equal to
  DocuSeal's own `embed_src`; a single shared rule decides both what may be embedded and what is
  redacted. One signer per envelope in the pilot.
- **Evidence downloads** come only from the DocuSeal app host paired with the API base, with no
  redirects (S3 was not needed).

### 16.2 PR2 (quote validation, hash, PDF hygiene and matcher), accepted after six independent review rounds

- **Layout additions** to §4.2: `quote/pdf-text.ts`, `pdf-objects.ts` (an xref-driven PDF object
  reader; pdf.js exposes no public xref API), `pdf-render.ts` (drawing-state tracking for hidden
  text). Dependencies: `unpdf` 1.9.1 and `pdfjs-dist` 6.4.299 (pinned to the version unpdf
  bundles, for local standard-font data; no network fetch). Node 22+ is required; confirm the
  Vercel runtime before PR4.
- **Real Cin7 output.** Cin7 renders quotes with Aspose.Words (PDF 1.5, XRef stream, LZW-coded
  images, white text on a dark letterhead band, `f*` fills). The rules were narrowed to accept
  exactly those legitimate structures, each with a synthetic fixture. The corrected SO-00785
  template passes hygiene and every matcher check; the old and invoice-type templates are
  rejected for the right reasons.
- **Hyperlinks are refused** (they are annotations with URI actions). Client templates that
  carry links in the letterhead will be blocked until the owner decides otherwise (O18).
- **Matching needs cell positions.** Lines and charges are matched row by row against header
  columns; without positions the matcher fails closed.
- **Status policy and coverage** as §3.3, plus: a printed Discount is compared with Cin7's total
  discount by absolute value; hash covers addresses, prepayments (allow-listed fields),
  customer reference, contact and email, with exact number values.

**T1 / T1a residuals (accepted for the sandbox pilot only, on three conditions: uploads are
owner/admin-only with a recorded reason, the Cin7 attachment remains the default, and the
original PDF and its hash are kept as evidence). These replace the broader T1a claim in §8.**

Hygiene cannot detect:
1. a wrong amount drawn as an image or vector paths with no text beneath it;
2. an opaque shape covering under 25% of a text run, which is enough to overwrite one digit
   (about 8% of "286.00");
3. text hidden by a non-rectangular clip inside its bounding box, or by a shading;
4. digit-free text in the page background colour when the background is not white (near-white
   text containing digits is always refused);
5. digit remapping in CID / Identity-H fonts, glyph substitution inside an embedded font
   program, and Type 3 fonts;
6. overrun of the time budget by one zlib inflate or one synchronous pdf.js step (the deadline
   is cooperative; a worker thread is a PR4 item).

The matcher does not detect:
1. wording that contradicts Terms or Memo elsewhere on the page (presence only);
2. a printed pack size (UOM) that differs from the product's, because Cin7's sale lines carry
   no UOM in the verified contract;
3. free text with no amounts, labels or header words.

**Production gate addition:** these residuals must be re-assessed, and either closed (for
example by rendering and comparing the page) or explicitly accepted by the owner, before any
production use.

## 17. PR3 implementation plan (schema, private bucket, retention)

**Branch and worktree:** `feature/esign-03-schema` in `~/dev/cin7core-feeder-esign-03-schema`,
from `origin/main`. **Migration:** one file, `supabase/migrations/0131_esign_pilot_schema.sql`
(number provisional, O2). It touches no existing table, and the only change to existing code is
the additive pre-check in `src/lib/delete-organization.ts` (§7).

**Contents of 0131**
1. Every table in §7, each with RLS enabled. Org-scoped tables get a select policy for members
   of their own org only. Infrastructure tables (nonces, rate limits, lease, lookups,
   retention policy) have no policies, so only the service role can use them. No insert,
   update or delete policy for anon or authenticated on any table.
2. `esign_requests`: the §6 transition table enforced by a `BEFORE UPDATE` trigger
   (compare-and-set states, terminal states frozen except the late-completion flag, no exit
   from `needs_review`). Immutable snapshot, hash, recipient and verification columns. The
   partial unique index on `(org_id, cin7_instance_id, sale_id)` for non-terminal states, and
   unique `external_id`. Hold columns behave as in §7, and the hold can never move earlier.
3. `esign_documents`, `esign_review_notes`, `esign_create_lookups`: insert-only, with the
   cascade exception (§7, the `0107`/`0129` precedent).
4. `esign_retention_policy` singleton: test mode 30 days, live mode `infinity`.
   `esign_org_retention_blockers(org_id)` and `esign_release_hold(request_id, reason, actor)`
   (`security definer`, `search_path` pinned, execute granted to `service_role` only), plus an
   orphan-sweep function.
5. Private bucket `esign-documents` (`public = false`, size limit, `application/pdf` only),
   with no `storage.objects` policy for anon or authenticated.
6. Global bounded clean-up functions for expired nonces, rate-limit counters and the lease.
7. A rollback note, following the repository's forward-recovery convention.

**Code (TypeScript)**
- `src/lib/delete-organization.ts`: the retention pre-check runs before the logo removal, and
  `esign-documents/{org_id}/` objects are removed after the database delete. Returns
  `retained: true`.
- `src/app/api/delete-expired-trials/route.ts`: reports `skipped_retention` for held orgs and
  continues with the rest; no other change.
- `src/esign/db/`: typed row schemas (zod) and state constants shared with PR4, PR6 and PR7. No
  server actions, so the `"use server"` rule is not engaged.

**Tests**
- `supabase/tests/0131_esign_pilot_schema.test.sql`, run by the existing CI
  "clean migration bootstrap + RLS/security" job on an ephemeral local database. It covers
  two-org isolation for every table, as anon, authenticated member, other-org member and service
  role. It also covers every allowed and refused state transition, immutable columns, the
  insert-only tables, the hold rules (§7 test list), bucket privacy, the definer functions'
  execute grants, and replay-store uniqueness.
- Vitest for the deletion pre-check ordering (no logo removal when held) and the cron
  behaviour (a held org is skipped and the others are deleted).
- Module visibility (§7): a new org and an existing org cannot see or call e-sign without an
  enabled settings row.

**Verification and review.** CI on the exact head, `tsc`/eslint/`git diff --check`, and an
independent RLS-and-storage security review until there are no blockers (gate G2). The CI job
replays every migration on a disposable local database, so **no shared, hosted or branch
database is touched**. Applying `0131` to an isolated Supabase branch database for G2 sign-off
needs the owner's approval.

### 16.3 PR3 (schema, bucket, RLS, retention), accepted after two independent security reviews

- **Migration `0131`** (number confirmed unused on `origin/main`, every remote branch, local
  worktrees and the hosted history; the NewQuip stream was informed). Applied only to the isolated
  Supabase branch `esign-pr3-g2`.
- **Read access is narrower than §7 said:** members can read their own org's `esign_requests`,
  `esign_documents`, `esign_review_notes` and `esign_org_settings` only. Lookups, tokens, webhook
  events, hold audit, nonces, rate limits, lease and policy are service-role only.
- **Additional database guards:** a request must use a Cin7 instance of its own org; the
  database stamps lookup times and lifecycle timestamps (callers cannot set them); `send_failed`
  is refused once any lookup found an envelope; a missing retention-policy row refuses
  evidence; service_role cannot TRUNCATE e-sign tables, insert or delete the policy row, or
  write hold-audit rows directly; new evidence after a release restarts the hold.
- **Instance deletion:** `cin7_instance_id` is `ON DELETE NO ACTION`, so a Cin7 instance with
  e-sign history cannot be deleted on its own (deactivate it); inside an organisation deletion
  both cascades complete. A friendlier settings message is a PR8 item.
- **Deletion path:** the database backstop's refusal (hint `esign_retention_hold`) is also
  reported as `retained`; the expired-trial cron reports `skipped: "retention"` and
  `skippedRetentionCount`. The org logo is still removed before the row delete (existing order),
  so a hold that starts between the pre-check and the delete leaves the org without its logo.
- **Residual risks (accepted for the sandbox):** bucket objects are not protected by the
  database hold (the server must upload with no-upsert and never delete held objects); hold-audit
  rows are deleted with their organisation; `esign_org_settings.updated_by` is visible to
  members; `PGRST202` is treated as "migration not applied" (the database backstop still
  prevents loss); the orphan sweep is only listed, not run, until PR7.
- **Zod row schemas** (`src/esign/db/`) move to PR4, where they are first used.

### 16.4 G2 (2026-12-03): RLS and storage review signed off on a reconciled isolated database

- **Environment caveat resolved.** The first branch run differed from production in three ways:
  - 10 newest migrations missing (not 17; production records 143);
  - 8 NewQuip portal tables whose history rows carry no SQL;
  - restrictive default privileges and missing grants.

  The branch was reconciled to production on every security-relevant object outside e-sign
  (catalog comparison identical: tables, RLS, policies, storage policies, buckets, triggers,
  foreign keys, function bodies and permissions, table grants, default privileges). `0131` was
  re-applied under production's permissive default privileges, and the full SQL suite passed.
  Evidence: PR #308 comments.
- **Material lesson:** a fresh Supabase branch uses restrictive default privileges, while
  production grants everything to `anon`/`authenticated` by default. Every e-sign migration must
  revoke explicitly, and its catalog assertions must run under production's defaults.
- The branch `esign-pr3-g2` was deleted after the evidence was captured.
- **G1 remains open** for the live read-only Cin7 check (Spark Demo credentials).

### 16.5 Owner decisions (2026-12-04) and PR4 completion

- **O3** synthetic template: decided; specification in §16.6.
- **O4** recipients: `testing@sparkconsulting.co.za` only (configuration, nothing hard-coded).
- **O11**: Vercel **Preview** signing application approved, on its own isolated origin; no production
  deployment, domain change or unapproved charge. Deployment follows PR5's independent review.
- **O16** resolved by a read-only production query (no credential columns): Spark Demo instance
  `da62822d-…` → org "Spark Demo Test", `subscription_status = active`. Live-run note: owners of a
  write-enabled org must have a verified TOTP factor (middleware redirects to enrolment).
- **O18**: hyperlinks stay refused for the sandbox pilot.
- **Attestation (O1)** stays mandatory before the first real sandbox send: the guard refuses without
  `ESIGN_SANDBOX_ATTESTATION`. It is not invented or bypassed.
- **PR4 (#310) complete** at `9249d1da`: server action and Cin7 wiring, production-start runtime
  check, CI green apart from the pre-existing dependency audit (#309, identical on `main`),
  independent review NO BLOCKERS. Residual (PR8): per-org throttle on the send and reconcile
  actions. **G1** (live read-only Cin7 check) remains open.

### 16.6 O3: Spark-owned synthetic sandbox quotation template (specification)

**Purpose.** The corrected Spark Demo template carries a real company's VAT, registration and bank
details (§3.3), so it must never reach DocuSeal. This template replaces it for every sandbox send.
The owner creates it in Spark Demo through the Cin7 UI; no automation writes to Cin7.

**Letterhead (all fictitious, visibly marked):**
- Company: `Example Trading Co (Sandbox)`, with the line `Fictitious company for e-sign testing only`.
- Address `1 Example Street, Testville, 0000`; phone `+27 00 000 0000`; email `quotes@example.com`
  (reserved example domain).
- Registration `0000/000000/00`, VAT number `SANDBOX-0000`. **No bank details.** No logo of a real
  business. A white-on-dark band is acceptable (the hygiene rules accept Cin7's real band).

**Customer (in Spark Demo):** `Sandbox Customer Ltd (fictitious)`, contact `Pat Sandbox`, email
`testing@sparkconsulting.co.za` (O4), so the default recipient is the Cin7 contact
(`recipient_source = cin7_contact`). Fictitious addresses only.

**What the matcher needs (PR2), in the printed quote:**
- The quote number merge field filled (the old template's unfilled `«QuoteNumber»` is a known FAIL).
- One line table with a header row using recognised labels: `Code`/`SKU`, `Description`, `Qty`,
  `Unit Price`, `Disc %`, `Tax`, `Total`. Each Cin7 line printed as one row with its SKU or name,
  quantity, unit price, non-zero discount and line total; each additional charge as one row.
- Summary rows `Subtotal`, `VAT` (or `Tax`) and `Total`, each with exactly one amount on the same
  line; the printed Total equals Cin7's `Quote.Total`. Amounts in `R 1 250.00` or `1,250.00` form.
- Tax-**exclusive**, ZAR only (anything else is refused by the contract).

**Hygiene (refused otherwise):** no hyperlinks of any kind (turn off Word's automatic linking of the
email and web addresses, O18), no form fields, comments, embedded files or layers; Cin7's own
render only (no edited or re-saved PDF); ≤ 20 pages; ≤ 10 MB.

**Test quotes (G1 coverage):** at least five AUTHORISED quotes for the synthetic customer, between
them covering a line discount, an additional charge and a No-VAT (zero-rated) line; each with the
printed PDF attached to the sale.

**Acceptance:** the read-only contract check
(`scripts/esign-cin7-contract-check.ts --pdf … --order …`, run by the owner with hidden credential
input) reports PASS on the contract and `match-verdict=PASS` for each test quote. Only then is the
template used for a sandbox send.

### 16.7 O12 Preview deployment and live security test (2026-12-04); G1 status

**Preview infrastructure (O11, O12):**
- Toolbox (`cin7core-feeder`): Vercel Authentication unchanged. A second, dedicated
  automation-bypass secret ("esign signing-app PR5 sandbox (O12)", not the
  `VERCEL_AUTOMATION_BYPASS_SECRET` variable). Branch-scoped Preview variables for
  `feature/esign-05-signing-app`: `ESIGN_ENABLED`, `ESIGN_SIGNING_APP_KEYS`.
- Signing app: Vercel project `esign-signing-app-sandbox`. Not Git-linked; CLI-deployed from
  `signing-app/`. Public Previews, no domain. A project deployment policy blocks the production
  target from every source. (The CLI made the new project's first deploy a production-target
  deployment; it failed to build and was never served. The policy was added before the next
  deploy.) Preview-only sensitive variables: origin, key id, key, bypass.
- Vercel documents the bypass header for automated server-to-server use. It sets no cookie
  unless `x-vercel-set-bypass-cookie` is sent, which the signing app never does.

**Live result: PASS** (evidence on PR #311):
- Without the bypass, everything is behind Vercel login, including a correctly signed call.
- Behind the bypass, unsigned, wrong-key, stale, tampered, `Origin`-bearing and bearer requests
  get 401 with an empty body.
- A correctly signed call authenticates and then fails closed (503) at the database step. This
  Preview deliberately has no database credentials, and 0131 is on no hosted database.
- The public signing page reaches Toolbox exactly once for a valid-shape token, and never for a
  malformed one.
- No secret in any browser-visible byte; no cookies.
- Production unchanged.

**Still to prove on a database with 0131:**
- the signed response end to end;
- the rate limits;
- the embed and email OTP.

This needs an isolated hosted database (owner approval) and is part of the live sandbox run (G3).

**G1 (live read-only Cin7 check): ran, FAIL on coverage (owner's record, 2026-12-04).** The run
**proved**: 16 contract-and-arithmetic-valid quotations, 3 with an additional charge, **zero
arithmetic failures**. It **lacked**: (a) a quote with a line **discount**; (b) a **zero-VAT**
line or charge (Tax = 0, non-zero total); (c) the PDF match, because **SO-00785 was not in the
scanned set** (the `--pdf` step needs the order inside the scan window: newer quotes first, or
raise `--max-scan`). Nothing already proved is repeated: the re-run only needs SBX-2 (discount),
SBX-4 (zero-VAT) and a `--pdf` match against an SBX quote that is inside the scan (SBX-5).
The script's pass rule is ≥ 5 valid quotes AND discount ≥ 1 AND charge ≥ 1 AND No-VAT ≥ 1 AND no
arithmetic failure AND (with `--pdf`) hygiene and matcher PASS.

**Synthetic test set (adds to §16.6):** in Spark Demo, for `Sandbox Customer Ltd (fictitious)`,
all **AUTHORISED**, tax-**exclusive**, **ZAR**, currency rate 1, each with its Cin7-printed PDF
(the O3 template) attached:

| Quote | Contents | Covers |
|---|---|---|
| SBX-1 | 2 standard-rated lines, no discount, no charge | baseline contract and arithmetic |
| SBX-2 | 2 lines, one with a 10 % line discount | discount |
| SBX-3 | 1 line plus an additional charge (e.g. delivery, standard-rated) | additional charge |
| SBX-4 | 1 standard-rated line plus 1 line on a zero-rated / No-VAT tax rule (non-zero amount) | No-VAT line |
| SBX-5 | discount, additional charge and a zero-rated line together | all three, plus the matcher's discount and charge rows |

- Use small round prices (e.g. 100.00, 250.00) so the printed amounts are easy to check.
- Do not convert any of these quotes to an order.
- The zero-rated tax rule must already exist in Spark Demo. If it does not, creating it is an
  owner action in Cin7.
- Owner run, with hidden credential input:
  `--pdf <SBX-5 PDF> --order <SBX-5 order number>`.
- **Expected:** `contract+arithmetic verified quotes: ≥ 5` with discount, charge and No-VAT each
  ≥ 1, `match-verdict=PASS`, `RESULT: PASS`.

### 16.8 Live sandbox infrastructure (2026-12-04, owner-approved)

- **Isolated database.** Supabase branch `esign-sandbox-live` (`amnfolaqejwbclhuuxgw`), created
  empty (no production data). It was reconciled to production exactly as for G2: 10 replay-missing
  migrations, the NewQuip portal tables, `0130`, grants, function ACLs and default privileges.
  Catalog comparison: 1846/1846 identical, history 143/143. `0131` applied (same hash as PR3) and
  its SQL suite passed there.
- **One designated Toolbox Preview.** Integration branch `feature/esign-sandbox-live`: the top of
  the e-sign stack plus a marker commit with no code changes. The live run needs PR6/PR7 code, so
  the PR5 branch can't be the live Preview. It is the **only** Toolbox Preview with e-sign or
  database settings: the earlier PR5-branch variables were removed and that Preview redeployed.
  Branch-scoped variables: Supabase branch URL and keys, a **new** `ENCRYPTION_KEY`,
  `ESIGN_ENABLED`, test provider mode, the O4 allow-list, the signing-app origin, and a **rotated**
  signing-app HMAC key. Isolation is proven: a public signing request wrote its nonce to the
  branch database, and production still has no e-sign table.
- **Webhooks (O12 follow-up).** A Vercel bypass secret opens protection on **every** deployment
  of the Toolbox project. Putting one in DocuSeal's webhook URL could not be safely contained, so
  (owner-approved) a **separate public relay** (`webhook-relay/`, Vercel project
  `esign-webhook-relay-sandbox`, CLI-only) forwards the exact body and `X-Docuseal-Signature` to
  `/api/webhooks/esign-docuseal`. It uses its **own** temporary bypass, held only as a sensitive
  Preview variable.
  - It never appears in DocuSeal, a URL or a log.
  - The relay holds no DocuSeal secret: Toolbox still verifies the HMAC.
  - It refuses non-POST, bodies over 1 MB, unsigned requests and timestamps outside ±300 s.
  - Independent review: no blockers (S1/S3/N1/N2/N4 fixed).
  - Live: a forged signature passes the relay and reaches Toolbox's route, while the same call
    without the relay is blocked by Vercel protection.
- **Production-target incidents (kept for audit).** On **both** new Vercel projects the CLI made
  the *first* deploy a production-target deployment despite `--target preview`. A project
  deployment policy blocking production **did not prevent this** on the relay project (it was set
  before that deploy), so it is not a reliable control. The control that held: every variable on
  both projects is **Preview-only**, so a production deployment carries no secret.
  - The signing-app one failed to build and serves nothing.
  - The relay one is READY at `esign-webhook-relay-sandbox.vercel.app`, unconfigured, and answers
    404 to every POST.
  - All later deploys are Preview.

  Rule for any further project: create it, set **Preview-only** variables, expect the first CLI
  deploy to be production and inert, then deploy again.
- **Teardown after the run:**
  - delete the relay project and its bypass secret;
  - revoke the signing-app bypass and rotate the HMAC key (or delete the signing-app project);
  - remove the integration branch's variables;
  - delete the Supabase branch after the evidence is captured.

### 16.9 PR7 amendments to §5.4 (poller), after independent review

- **Endpoint path.** `POST /api/esign/internal/reconcile` instead of `/api/esign/reconcile`. It sits
  under PR5's existing `api/esign/internal/` middleware exclusion, so **PR7 changes no middleware**.
  The exclusion is shared infrastructure; the owner's sign-off for it covers PR5's resolve endpoint
  and this one. Every route under that prefix must keep its own handler-level refusals.
- **Credential.** `ESIGN_RECONCILE_KEYS` (`kid:key` list, ≥ 32 bytes each, two live keys during
  rotation) instead of a single `ESIGN_RECONCILE_SECRET`. The signing string is
  `esign-reconcile-v1\nPOST\n<path>\n<ts>\n<nonce>\n<sha256(body)>`: domain-separated from the
  signing-app protocol (`esign-req-v1`), with its own headers and nonce table. The body must be
  empty. `CRON_SECRET`, bearer, cookies, `Origin` and the signing-app key are refused.
- **Pilot trigger.** "Reconcile now" (owner/admin, the caller's org only, at most once per 5 minutes
  per org, neutral replies). The signed endpoint stays a 404 until keys are configured (O17,
  production scheduler).
- **Bounds and prioritisation.**
  - Candidates come from three bounded queries: overdue `sent`/`viewed`; then `claimed`,
    `create_unconfirmed` and `completed_pending_recheck`; then a rotating window over waiting
    `sent`/`viewed`. Unchanged rows cannot starve the others.
  - Toolbox expiry is applied without a provider read after `expires_at` plus 15 minutes.
  - Stale claims after 10 minutes become `create_unconfirmed`.
  - `send_failed` is attempted only after a clean empty reconciliation (the trigger still
    decides).
  - Age bounds: `create_unconfirmed` 7 days and failing re-checks 24 hours, each → `needs_review`.
  - Runs have a 200 s time budget and a 360 s lease.
  - The sweep is throttled to once per 15 minutes and never archives an adopted envelope.

### 16.10 Deployment safety and PR8 amendments (2026-12-04)

**Incident root cause (verified from the Vercel CLI 63.1 source and both projects' records).** For
`--target preview` the CLI sends **no** target, and Vercel assigns a project's **first** deployment
to production when no target is given (the CLI's own hint: "This is the project's first deployment,
so it was assigned to production"). Both new sandbox projects therefore got a production-target
first deployment (`dpl_D6cw23…`, relay, READY; signing app, ERROR). The project deployment policy
that disables production for every source did not stop it. Missing environment variables were the
only containment.

**Enforced safeguards (no longer relying on missing variables):**

| Layer | Control | Verified |
|---|---|---|
| Platform | Firewall custom rule on both sandbox projects: `environment eq production` → **deny** | Every production URL (both aliases and the deployment URL of the relay, the signing app's failed one) returns 403; both Previews unchanged |
| Build | `scripts/check-isolation.mjs` (PR5 `98723d0f`, PR6 `b24b3e64`) fails any Vercel build whose `VERCEL_ENV` is not `preview` | Unit tests; a real relay Preview build passed the guard (`VERCEL_ENV` present at build) |
| Routing | `autoAssignCustomDomains = false` on both sandbox projects | Project records |
| Toolbox | The Toolbox project already has a production deployment, so the first-deployment rule cannot apply; it is deployed only from Git, never by CLI, in this programme | Unchanged |

The failed production-labelled records are kept for audit, as directed.

**PR8 (#314) amendments.**
- **No migration.** 0131 already allows `sent`/`viewed` → `archived`, member reads and the counter.
- **Downloads are streamed** by `GET /esign/requests/[id]/documents/[kind]` instead of 60 s signed
  URLs, which T18 permits. They are available to members of the opted-in org (read access, matching
  RLS); cancel and check status are owner/admin.
- **Cancel re-reads the envelope** before and after its compare-and-set. A completed envelope is
  never archived away; it is applied by the lifecycle engine (late flag). A failed provider archive
  leaves the request cancelled with every link dead, and a repeat cancel retries.
- **Throttles** (fail closed):

  | Action | Limit |
  |---|---|
  | Send | 10 per org and 5 per user, per 15 min |
  | Per-request reconcile | 20 per org, per 10 min |
  | Cancel | 20 per org, per 10 min |
  | Download | 60 per user, per 10 min |
- **Accepted pilot behaviour:**
  - a Spark super-admin viewing an org without membership sees an empty list (RLS), which fails
    closed;
  - throttles count attempts before validation.
- **Deferred:**
  - a nav link for opted-in orgs, because it changes shared nav;
  - the super-admin opt-in and hold-release screens (the sandbox uses branch SQL);
  - a poller sweep that archives the provider copy of `archived` requests (a repeat cancel covers
    this in the pilot).

