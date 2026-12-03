import "server-only";

/**
 * Provider-neutral e-signature contract (design record §4.3, PR1).
 *
 * Nothing in this file names or imports a vendor. Toolbox code outside `src/esign/<vendor>/`
 * talks to a signing provider only through these types and `SigningProvider`, obtained from
 * `src/esign/registry.ts`. Toolbox semantics (accepted, needs review, superseded, ...) live in
 * the Toolbox state machine, never in an adapter: an adapter reports what the provider says,
 * normalised, and fails closed when the provider's evidence is incomplete.
 */

export type ProviderId = "docuseal";

/** Sending is blocked if any capability is `false` (design §4.3, "Switching provider"). */
export type ProviderCapabilities = {
  embeddedSigning: boolean;
  emailOtp: boolean;
  signedWebhooks: boolean;
  /** Status can be re-read by envelope id and by external id. */
  reliablePoll: boolean;
  lookupByExternalId: boolean;
  /** Required: API/programmatic completion is distinguishable from signer completion (§6). */
  distinguishesApiCompletion: boolean;
  auditLogWithDocumentHashes: boolean;
  providerSideExpiry: boolean;
};

/**
 * Closed union. "signer" ONLY on positive signer evidence (session chain view → start → complete
 * with IP and user agent). "api" ONLY on a positive provider marker of programmatic completion.
 * Everything else is "unknown", which the state machine treats exactly as fail-closed.
 */
export type CompletionSource = "signer" | "api" | "unknown";

export type SignerVerificationMethod = "email_otp" | "sms_otp" | "none";

export type NormalisedEvidence = {
  signedPdf: Buffer;
  auditLog: Buffer;
  /** Lower-case hex SHA-256 of the original the provider says was signed (null if not exactly one). */
  originalSha256FromProvider: string | null;
  /** Lower-case hex SHA-256 of `signedPdf`, computed locally. */
  signedSha256: string;
  /** Adapter-specific integrity check of the signed PDF (e.g. a detached PKCS#7 check). */
  signatureValid: boolean;
  completionSource: CompletionSource;
  /**
   * `passedAt` is taken ONLY from a provider verification event. It is never inferred from
   * configuration (e.g. from the OTP having been required at create time).
   */
  signerVerification: { method: SignerVerificationMethod; passedAt: string | null };
  signerSession: { ip: string | null; userAgent: string | null; viewed: boolean; started: boolean; completed: boolean };
  /** Provider marks the evidence as sandbox/test output (never legal acceptance). */
  providerTestModeStamp: boolean;
};

/** Everything the signing page needs, without vendor names in page code. */
export type EmbedDescriptor = {
  scriptSrc: string;
  element: string;
  /** Includes the per-signer embed URL. Server-side only; never logged. */
  attributes: Record<string, string>;
  cspOrigins: { script: string[]; connect: string[]; img: string[]; frame: string[]; style: string[] };
};

/** Organisation branding, already validated as `#RRGGBB` colour tokens (no free-form CSS, T12). */
export type BrandingTokens = {
  primary: string;
  primaryText: string;
};

/** Field placement as neutral page coordinates; no provider text tags in the client's template. */
export type EnvelopeField = {
  kind: "signature" | "date" | "initials" | "text";
  label: string;
  required: boolean;
  /** 1-based page number. */
  page: number;
  /** Fractions of the page width/height (0..1), origin top-left. */
  x: number;
  y: number;
  w: number;
  h: number;
};

export type CreateEnvelopeInput = {
  /** Request UUID; the reconciliation key. Never reused. */
  externalId: string;
  /** Echoed by the provider; e.g. `{ org_id, request_id }`. String values only. */
  metadata: Record<string, string>;
  title: string;
  document: { name: string; pdf: Buffer };
  signer: { name: string; email: string };
  fields: EnvelopeField[];
  /** Toolbox expiry, passed to the provider as its own expiry. */
  expiresAt: Date;
  /** Provider email is always off: Toolbox sends its own link. The type admits only `false`. */
  providerEmail: false;
  /** Signer verification the provider must enforce before the document is shown. */
  signerVerification: "email_otp";
};

export type EnvelopeRef = {
  provider: ProviderId;
  envelopeId: string;
  signerId: string;
};

export type EnvelopeStatus = "pending" | "viewed" | "completed" | "declined" | "expired" | "archived";

export type EnvelopeEventType =
  | "provider_email_sent"
  | "otp_sent"
  | "otp_verified"
  | "viewed"
  | "started"
  | "completed_by_signer"
  | "completed_via_api"
  | "declined"
  | "other";

export type EnvelopeEvent = {
  type: EnvelopeEventType;
  /** Raw provider event name, for audit display only. */
  providerType: string;
  at: string;
  signerId: string | null;
};

export type EnvelopeSnapshot = {
  ref: EnvelopeRef;
  status: EnvelopeStatus;
  /** True whenever the provider reports the envelope archived, whatever `status` says. */
  archived: boolean;
  externalId: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
  completedAt: string | null;
  expiresAt: string | null;
  /**
   * From provider events only. Where the provider's events cannot carry signer session data
   * (e.g. API events without IP or user agent) this is never "signer"; the authoritative value is
   * `NormalisedEvidence.completionSource`.
   */
  completionSource: CompletionSource;
  /** Ordered by time, oldest first. */
  events: EnvelopeEvent[];
};

export type WebhookVerification =
  | { ok: true; timestamp: number }
  | { ok: false; reason: "missing_signature" | "malformed_signature" | "signature_mismatch" | "stale_timestamp" | "future_timestamp" | "not_configured" };

export type ProviderEvent = {
  provider: ProviderId;
  providerType: string;
  /** Provider-neutral deduplication key, composed by the adapter. */
  dedupKey: string;
  /** A hint only: the envelope is always re-read from the API before any state change. */
  hint: { envelopeId: string | null; signerId: string | null; externalId: string | null };
};

/**
 * Test-mode markers seen through the provider API (design O1). A HEURISTIC that detects an
 * accidentally configured live credential; markers may be editable by an account admin, so it is
 * never proof of test mode. "not_proven" must block a sandbox-only send, and "test_markers_present"
 * is necessary but not sufficient: the sandbox guard also requires a Preview-only, branch-scoped
 * secret and a recorded owner attestation.
 */
export type TestModeMarkers = { result: "test_markers_present" | "not_proven"; heuristic: true; signals: string[] };

/**
 * Error classification for callers (§5.1 step 9): `definite_refusal` proves nothing was created;
 * `ambiguous` (timeout, 5xx, network, unparseable) proves nothing either way.
 */
/**
 * `refused_locally` MUST only be raised before any network call (configuration or a disallowed
 * route): the send flow maps it to send_failed because no envelope can exist.
 */
export type ProviderErrorKind = "definite_refusal" | "ambiguous" | "not_found" | "refused_locally";

export class ProviderError extends Error {
  readonly kind: ProviderErrorKind;
  readonly httpStatus: number | null;
  constructor(kind: ProviderErrorKind, message: string, httpStatus: number | null = null) {
    super(message);
    this.name = "ProviderError";
    this.kind = kind;
    this.httpStatus = httpStatus;
  }
}

export interface SigningProvider {
  readonly id: ProviderId;
  readonly capabilities: ProviderCapabilities;
  /** Never sends provider email; never completes anything. */
  createEnvelope(input: CreateEnvelopeInput): Promise<EnvelopeRef>;
  getEnvelope(ref: EnvelopeRef): Promise<EnvelopeSnapshot>;
  /** Returns ALL envelopes whose signer carries exactly this external id. */
  findByExternalId(externalId: string): Promise<EnvelopeSnapshot[]>;
  archiveEnvelope(ref: EnvelopeRef): Promise<void>;
  /** Server-side only: the descriptor contains the per-signer embed URL. */
  getEmbed(ref: EnvelopeRef, branding: BrandingTokens): Promise<EmbedDescriptor>;
  fetchEvidence(ref: EnvelopeRef): Promise<NormalisedEvidence>;
  /** Pure, no I/O. */
  verifyWebhook(rawBody: Buffer, headers: Headers, now: Date): WebhookVerification;
  /** Only after `verifyWebhook` succeeded. Throws on a malformed payload. */
  parseWebhook(rawBody: Buffer): ProviderEvent;
  /** Sandbox guard input (§10); a heuristic only, see `TestModeMarkers`. */
  detectTestModeMarkers(): Promise<TestModeMarkers>;
}

export const REQUIRED_CAPABILITIES: readonly (keyof ProviderCapabilities)[] = [
  "embeddedSigning",
  "emailOtp",
  "signedWebhooks",
  "reliablePoll",
  "lookupByExternalId",
  "distinguishesApiCompletion",
  "auditLogWithDocumentHashes",
  "providerSideExpiry",
];

/** Capabilities that are `false`; a non-empty result blocks sending. */
export function missingCapabilities(c: ProviderCapabilities): (keyof ProviderCapabilities)[] {
  return REQUIRED_CAPABILITIES.filter((k) => c[k] !== true);
}
