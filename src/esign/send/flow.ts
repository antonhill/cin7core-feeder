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
import { ProviderError } from "@/esign/provider";
import type { EsignConfig } from "@/esign/send/config";
import { providerModeRefusals, staticSandboxRefusals } from "@/esign/send/guards";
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
  pdf: { source: "cin7_attachment"; attachmentId: string } | { source: "upload"; bytes: Uint8Array; reason: string };
}

export type RefusalStage = "guard" | "quote" | "pdf" | "hygiene" | "match" | "recipient" | "conflict";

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

const failedCodes = (checks: { name: string; status: string; reason?: string }[]) =>
  checks.filter((c) => c.status !== "PASS").map((c) => (c.reason ? `${c.name}:${c.reason}` : `${c.name}:${c.status}`));

export async function sendQuoteForSignature(deps: SendDeps, input: SendInput): Promise<SendOutcome> {
  const recipientEmail = input.recipient.email.trim().toLowerCase();

  // 1. Sandbox guards: static first, then the provider heuristic (O1).
  const staticRefusals = staticSandboxRefusals(deps.config, input.instanceId, recipientEmail);
  if (staticRefusals.length) return { status: "refused", stage: "guard", codes: staticRefusals };
  const modeRefusals = providerModeRefusals(await deps.provider.detectTestModeMarkers());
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
    uploadReason = input.pdf.reason.trim();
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
    const chosen = candidates.find((a) => a.id === attachmentId);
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
  const claim = await deps.repo.claim({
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
  if (!claim.ok) return { status: "refused", stage: "conflict", codes: ["ACTIVE_REQUEST_EXISTS"] };
  const requestId = claim.requestId;

  try {
    await deps.repo.storeOriginalPdf(input.orgId, requestId, bytes, originalPdfSha256);
  } catch {
    // No envelope was ever requested, so nothing is reachable: a definite failure.
    await deps.repo.transition(requestId, "claimed", "send_failed");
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
    if (e instanceof ProviderError && e.kind === "definite_refusal") {
      await deps.repo.transition(requestId, "claimed", "send_failed");
      return { status: "send_failed", requestId, code: "PROVIDER_REFUSED" };
    }
    // 9. Ambiguous: non-terminal, never re-created, reconciled by external id (§5.1a).
    if (!(await deps.repo.transition(requestId, "claimed", "create_unconfirmed"))) {
      return { status: "create_unconfirmed", requestId };
    }
    return reconcileUnconfirmed(deps, { orgId: input.orgId, requestId, recipientEmail, expiresAt });
  }

  // 10. Adopt and notify, only if this process wins the compare-and-set.
  const won = await deps.repo.transition(requestId, "claimed", "sent", { envelopeId: ref.envelopeId, signerId: ref.signerId });
  if (!won) return { status: "create_unconfirmed", requestId };
  const emailSent = await issueTokenAndEmail(deps, { orgId: input.orgId, requestId, recipientEmail, expiresAt, orderNumber: snapshot.orderNumber });
  return { status: "sent", requestId, emailSent };
}

/**
 * One reconciliation lookup for a `create_unconfirmed` request (§5.1a). Shared with PR6/PR7.
 * Never creates. Exactly one match -> adopt; several -> adopt the earliest, archive the rest;
 * none or a lookup failure -> stay unconfirmed (the lookup is recorded either way).
 */
export async function reconcileUnconfirmed(
  deps: Pick<SendDeps, "provider" | "repo" | "email" | "newToken" | "config">,
  req: { orgId: string; requestId: string; recipientEmail: string; expiresAt: Date; orderNumber?: string | null },
): Promise<SendOutcome> {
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

  const ordered = [...usable].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.ref.envelopeId.localeCompare(b.ref.envelopeId));
  const keep = ordered[0];
  for (const extra of ordered.slice(1)) {
    try {
      await deps.provider.archiveEnvelope(extra.ref);
    } catch {
      // Unreachable without a token; a later reconciliation run retries the archive.
    }
  }
  const won = await deps.repo.transition(req.requestId, "create_unconfirmed", "sent", { envelopeId: keep.ref.envelopeId, signerId: keep.ref.signerId });
  if (!won) return { status: "create_unconfirmed", requestId: req.requestId };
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
  const result = await deps.email.send({
    to: [req.recipientEmail],
    subject: `Quotation ${req.orderNumber ?? ""} ready to sign`.replace(/\s+/g, " ").trim(),
    text: [
      "Your quotation is ready to review and sign.",
      "",
      `Open it here: ${signingLink(origin, token)}`,
      "",
      `The link expires on ${req.expiresAt.toISOString().slice(0, 10)}. You will be asked for a one-time code sent to this email address.`,
    ].join("\n"),
  });
  return result.ok;
}
