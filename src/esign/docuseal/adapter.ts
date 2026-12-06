import "server-only";
import { createHash } from "node:crypto";
import {
  ProviderError,
  type BrandingTokens,
  type CompletionSource,
  type CreateEnvelopeInput,
  type EmbedDescriptor,
  type EnvelopeEvent,
  type EnvelopeEventType,
  type EnvelopeRef,
  type EnvelopeSnapshot,
  type EnvelopeStatus,
  type NormalisedEvidence,
  type ProviderCapabilities,
  type ProviderEvent,
  type TestModeMarkers,
  type SigningProvider,
  type WebhookVerification,
} from "../provider";
import { parseAuditLogPdf, type AuditLogFacts } from "./audit-log";
import { DocusealClient, isOpaqueToken } from "./client";
import { EMBED_REGIONS, embedRegionFor, type EmbedRegionTable } from "./embed-regions";
import { checkPdfSignature } from "./pdf-signature";
import {
  docusealArchiveResponseSchema,
  docusealCreateResponseSchema,
  docusealDocumentsSchema,
  docusealSubmissionSchema,
  docusealSubmitterListSchema,
  docusealUserSchema,
  type DocusealCreateBody,
  type DocusealEvent,
  type DocusealSubmission,
  type DocusealUser,
} from "./types";
import { parseDocusealWebhook, verifyDocusealSignature } from "./webhook-signature";

/** The only signer role Toolbox creates. One signer per envelope in the pilot. */
export const SIGNER_ROLE = "Customer";

const FIELD_TYPE: Record<CreateEnvelopeInput["fields"][number]["kind"], string> = {
  signature: "signature",
  date: "date",
  initials: "initials",
  text: "text",
};

const EVENT_MAP: Record<string, EnvelopeEventType> = {
  send_email: "provider_email_sent",
  send_2fa_email: "otp_sent",
  email_verified: "otp_verified",
  view_form: "viewed",
  start_form: "started",
  complete_form: "completed_by_signer",
  api_complete_form: "completed_via_api",
  decline_form: "declined",
};

// ---------------------------------------------------------------- pure mapping (unit-tested)

export function buildCreateBody(input: CreateEnvelopeInput): DocusealCreateBody {
  if (input.providerEmail !== false) throw new ProviderError("refused_locally", "provider email must be off");
  if (input.signerVerification !== "email_otp") throw new ProviderError("refused_locally", "email OTP is required");
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(input.externalId)) throw new ProviderError("refused_locally", "externalId must be a UUID");
  if (!(input.expiresAt instanceof Date) || Number.isNaN(input.expiresAt.getTime()) || input.expiresAt.getTime() <= Date.now()) throw new ProviderError("refused_locally", "expiresAt must be a future date");
  if (input.document.pdf.subarray(0, 5).toString("latin1") !== "%PDF-") throw new ProviderError("refused_locally", "document is not a PDF");
  if (input.fields.length === 0) throw new ProviderError("refused_locally", "at least one field is required");
  for (const f of input.fields) {
    const inUnit = [f.x, f.y, f.w, f.h].every((n) => Number.isFinite(n) && n >= 0 && n <= 1);
    if (!inUnit || f.w <= 0 || f.h <= 0 || f.x + f.w > 1 || f.y + f.h > 1 || !Number.isInteger(f.page) || f.page < 1) {
      throw new ProviderError("refused_locally", "field coordinates must be page fractions within the page, page >= 1");
    }
  }
  for (const [k, v] of Object.entries(input.metadata)) if (typeof v !== "string") throw new ProviderError("refused_locally", `metadata.${k} must be a string`);
  return {
    name: input.title,
    send_email: false,
    expire_at: input.expiresAt.toISOString(),
    documents: [
      {
        name: input.document.name,
        file: input.document.pdf.toString("base64"),
        fields: input.fields.map((f) => ({
          name: f.label,
          type: FIELD_TYPE[f.kind],
          role: SIGNER_ROLE,
          required: f.required,
          areas: [{ x: f.x, y: f.y, w: f.w, h: f.h, page: f.page }],
        })),
      },
    ],
    submitters: [
      {
        role: SIGNER_ROLE,
        name: input.signer.name,
        email: input.signer.email,
        external_id: input.externalId,
        metadata: { ...input.metadata },
        send_email: false,
        require_email_2fa: true,
      },
    ],
  };
}

function sortedEvents(events: DocusealEvent[] | undefined): DocusealEvent[] {
  return [...(events ?? [])].sort((a, b) => Date.parse(a.event_timestamp) - Date.parse(b.event_timestamp) || (a.id ?? 0) - (b.id ?? 0));
}

export function mapEvents(events: DocusealEvent[] | undefined): EnvelopeEvent[] {
  return sortedEvents(events).map((e) => ({
    type: EVENT_MAP[e.event_type] ?? "other",
    providerType: e.event_type,
    at: e.event_timestamp,
    signerId: e.submitter_id != null ? String(e.submitter_id) : null,
  }));
}

/** The pilot creates exactly one signer. Anything else is not a Toolbox envelope shape. */
function soleSubmitter(s: DocusealSubmission) {
  if (s.submitters.length !== 1) throw new ProviderError("ambiguous", "DocuSeal submission does not have exactly one submitter");
  return s.submitters[0];
}

export function mapStatus(s: DocusealSubmission): EnvelopeStatus {
  const sub = soleSubmitter(s);
  if (s.status === "completed" || sub.completed_at) return "completed";
  if (s.status === "declined" || sub.declined_at) return "declined";
  if (s.status === "expired") return "expired";
  if (s.archived_at) return "archived";
  if (sub.opened_at || sub.status === "opened") return "viewed";
  return "pending";
}

/**
 * Completion source from API events only. `api_complete_form` (VERIFIED marker) → "api".
 * DocuSeal's API events carry no IP or user agent, so events alone can never prove "signer":
 * anything that is not positively "api" is "unknown" here. See `deriveCompletionSource`.
 */
export function completionSourceFromEvents(events: DocusealEvent[] | undefined): CompletionSource {
  if (hasUnparseableTimestamp(events)) return "unknown";
  return (events ?? []).some((e) => e.event_type === "api_complete_form") ? "api" : "unknown";
}

/** Any event whose timestamp does not parse makes ordering unknowable: the source is "unknown". */
export function hasUnparseableTimestamp(events: DocusealEvent[] | undefined): boolean {
  return (events ?? []).some((e) => Number.isNaN(Date.parse(e.event_timestamp)));
}

type SignerChain = { viewed: boolean; started: boolean; completed: boolean; ordered: boolean };

export function signerChain(events: DocusealEvent[] | undefined, submitterId: number): SignerChain {
  const mine = sortedEvents(events).filter((e) => e.submitter_id === submitterId);
  const first = (t: string) => mine.findIndex((e) => e.event_type === t);
  const v = first("view_form");
  const st = first("start_form");
  const c = mine.map((e) => e.event_type).lastIndexOf("complete_form");
  return { viewed: v >= 0, started: st >= 0, completed: c >= 0, ordered: v >= 0 && st > v && c > st };
}

/**
 * "signer" requires ALL of: no API-completion marker in events or audit log; the submission is
 * completed; the signer's own view → start → complete chain in order; exactly one signer session
 * in the audit log with both IP and user agent; and the audit log's signer-completion line.
 * "api" on any positive API-completion marker. Otherwise "unknown" (fails closed).
 */
export function deriveCompletionSource(s: DocusealSubmission, audit: AuditLogFacts | null): CompletionSource {
  if (hasUnparseableTimestamp(s.submission_events)) return "unknown";
  if (completionSourceFromEvents(s.submission_events) === "api" || audit?.completedViaApi) return "api";
  if (s.submitters.length !== 1 || s.status !== "completed") return "unknown";
  const chain = signerChain(s.submission_events, s.submitters[0].id);
  if (!chain.ordered) return "unknown";
  if (!audit || audit.sessions.length !== 1 || !audit.sessions[0].ip || !audit.sessions[0].userAgent || !audit.signerCompletedLine) return "unknown";
  return "signer";
}

/**
 * Signer verification ONLY from a provider event: the latest `email_verified` for this signer
 * that precedes the signer's `complete_form`. Configuration (`require_email_2fa`) is never used.
 */
export function signerVerificationFromEvents(events: DocusealEvent[] | undefined, submitterId: number): NormalisedEvidence["signerVerification"] {
  const mine = sortedEvents(events).filter((e) => e.submitter_id === submitterId);
  const completeIdx = mine.map((e) => e.event_type).lastIndexOf("complete_form");
  if (completeIdx < 0 || hasUnparseableTimestamp(events)) return { method: "none", passedAt: null };
  const verified = mine.slice(0, completeIdx).filter((e) => e.event_type === "email_verified").pop();
  return verified ? { method: "email_otp", passedAt: verified.event_timestamp } : { method: "none", passedAt: null };
}

export function toSnapshot(s: DocusealSubmission): EnvelopeSnapshot {
  const sub = soleSubmitter(s);
  return {
    ref: { provider: "docuseal", envelopeId: String(s.id), signerId: String(sub.id) },
    status: mapStatus(s),
    archived: Boolean(s.archived_at),
    externalId: sub.external_id ?? null,
    metadata: { ...(sub.metadata ?? {}) },
    createdAt: s.created_at,
    completedAt: s.completed_at ?? sub.completed_at ?? null,
    expiresAt: s.expire_at ?? null,
    completionSource: completionSourceFromEvents(s.submission_events),
    events: mapEvents(s.submission_events),
  };
}

/**
 * Test-mode signal (design O1). DocuSeal's test mode is a separate linked "testing" account whose
 * API user is created as first name "Testing", last name "Environment", with the owner's e-mail
 * plus `+test`, `+test<N>` or `+test<timestamp>` (open-source DocuSeal `lib/accounts.rb`,
 * `find_or_create_testing_user` / `generate_unique_test_email`; observed live via `GET /user`).
 * Undocumented in the API reference, and the profile fields are editable by an account admin, so
 * this is a HEURISTIC that catches an accidentally configured live key; it is not proof of test
 * mode. Fail closed: all three must match. The sandbox guard (PR4) must ALSO rely on a
 * Preview-only, branch-scoped secret and a recorded owner attestation (design O1).
 */
export function testModeMarkersFromUser(u: DocusealUser): TestModeMarkers {
  const signals: string[] = [];
  if (u.first_name === "Testing") signals.push("user.first_name=Testing");
  if (u.last_name === "Environment") signals.push("user.last_name=Environment");
  if (typeof u.email === "string" && /^[^@\s]+\+test\d*@[^@\s]+$/.test(u.email)) signals.push("user.email has +test suffix");
  return { result: signals.length === 3 ? "test_markers_present" : "not_proven", heuristic: true, signals };
}

const HEX_COLOUR = /^#[0-9a-fA-F]{6}$/;

/** Fixed CSS template; only validated colour tokens are interpolated (T12). */
export function brandingCss(b: BrandingTokens): string {
  if (!HEX_COLOUR.test(b.primary) || !HEX_COLOUR.test(b.primaryText)) throw new ProviderError("refused_locally", "branding colours must be #RRGGBB");
  return `#submit_form_button{background-color:${b.primary};border-color:${b.primary};color:${b.primaryText}} .base-button{background-color:${b.primary};border-color:${b.primary};color:${b.primaryText}}`;
}

// ---------------------------------------------------------------- adapter

export type DocusealAdapterConfig = {
  apiBase: string;
  apiKey: string;
  webhookSecret: string;
  fetchImpl?: typeof fetch;
  /** Tests only: an injected embed table. Production always uses the pinned EMBED_REGIONS. */
  embedRegions?: EmbedRegionTable;
};

export class DocusealAdapter implements SigningProvider {
  readonly id = "docuseal" as const;
  readonly capabilities: ProviderCapabilities = {
    embeddedSigning: true,
    emailOtp: true,
    signedWebhooks: true,
    reliablePoll: true,
    lookupByExternalId: true,
    distinguishesApiCompletion: true,
    auditLogWithDocumentHashes: true,
    providerSideExpiry: true,
  };
  private readonly client: DocusealClient;
  private readonly webhookSecret: string;
  private readonly embedRegions: EmbedRegionTable;

  constructor(cfg: DocusealAdapterConfig) {
    this.client = new DocusealClient({ apiBase: cfg.apiBase, apiKey: cfg.apiKey, fetchImpl: cfg.fetchImpl });
    this.webhookSecret = cfg.webhookSecret;
    this.embedRegions = cfg.embedRegions ?? EMBED_REGIONS;
  }

  private submissionId(ref: EnvelopeRef): string {
    if (ref.provider !== "docuseal" || !/^\d+$/.test(ref.envelopeId)) throw new ProviderError("refused_locally", "not a DocuSeal envelope reference");
    return ref.envelopeId;
  }

  private async submission(ref: EnvelopeRef): Promise<DocusealSubmission> {
    const s = await this.client.request("GET", `/submissions/${this.submissionId(ref)}`, docusealSubmissionSchema);
    const sub = soleSubmitter(s);
    if (String(sub.id) !== ref.signerId) throw new ProviderError("ambiguous", "DocuSeal submitter does not match the envelope reference");
    return s;
  }

  async createEnvelope(input: CreateEnvelopeInput): Promise<EnvelopeRef> {
    // Fail closed BEFORE anything is created or emailed: a signer must never be sent a link that the
    // signing app would then refuse because this region's embed origins are not verified.
    if (!embedRegionFor(this.client.appHost, this.embedRegions)) throw new ProviderError("refused_locally", "embed configuration for this DocuSeal region is not verified; no envelope was created");
    const body = buildCreateBody(input);
    DocusealClient.assertSafeCreateBody(body);
    const res = await this.client.request("POST", "/submissions/pdf", docusealCreateResponseSchema, { body });
    const sub = res.submitters[0];
    if (res.submitters.length !== 1 || sub.external_id !== input.externalId) {
      // Something exists but not in the shape we asked for: the caller must reconcile, not trust it.
      throw new ProviderError("ambiguous", "DocuSeal create response did not echo exactly one submitter with our external id");
    }
    return { provider: "docuseal", envelopeId: String(res.id), signerId: String(sub.id) };
  }

  async getEnvelope(ref: EnvelopeRef): Promise<EnvelopeSnapshot> {
    return toSnapshot(await this.submission(ref));
  }

  async findByExternalId(externalId: string): Promise<EnvelopeSnapshot[]> {
    if (!externalId || externalId.length > 200) throw new ProviderError("refused_locally", "invalid external id");
    const submissionIds = new Set<number>();
    let after: number | null = null;
    const seenCursors = new Set<number>();
    for (let page = 0; page < 20; page++) {
      const query: Record<string, string> = { external_id: externalId, limit: "100" };
      if (after !== null) query.after = String(after);
      const res = await this.client.request("GET", "/submitters", docusealSubmitterListSchema, { query });
      for (const s of res.data) {
        // Exact match only, whatever the server-side filter does.
        if (s.external_id === externalId && typeof s.submission_id === "number") submissionIds.add(s.submission_id);
      }
      const next = res.pagination?.next ?? null;
      if (res.data.length === 0 || next === null) {
        after = null;
        break;
      }
      // A cursor that repeats would loop or silently truncate the result: never "finish" on it.
      if (seenCursors.has(next)) throw new ProviderError("ambiguous", "external id lookup pagination did not advance");
      seenCursors.add(next);
      after = next;
    }
    if (after !== null) throw new ProviderError("ambiguous", "external id lookup did not finish within the page limit");
    const snapshots: EnvelopeSnapshot[] = [];
    for (const id of [...submissionIds].sort((a, b) => a - b)) {
      const s = await this.client.request("GET", `/submissions/${id}`, docusealSubmissionSchema);
      snapshots.push(toSnapshot(s));
    }
    return snapshots.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  }

  async archiveEnvelope(ref: EnvelopeRef): Promise<void> {
    await this.client.request("DELETE", `/submissions/${this.submissionId(ref)}`, docusealArchiveResponseSchema);
  }

  async getEmbed(ref: EnvelopeRef, branding: BrandingTokens): Promise<EmbedDescriptor> {
    const s = await this.submission(ref);
    const sub = soleSubmitter(s);
    // Accept only slugs that `redact` would mask (consistent with the redaction threshold).
    if (!sub.slug || sub.slug.length > 64 || !isOpaqueToken(sub.slug)) throw new ProviderError("ambiguous", "DocuSeal submitter has no usable signing slug");
    // Fail closed: a region with no verified embed configuration (EU until its origins are
    // observed) never gets a descriptor, and no other region's script or host is substituted.
    const region = embedRegionFor(this.client.appHost, this.embedRegions);
    if (!region) throw new ProviderError("refused_locally", "embed configuration for this DocuSeal region is not verified");
    const appOrigin = region.appOrigin;
    if (appOrigin !== `https://${this.client.appHost}`) throw new ProviderError("refused_locally", "embed configuration does not match the DocuSeal region");
    return {
      scriptSrc: region.scriptSrc,
      element: "docuseal-form",
      attributes: {
        "data-src": `${appOrigin}/s/${sub.slug}`,
        "data-custom-css": brandingCss(branding),
        "data-with-title": "false",
        ...(region.hostAttribute ? { "data-host": region.hostAttribute } : {}),
      },
      // The signing app builds its CSP from its own pinned table (a test keeps the two equal).
      cspOrigins: { script: [region.scriptOrigin], connect: [appOrigin], img: [appOrigin, ...region.pageImageOrigins], frame: [appOrigin], style: [] },
    };
  }

  async fetchEvidence(ref: EnvelopeRef): Promise<NormalisedEvidence> {
    const s = await this.submission(ref);
    if (s.status !== "completed") throw new ProviderError("ambiguous", "evidence requested for a submission that is not completed");
    if (!s.audit_log_url) throw new ProviderError("ambiguous", "completed submission has no audit log yet");
    const docs = await this.client.request("GET", `/submissions/${s.id}/documents`, docusealDocumentsSchema, { query: { merge: "true" } });
    if (docs.documents.length !== 1) throw new ProviderError("ambiguous", "expected exactly one merged signed document");
    const signedPdf = await this.client.downloadPdf(docs.documents[0].url);
    const auditLog = await this.client.downloadPdf(s.audit_log_url);
    const audit = parseAuditLogPdf(auditLog);
    const sub = soleSubmitter(s);
    const chain = signerChain(s.submission_events, sub.id);
    const signedSha256Local = createHash("sha256").update(signedPdf).digest("hex");
    const bound = audit.envelopeId === String(s.id) && audit.resultSha256.length === 1 && audit.resultSha256[0] === signedSha256Local;
    // Nothing from an audit log that is not bound to this envelope and this signed PDF is used.
    const session = bound && audit.sessions.length === 1 ? audit.sessions[0] : { ip: null, userAgent: null };
    const signedSha256 = signedSha256Local;
    const sig = checkPdfSignature(signedPdf);
    const auditBindsThisEnvelope = bound;
    return {
      signedPdf,
      auditLog,
      originalSha256FromProvider: auditBindsThisEnvelope && audit.originalSha256.length === 1 ? audit.originalSha256[0] : null,
      signedSha256,
      signatureValid: sig.valid,
      completionSource: auditBindsThisEnvelope ? deriveCompletionSource(s, audit) : deriveCompletionSource(s, null),
      signerVerification: signerVerificationFromEvents(s.submission_events, sub.id),
      signerSession: { ip: session.ip, userAgent: session.userAgent, viewed: chain.viewed, started: chain.started, completed: chain.completed },
      providerTestModeStamp: bound && audit.testModeStamp,
    };
  }

  verifyWebhook(rawBody: Buffer, headers: Headers, now: Date): WebhookVerification {
    return verifyDocusealSignature(rawBody, headers, this.webhookSecret, now);
  }

  parseWebhook(rawBody: Buffer): ProviderEvent {
    return parseDocusealWebhook(rawBody);
  }

  async detectTestModeMarkers(): Promise<TestModeMarkers> {
    return testModeMarkersFromUser(await this.client.request("GET", "/user", docusealUserSchema));
  }
}
