import "server-only";
// Send flow (design record §5.1, §5.1a, §6, §9.1, §10). Provider-neutral: talks only to the
// SigningProvider interface (PR1), the quote validation/hash/PDF checks (PR2) and the e-sign
// schema (PR3) through the EsignSendRepo port. All I/O is injected so every branch is testable.
//
// Invariants:
//   * Nothing reaches the provider unless every guard, the quote contract, PDF hygiene and the
//     matcher PASS. There is no override.
//   * createEnvelope is called at most once per request and is never retried (non-idempotent).
//   * A definite refusal -> send_failed; anything else -> create_unconfirmed (non-terminal).
//   * A signing token and email exist only for an adopted envelope, and only from the process
//     whose compare-and-set moved the request to `sent`.
import type { CreateEnvelopeInput, EnvelopeField, EnvelopeRef, EnvelopeSnapshot, SigningProvider } from "@/esign/provider";
import { ProviderError, missingCapabilities } from "@/esign/provider";
import type { EsignConfig } from "@/esign/send/config";
import { configuredModeRefusals, providerModeRefusalsFor, sendGuardRefusals } from "@/esign/send/guards";
import { signingLink, type SigningToken } from "@/esign/send/tokens";
import type { PdfInspection } from "@/esign/quote/pdf-hygiene";
import type { PdfMatchReport } from "@/esign/quote/pdf-match";
import type { QuoteValidationReport } from "@/esign/quote/validate";
import type { RowLayout } from "@/esign/quote/pdf-text";
import type { QuoteSnapshot } from "@/esign/quote/normalize";

export type RecipientSource = "cin7_contact" | "manual";

export interface SendInput {
  orgId: string;
  actorUserId: string;
  instanceId: string;
  saleId: string;
  recipient: { email: string; name: string | null; source: RecipientSource };
  /** attachmentId null: use the sale's only PDF attachment (refused when there are none or several). */
  pdf: { source: "cin7_attachment"; attachmentId: string | null } | { source: "upload"; bytes: Uint8Array; reason: string };
}

export type RefusalStage = "guard" | "quote" | "pdf" | "hygiene" | "match" | "recipient" | "conflict" | "claim" | "state";

export type SendOutcome =
  | { status: "refused"; stage: RefusalStage; codes: string[] }
  | { status: "sent"; requestId: string; emailSent: boolean }
  | { status: "send_failed"; requestId: string; code: string }
  | { status: "create_unconfirmed"; requestId: string }
  | { status: "error"; stage: "cin7" | "pdf_download" | "storage"; code: string; requestId?: string };

export interface CandidateAttachment {
  id: string;
  isPdf: boolean;
  downloadUrl: string;
}

export interface ClaimRow {
  orgId: string;
  instanceId: string;
  saleId: string;
  orderNumber: string;
  provider: string;
  providerMode: "test" | "live";
  recipientEmail: string;
  recipientName: string | null;
  recipientSource: RecipientSource;
  pdfSource: "cin7_attachment" | "upload";
  uploadReason: string | null;
  snapshot: QuoteSnapshot;
  commercialSha256: string;
  originalPdfSha256: string;
  matcherReport: PdfMatchReport;
  expiresAt: Date;
  createdBy: string;
}

export type LookupOutcome = "none" | "one" | "many" | "error";

/** Persistence port, implemented over the PR3 schema (service role). */
export interface EsignSendRepo {
  claim(row: ClaimRow): Promise<{ ok: true; requestId: string } | { ok: false; reason: "active_request_exists" }>;
  /** Private bucket upload (no upsert) + esign_documents row. */
  storeOriginalPdf(orgId: string, requestId: string, bytes: Uint8Array, sha256: string): Promise<void>;
  /** Compare-and-set: true only if the row was in `from` and is now in `to`. */
  transition(requestId: string, from: string, to: string, envelope?: { envelopeId: string; signerId: string }): Promise<boolean>;
  recordLookup(orgId: string, requestId: string, matchCount: number, outcome: LookupOutcome): Promise<void>;
  insertToken(orgId: string, requestId: string, tokenSha256: string, expiresAt: Date): Promise<void>;
  /** The stored request, scoped to its org; null when absent or in another org. */
  loadRequest(orgId: string, requestId: string): Promise<StoredRequest | null>;
}

export interface StoredRequest {
  state: string;
  instanceId: string;
  recipientEmail: string;
  expiresAt: Date;
  orderNumber: string;
  /** PR9: the mode and recipient source the request was sent with (re-checked before any email). */
  providerMode: "test" | "live";
  recipientSource: RecipientSource;
}

export interface SendDeps {
  config: EsignConfig;
  provider: SigningProvider;
  providerMode: "test" | "live";
  cin7: {
    getSale(instanceId: string, saleId: string): Promise<unknown>;
    listAttachments(instanceId: string, saleId: string): Promise<CandidateAttachment[]>;
    download(url: string): Promise<Uint8Array>;
  };
  validate(raw: unknown): QuoteValidationReport;
  inspect(bytes: Uint8Array): Promise<PdfInspection>;
  match(lines: string[], snapshot: QuoteSnapshot, layout: RowLayout[] | null): PdfMatchReport;
  hashes: { commercial(snapshot: QuoteSnapshot): string; pdf(bytes: Uint8Array): string };
  repo: EsignSendRepo;
  email: { send(input: { to: string[]; subject: string; text: string }): Promise<{ ok: boolean }> };
  newToken(): SigningToken;
  now(): Date;
}

/** Signature and date in the lower right of the last page (neutral coordinates; O3 template). */
export function defaultFields(pageCount: number): EnvelopeField[] {
  const page = Math.max(1, pageCount);
  return [
    { kind: "signature", label: "Customer signature", required: true, page, x: 0.55, y: 0.84, w: 0.35, h: 0.06 },
    { kind: "date", label: "Date signed", required: true, page, x: 0.55, y: 0.91, w: 0.2, h: 0.03 },
  ];
}

/** Cin7 text placed in an email subject: a quote number shape only, never free text or URLs. */
export function safeOrderNumber(v: string | null | undefined): string | null {
  const t = (v ?? "").trim();
  // Letters, digits, '-', '_' and '/' only: no spaces or dots, so no sentence or domain can be smuggled in.
  return /^[A-Za-z0-9][A-Za-z0-9_\-/]{0,39}$/.test(t) && !t.includes("//") ? t : null;
}

const failedCodes = (checks: { name: string; status: string; reason?: string }[]) =>
  checks.filter((c) => c.status !== "PASS").map((c) => (c.reason ? `${c.name}:${c.reason}` : `${c.name}:${c.status}`));

export async function sendQuoteForSignature(deps: SendDeps, input: SendInput): Promise<SendOutcome> {
  const recipientEmail = input.recipient.email.trim().toLowerCase();

  // 1. Profile guards (sandbox pilot or production, PR9): static first, then the provider heuristic (O1).
  const staticRefusals = sendGuardRefusals(deps.config, input.instanceId, recipientEmail, input.recipient.source);
  if (staticRefusals.length) return { status: "refused", stage: "guard", codes: staticRefusals };
  if (missingCapabilities(deps.provider.capabilities).length) return { status: "refused", stage: "guard", codes: ["PROVIDER_CAPABILITY_MISSING"] };
  // The provider mode must match the profile (sandbox: test; production: live). Retention depends on it.
  if (deps.providerMode !== deps.config.providerMode) return { status: "refused", stage: "guard", codes: ["PROVIDER_MODE_MISMATCH"] };
  const configured = configuredModeRefusals(deps.config);
  if (configured.length) return { status: "refused", stage: "guard", codes: configured };
  let markers;
  try {
    markers = await deps.provider.detectTestModeMarkers();
  } catch {
    return { status: "refused", stage: "guard", codes: ["PROVIDER_MODE_CHECK_FAILED"] };
  }
  const modeRefusals = providerModeRefusalsFor(deps.config, markers);
  if (modeRefusals.length) return { status: "refused", stage: "guard", codes: modeRefusals };

  // 2. Fresh Cin7 read + quote contract and status policy (PR2).
  let raw: unknown;
  try {
    raw = await deps.cin7.getSale(input.instanceId, input.saleId);
  } catch {
    return { status: "error", stage: "cin7", code: "CIN7_READ_FAILED" };
  }
  const report = deps.validate(raw);
  if (report.verdict !== "PASS" || !report.snapshot) return { status: "refused", stage: "quote", codes: failedCodes(report.checks) };
  const snapshot = report.snapshot;
  if (snapshot.saleId !== input.saleId) return { status: "refused", stage: "quote", codes: ["SALE_ID_MISMATCH"] };

  // 3. Recipient: a Cin7 contact must match the quote's own email; anything else is "manual".
  if (input.recipient.source === "cin7_contact" && (snapshot.email ?? "").trim().toLowerCase() !== recipientEmail) {
    return { status: "refused", stage: "recipient", codes: ["RECIPIENT_NOT_CIN7_CONTACT"] };
  }

  // 4. PDF: the Cin7 attachment is the default; an upload needs a recorded reason.
  let bytes: Uint8Array;
  let uploadReason: string | null = null;
  if (input.pdf.source === "upload") {
    uploadReason = (input.pdf.reason ?? "").trim();
    if (uploadReason.length < 3) return { status: "refused", stage: "pdf", codes: ["UPLOAD_REASON_REQUIRED"] };
    bytes = input.pdf.bytes;
  } else {
    let candidates: CandidateAttachment[];
    try {
      candidates = await deps.cin7.listAttachments(input.instanceId, input.saleId);
    } catch {
      return { status: "error", stage: "cin7", code: "ATTACHMENT_LIST_FAILED" };
    }
    const attachmentId = input.pdf.attachmentId;
    let chosen: CandidateAttachment | undefined;
    if (attachmentId === null) {
      const pdfs = candidates.filter((a) => a.isPdf);
      if (pdfs.length === 0) return { status: "refused", stage: "pdf", codes: ["NO_PDF_ATTACHMENT"] };
      if (pdfs.length > 1) return { status: "refused", stage: "pdf", codes: ["ATTACHMENT_AMBIGUOUS"] };
      chosen = pdfs[0];
    } else {
      chosen = candidates.find((a) => a.id === attachmentId);
    }
    if (!chosen) return { status: "refused", stage: "pdf", codes: ["ATTACHMENT_NOT_ON_SALE"] };
    if (!chosen.isPdf) return { status: "refused", stage: "pdf", codes: ["ATTACHMENT_NOT_PDF"] };
    try {
      bytes = await deps.cin7.download(chosen.downloadUrl);
    } catch {
      return { status: "error", stage: "pdf_download", code: "ATTACHMENT_DOWNLOAD_FAILED" };
    }
  }

  // 5. PDF hygiene on every PDF, then the matcher. Any FAIL or UNVERIFIED blocks; no override.
  const inspection = await deps.inspect(bytes);
  if (inspection.hygiene.status !== "PASS" || !inspection.lines) {
    return { status: "refused", stage: "hygiene", codes: inspection.hygiene.violations.map((v) => v.code) };
  }
  const matcher = deps.match(inspection.lines, snapshot, inspection.layout);
  if (matcher.verdict !== "PASS") return { status: "refused", stage: "match", codes: failedCodes(matcher.checks) };

  // 6. Freeze: commercial hash and original-PDF hash.
  const commercialSha256 = deps.hashes.commercial(snapshot);
  const originalPdfSha256 = deps.hashes.pdf(bytes);
  const now = deps.now();
  const expiresAt = new Date(now.getTime() + deps.config.requestTtlDays * 24 * 3600 * 1000);

  // 7. Claim (the partial unique index refuses a second active request for this sale).
  let claim: Awaited<ReturnType<EsignSendRepo["claim"]>>;
  try {
    claim = await deps.repo.claim({
    orgId: input.orgId,
    instanceId: input.instanceId,
    saleId: input.saleId,
    orderNumber: snapshot.orderNumber ?? input.saleId,
    provider: deps.provider.id,
    providerMode: deps.providerMode,
    recipientEmail,
    recipientName: input.recipient.name,
    recipientSource: input.recipient.source,
    pdfSource: input.pdf.source,
    uploadReason,
    snapshot,
    commercialSha256,
    originalPdfSha256,
    matcherReport: matcher,
    expiresAt,
    createdBy: input.actorUserId,
    });
  } catch {
    return { status: "refused", stage: "claim", codes: ["CLAIM_REJECTED"] };
  }
  if (!claim.ok) return { status: "refused", stage: "conflict", codes: ["ACTIVE_REQUEST_EXISTS"] };
  const requestId = claim.requestId;

  try {
    await deps.repo.storeOriginalPdf(input.orgId, requestId, bytes, originalPdfSha256);
  } catch {
    // No envelope was ever requested, so nothing is reachable: a definite failure.
    await safeTransition(deps.repo, requestId, "claimed", "send_failed");
    return { status: "error", stage: "storage", code: "ORIGINAL_PDF_NOT_STORED", requestId };
  }

  // 8. Create exactly once.
  const createInput: CreateEnvelopeInput = {
    externalId: requestId,
    metadata: { org_id: input.orgId, request_id: requestId },
    title: `Quotation ${snapshot.orderNumber ?? input.saleId}`,
    document: { name: `${snapshot.orderNumber ?? "quotation"}.pdf`, pdf: Buffer.from(bytes) },
    signer: { name: input.recipient.name ?? snapshot.contact ?? snapshot.customer, email: recipientEmail },
    fields: defaultFields(inspection.hygiene.pageCount ?? 1),
    expiresAt,
    providerEmail: false,
    signerVerification: "email_otp",
  };
  let ref: EnvelopeRef;
  try {
    ref = await deps.provider.createEnvelope(createInput);
  } catch (e) {
    // `refused_locally` is raised before any network call (configuration), so no envelope exists.
    if (e instanceof ProviderError && (e.kind === "definite_refusal" || e.kind === "refused_locally")) {
      if (!(await safeTransition(deps.repo, requestId, "claimed", "send_failed"))) return actualState(deps.repo, input.orgId, requestId);
      return { status: "send_failed", requestId, code: e.kind === "definite_refusal" ? "PROVIDER_REFUSED" : "PROVIDER_NOT_CONFIGURED" };
    }
    // 9. Ambiguous: non-terminal, never re-created, reconciled by external id (§5.1a).
    if (!(await safeTransition(deps.repo, requestId, "claimed", "create_unconfirmed"))) {
      return { status: "create_unconfirmed", requestId };
    }
    return reconcileUnconfirmed(deps, { orgId: input.orgId, requestId });
  }

  // 10. Adopt and notify, only if this process wins the compare-and-set. If recording the envelope
  // fails, the request must not stay `claimed` with a live envelope behind it: fall back to
  // create_unconfirmed so reconciliation adopts it by external id.
  let won: boolean;
  try {
    won = await deps.repo.transition(requestId, "claimed", "sent", { envelopeId: ref.envelopeId, signerId: ref.signerId });
  } catch {
    // The write may have committed with its reply lost: report the stored state, never a guess.
    if (await safeTransition(deps.repo, requestId, "claimed", "create_unconfirmed")) return { status: "create_unconfirmed", requestId };
    return actualState(deps.repo, input.orgId, requestId);
  }
  if (!won) return actualState(deps.repo, input.orgId, requestId);
  const emailSent = await issueTokenAndEmail(deps, { orgId: input.orgId, requestId, recipientEmail, expiresAt, orderNumber: snapshot.orderNumber });
  return { status: "sent", requestId, emailSent };
}

/**
 * The request's real stored state after an uncertain write. A `sent` row reached here has no token
 * (only the CAS winner issues one), so it is reported as sent with emailSent=false: the link must be
 * re-issued (PR8). Nothing is reachable meanwhile.
 */
async function actualState(repo: EsignSendRepo, orgId: string, requestId: string): Promise<SendOutcome> {
  let row: StoredRequest | null = null;
  try {
    row = await repo.loadRequest(orgId, requestId);
  } catch {
    row = null;
  }
  if (row?.state === "sent") return { status: "sent", requestId, emailSent: false };
  if (row?.state === "send_failed") return { status: "send_failed", requestId, code: "PROVIDER_REFUSED" };
  return { status: "create_unconfirmed", requestId };
}

async function safeTransition(repo: EsignSendRepo, requestId: string, from: string, to: string): Promise<boolean> {
  try {
    return await repo.transition(requestId, from, to);
  } catch {
    return false;
  }
}

/**
 * One reconciliation lookup for a `create_unconfirmed` request (§5.1a). Shared with PR6/PR7.
 * Takes only ids: everything it acts on (recipient, expiry, instance) is read from the stored row,
 * scoped to the org, and the sandbox guards are re-checked (the kill switch stops it). Never
 * creates. Exactly one match -> adopt; several -> adopt the earliest; none or a lookup failure ->
 * stay unconfirmed (the lookup is recorded either way). Duplicates are archived only by the
 * process that won the adoption.
 */
export async function reconcileUnconfirmed(
  deps: Pick<SendDeps, "provider" | "repo" | "email" | "newToken" | "config">,
  ids: { orgId: string; requestId: string },
): Promise<SendOutcome> {
  const row = await deps.repo.loadRequest(ids.orgId, ids.requestId);
  if (!row || row.state !== "create_unconfirmed") return { status: "refused", stage: "state", codes: ["NOT_UNCONFIRMED"] };
  // PR9 review: the same checks as sending and resolving, before any adoption, token or email:
  // profile guards (with the stored recipient source), configured mode, and the row's own mode.
  const refusals = [
    ...sendGuardRefusals(deps.config, row.instanceId, row.recipientEmail, row.recipientSource),
    ...configuredModeRefusals(deps.config),
    ...(row.providerMode !== deps.config.providerMode ? (["PROVIDER_MODE_MISMATCH"] as const) : []),
  ];
  if (refusals.length) return { status: "refused", stage: "guard", codes: refusals };
  const req = { orgId: ids.orgId, requestId: ids.requestId, recipientEmail: row.recipientEmail, expiresAt: row.expiresAt, orderNumber: row.orderNumber };

  let matches: EnvelopeSnapshot[];
  try {
    matches = await deps.provider.findByExternalId(req.requestId);
  } catch {
    await deps.repo.recordLookup(req.orgId, req.requestId, 0, "error");
    return { status: "create_unconfirmed", requestId: req.requestId };
  }
  // Only envelopes this org created for this request: external id AND echoed metadata must agree.
  const usable = matches.filter(
    (m) => m.externalId === req.requestId && m.metadata.request_id === req.requestId && m.metadata.org_id === req.orgId,
  );
  const outcome: LookupOutcome = usable.length === 0 ? "none" : usable.length === 1 ? "one" : "many";
  await deps.repo.recordLookup(req.orgId, req.requestId, usable.length, outcome);
  if (usable.length === 0) return { status: "create_unconfirmed", requestId: req.requestId };

  const at = (s: string) => {
    const t = Date.parse(s);
    return Number.isNaN(t) ? Number.POSITIVE_INFINITY : t;
  };
  const ordered = [...usable].sort((a, b) => at(a.createdAt) - at(b.createdAt) || a.ref.envelopeId.localeCompare(b.ref.envelopeId));
  const keep = ordered[0];
  let won: boolean;
  try {
    won = await deps.repo.transition(req.requestId, "create_unconfirmed", "sent", { envelopeId: keep.ref.envelopeId, signerId: keep.ref.signerId });
  } catch {
    return { status: "create_unconfirmed", requestId: req.requestId };
  }
  // A loser archives nothing: it may have seen a different (lagging) result set than the winner.
  if (!won) return { status: "create_unconfirmed", requestId: req.requestId };
  for (const extra of ordered.slice(1)) {
    try {
      await deps.provider.archiveEnvelope(extra.ref);
    } catch {
      // Unreachable without a token; a later reconciliation run retries the archive.
    }
  }
  const emailSent = await issueTokenAndEmail(deps, req);
  return { status: "sent", requestId: req.requestId, emailSent };
}

async function issueTokenAndEmail(
  deps: Pick<SendDeps, "repo" | "email" | "newToken" | "config">,
  req: { orgId: string; requestId: string; recipientEmail: string; expiresAt: Date; orderNumber?: string | null },
): Promise<boolean> {
  const origin = deps.config.signingAppOrigin;
  if (!origin) return false; // guarded at the start; defensive
  const { token, sha256 } = deps.newToken();
  try {
    await deps.repo.insertToken(req.orgId, req.requestId, sha256, req.expiresAt);
  } catch {
    return false; // the request stays `sent`; a new link can be issued later (PR8)
  }
  const order = safeOrderNumber(req.orderNumber);
  let result: { ok: boolean };
  try {
    result = await deps.email.send({
    to: [req.recipientEmail],
    subject: order ? `Quotation ${order} ready to sign` : "Your quotation is ready to sign",
    text: [
      "Your quotation is ready to review and sign.",
      "",
      `Open it here: ${signingLink(origin, token)}`,
      "",
      `The link expires on ${req.expiresAt.toISOString().slice(0, 10)}. You will be asked for a one-time code sent to this email address.`,
    ].join("\n"),
    });
  } catch {
    return false;
  }
  return result.ok;
}
