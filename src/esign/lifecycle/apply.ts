import "server-only";
// Request lifecycle after send (design record §5.3 steps 3-6, §6). Shared by the webhook (PR6) and
// the poller (PR7): both only ever trigger `applyProviderState`, which RE-READS the envelope from
// the provider API (a webhook body is a hint, never the source of truth) and applies the state
// machine with compare-and-set transitions. Pure and injected.
//
// Fail-closed rules (§6):
//   * Terminal states never change. A provider completion for a terminal request other than
//     `accepted` only sets late_completion_flag, and its signed evidence is copied and retained (#315).
//   * `accepted` is reachable only from completed_pending_recheck, only when ALL five acceptance
//     conditions hold on a provider re-read at that moment.
//   * A failure to OBTAIN an input (provider read, evidence fetch, bucket write, Cin7 GET) is
//     transient: nothing changes and the caller retries. `needs_review` is only for definite
//     negative evidence (a check that completed and failed).
import type { EnvelopeRef, EnvelopeSnapshot, NormalisedEvidence, SigningProvider } from "@/esign/provider";
import { ProviderError } from "@/esign/provider";
import type { QuoteValidationReport } from "@/esign/quote/validate";
import type { QuoteSnapshot } from "@/esign/quote/normalize";

export const TERMINAL = new Set(["accepted", "declined", "expired", "archived", "superseded", "rejected_api_completion", "send_failed", "needs_review"]);

export interface LifecycleRequest {
  id: string;
  orgId: string;
  state: string;
  instanceId: string;
  saleId: string;
  commercialSha256: string;
  originalPdfSha256: string;
  providerMode: "test" | "live";
  provider: string;
  envelopeId: string | null;
  signerId: string | null;
  requiredVerification: string;
  lateCompletionFlag: boolean;
  /** Set by the trigger when the request entered completed_pending_recheck (null = never did). */
  completedAt: Date | null;
  /** Toolbox expiry. */
  expiresAt: Date;
}

/**
 * Thrown by an input source when the failure is DEFINITE, not transient (e.g. the Cin7 instance
 * is inactive or gone). The engine maps it to needs_review instead of retrying forever.
 */
export class DefiniteInputFailure extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "DefiniteInputFailure";
  }
}

export type EvidenceKind = "signed_pdf" | "audit_log";
/** `unstorable`: the evidence can never be stored (empty, or over the bucket's size limit). */
export type StoreResult = "stored" | "exists_same" | "exists_different" | "unstorable";

export interface LifecycleRepo {
  /** Compare-and-set; true only if the row moved from `from` to `to`. */
  transition(requestId: string, from: string, to: string): Promise<boolean>;
  /** Sets late_completion_flag on a terminal, non-accepted request (idempotent). */
  flagLate(requestId: string): Promise<void>;
  /** Private bucket (no upsert) + insert-only esign_documents row. Idempotent on re-processing. */
  storeEvidence(req: LifecycleRequest, kind: EvidenceKind, bytes: Uint8Array, sha256: string, signatureValid: boolean | null): Promise<StoreResult>;
}

export interface LifecycleDeps {
  provider: SigningProvider;
  repo: LifecycleRepo;
  /** reconcileUnconfirmed (PR4), by ids only. */
  reconcile(orgId: string, requestId: string): Promise<{ status: string }>;
  cin7GetSale(orgId: string, instanceId: string, saleId: string): Promise<unknown>;
  validate(raw: unknown): QuoteValidationReport;
  commercialHash(snapshot: QuoteSnapshot): string;
  sha256(bytes: Uint8Array): string;
  /** Allow-listed fields only (never bodies, evidence, PDFs or personal data). */
  log(event: string, fields: Record<string, string>): void;
}

export type ApplyOutcome =
  | { result: "transitioned"; from: string; to: string; reason?: string }
  | { result: "late_flagged" }
  | { result: "unchanged"; reason: string }
  | { result: "retry"; reason: string };

const unchanged = (reason: string): ApplyOutcome => ({ result: "unchanged", reason });
const retry = (reason: string): ApplyOutcome => ({ result: "retry", reason });

async function move(deps: LifecycleDeps, req: LifecycleRequest, to: string, reason?: string): Promise<ApplyOutcome> {
  const won = await deps.repo.transition(req.id, req.state, to);
  // Another process moved it first. Report a retry, not success: the event is then not marked done,
  // and a re-delivery re-reads the new state (re-processing is idempotent).
  if (!won) return retry("lost_race");
  deps.log("transition", { requestId: req.id, from: req.state, to, reason: reason ?? "-" });
  return { result: "transitioned", from: req.state, to, reason };
}

/** Echoed metadata and external id must name exactly this org and request (§5.3 step 4). */
export function tenancyMatches(req: LifecycleRequest, snap: EnvelopeSnapshot): boolean {
  return snap.externalId === req.id && snap.metadata.request_id === req.id && snap.metadata.org_id === req.orgId;
}

export async function applyProviderState(deps: LifecycleDeps, req: LifecycleRequest): Promise<ApplyOutcome> {
  if (req.state === "claimed") return unchanged("claimed"); // stale claims are the poller's (§5.4)
  if (req.state === "create_unconfirmed") {
    try {
      const out = await deps.reconcile(req.orgId, req.id);
      return out.status === "sent" ? { result: "transitioned", from: "create_unconfirmed", to: "sent" } : unchanged(`reconcile_${out.status}`);
    } catch {
      return retry("reconcile_failed");
    }
  }
  if (!req.envelopeId || !req.signerId || req.provider !== deps.provider.id) return unchanged("no_adopted_envelope");
  const ref: EnvelopeRef = { provider: deps.provider.id, envelopeId: req.envelopeId, signerId: req.signerId };

  let snap: EnvelopeSnapshot;
  try {
    snap = await deps.provider.getEnvelope(ref);
  } catch (e) {
    // A terminal request never changes, so nothing about its envelope is worth retrying for.
    if (TERMINAL.has(req.state)) return unchanged("terminal");
    // `not_found` is NOT treated as final here: a misconfigured or rotated API key makes every
    // read 404. The PR7 poller confirms persistence across reads before any escalation.
    if (e instanceof ProviderError && e.kind === "not_found") {
      deps.log("envelope_not_found", { requestId: req.id });
      return unchanged("envelope_not_found");
    }
    return retry("provider_read_failed");
  }

  if (TERMINAL.has(req.state)) {
    // Late = the provider completed a request that went terminal WITHOUT ever reaching
    // completed_pending_recheck (e.g. superseded, expired, cancelled). A completion that was
    // evaluated and rejected (rejected_api_completion, needs_review from the re-check) is not late.
    if (snap.status === "completed" && req.state !== "accepted" && req.completedAt === null) return retainLateCompletion(deps, req, snap);
    return unchanged("terminal");
  }

  if (!tenancyMatches(req, snap)) {
    deps.log("security_tenancy_mismatch", { requestId: req.id });
    return move(deps, req, "needs_review", "tenancy_mismatch");
  }
  // Toolbox archives an adopted envelope only after its own terminal transition (cancel, supersede).
  if (snap.archived) return move(deps, req, "needs_review", "archived_by_provider");

  switch (snap.status) {
    case "pending":
      return req.state === "completed_pending_recheck" ? move(deps, req, "needs_review", "status_regressed") : unchanged("pending");
    case "viewed":
      if (req.state === "completed_pending_recheck") return move(deps, req, "needs_review", "status_regressed");
      return req.state === "sent" ? move(deps, req, "viewed") : unchanged("already_viewed");
    case "declined":
      return req.state === "completed_pending_recheck" ? move(deps, req, "needs_review", "declined_after_completion") : move(deps, req, "declined");
    case "expired":
      return req.state === "completed_pending_recheck" ? move(deps, req, "needs_review", "expired_after_completion") : move(deps, req, "expired");
    case "archived":
      return move(deps, req, "needs_review", "archived_by_provider");
    case "completed": {
      let current = req;
      if (req.state === "sent" || req.state === "viewed") {
        const moved = await move(deps, req, "completed_pending_recheck");
        if (moved.result !== "transitioned") return moved;
        current = { ...req, state: "completed_pending_recheck" };
      }
      return evaluateAcceptance(deps, current, snap);
    }
  }
}

/**
 * A late completion is NEVER accepted, but its signed evidence is never lost either (#315): the
 * request is flagged first, then the signed PDF and audit log are copied into the private bucket
 * (insert-only rows, retention hold) while the provider still serves them. Copying is idempotent,
 * so a re-delivery or a repeated cancel only confirms what is stored. A transient failure to
 * obtain or store the evidence is a retry (the webhook answers 503 and the provider re-delivers).
 * Evidence is copied only for an envelope whose echoed tenancy names this org and request.
 */
async function retainLateCompletion(deps: LifecycleDeps, req: LifecycleRequest, snap: EnvelopeSnapshot): Promise<ApplyOutcome> {
  if (!req.lateCompletionFlag) {
    await deps.repo.flagLate(req.id);
    deps.log("late_completion", { requestId: req.id, state: req.state });
  }
  if (!tenancyMatches(req, snap)) {
    deps.log("security_tenancy_mismatch", { requestId: req.id });
    return { result: "late_flagged" };
  }
  const ref: EnvelopeRef = { provider: deps.provider.id, envelopeId: req.envelopeId as string, signerId: req.signerId as string };
  let ev: NormalisedEvidence;
  try {
    ev = await deps.provider.fetchEvidence(ref);
  } catch {
    deps.log("late_evidence_pending", { requestId: req.id, reason: "fetch_failed" });
    return retry("late_evidence_fetch_failed");
  }
  let signed: StoreResult;
  let audit: StoreResult;
  try {
    signed = await deps.repo.storeEvidence(req, "signed_pdf", ev.signedPdf, ev.signedSha256, ev.signatureValid);
    audit = await deps.repo.storeEvidence(req, "audit_log", ev.auditLog, deps.sha256(ev.auditLog), null);
  } catch {
    deps.log("late_evidence_pending", { requestId: req.id, reason: "store_failed" });
    return retry("late_evidence_store_failed");
  }
  // Definite outcomes are not retried; they are logged for the operator (never silently dropped).
  if (signed === "unstorable" || audit === "unstorable" || signed === "exists_different" || audit === "exists_different") {
    deps.log("late_evidence_problem", { requestId: req.id, signed, audit });
  } else {
    deps.log("late_evidence_retained", { requestId: req.id, signed, audit });
  }
  return { result: "late_flagged" };
}

/**
 * The five acceptance conditions of §6, in a fixed order. Internal: the envelope reference is
 * always the request's own adopted one, never a caller's.
 */
async function evaluateAcceptance(deps: LifecycleDeps, req: LifecycleRequest, snap: EnvelopeSnapshot): Promise<ApplyOutcome> {
  if (req.state !== "completed_pending_recheck" || !req.envelopeId || !req.signerId) return unchanged("not_pending_recheck");
  const ref: EnvelopeRef = { provider: deps.provider.id, envelopeId: req.envelopeId, signerId: req.signerId };
  let ev: NormalisedEvidence;
  try {
    ev = await deps.provider.fetchEvidence(ref);
  } catch {
    return retry("evidence_fetch_failed");
  }

  // Condition 5 (storage) first, so the evidence is retained whatever the verdict (§7 hold).
  let signed: StoreResult;
  let audit: StoreResult;
  try {
    signed = await deps.repo.storeEvidence(req, "signed_pdf", ev.signedPdf, ev.signedSha256, ev.signatureValid);
    audit = await deps.repo.storeEvidence(req, "audit_log", ev.auditLog, deps.sha256(ev.auditLog), null);
  } catch {
    return retry("evidence_store_failed");
  }
  if (signed === "unstorable" || audit === "unstorable") return move(deps, req, "needs_review", "evidence_unstorable");
  if (signed === "exists_different" || audit === "exists_different") return move(deps, req, "needs_review", "evidence_changed");


  // Condition 1: completion source.
  if (ev.completionSource === "api") return move(deps, req, "rejected_api_completion", "api_completion");
  if (ev.completionSource !== "signer") return move(deps, req, "needs_review", "completion_source_unknown");
  // Toolbox's own expiry, after condition 1 so an API completion is always rejected as such: a
  // completion after the Toolbox expiry is never accepted (provider expiry is the same moment, but
  // the provider is not the only guard).
  const completedAt = snap.completedAt ? Date.parse(snap.completedAt) : Number.NaN;
  if (Number.isNaN(completedAt)) return move(deps, req, "needs_review", "completion_time_missing");
  if (completedAt > req.expiresAt.getTime()) return move(deps, req, "needs_review", "completed_after_expiry");
  // Condition 2: the required verification passed, timestamped by a provider event.
  if (ev.signerVerification.method !== req.requiredVerification || !ev.signerVerification.passedAt || Number.isNaN(Date.parse(ev.signerVerification.passedAt))) {
    return move(deps, req, "needs_review", "verification_not_evidenced");
  }
  // Condition 3: the signer session chain with IP and user agent.
  const s = ev.signerSession;
  if (!s.viewed || !s.started || !s.completed || !s.ip || !s.userAgent) return move(deps, req, "needs_review", "session_chain_incomplete");
  // Condition 5 (integrity): signature valid; the provider signed exactly the stored original.
  if (!ev.signatureValid) return move(deps, req, "needs_review", "signature_invalid");
  if ((ev.originalSha256FromProvider ?? "").toLowerCase() !== req.originalPdfSha256.toLowerCase()) return move(deps, req, "needs_review", "original_hash_mismatch");
  // A sandbox request must carry the provider's test stamp, and a live one must not.
  if (ev.providerTestModeStamp !== (req.providerMode === "test")) return move(deps, req, "needs_review", "test_mode_stamp_mismatch");

  // Condition 4: a fresh Cin7 read passes the full contract and status policy with the same hash.
  let raw: unknown;
  try {
    raw = await deps.cin7GetSale(req.orgId, req.instanceId, req.saleId);
  } catch (e) {
    if (e instanceof DefiniteInputFailure) return move(deps, req, "needs_review", e.code);
    return retry("cin7_read_failed");
  }
  const report = deps.validate(raw);
  if (report.verdict !== "PASS" || !report.snapshot || report.snapshot.saleId !== req.saleId) return move(deps, req, "needs_review", "quote_policy_failed");
  if (deps.commercialHash(report.snapshot) !== req.commercialSha256) return move(deps, req, "needs_review", "quote_changed");

  return move(deps, req, "accepted");
}
