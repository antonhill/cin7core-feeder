import "server-only";
// Cancel a signing request (design record §5.1 step 7, §6, T7; PR8). Pure and injected.
//
// Rules:
//   * Only `sent`/`viewed` (an adopted, open envelope) can be cancelled: `sent`/`viewed` → `archived`.
//     `claimed`, `create_unconfirmed` and `completed_pending_recheck` are refused because an envelope or
//     a signature may exist; reconciliation resolves them. Terminal requests never change.
//   * The envelope is RE-READ first. If the provider no longer shows it open (signed, declined,
//     expired, archived) or its echoed tenancy is not this org and request, nothing is cancelled: the
//     shared lifecycle engine applies the provider state instead, and the user is told it changed.
//     A failed read refuses the cancel (fail closed): Toolbox never cancels blind.
//   * Toolbox state first (compare-and-set), then token revocation, then the provider archive.
//     A signature racing the cancel ends terminal with the late-completion flag (PR6), never accepted.
//   * The provider archive happens only while a fresh read still shows the envelope open and ours: a
//     signed envelope is never archived away (it is flagged late instead). A failed archive leaves the
//     request cancelled in Toolbox with every link dead; a signer who already had the provider form open
//     could still finish it, which is flagged late and never accepted. Repeating the cancel retries.
//   * #315: after a successful archive the envelope is read once more; a completion that raced the
//     archive is flagged late and its signed evidence is copied (never lost, never accepted).
import type { EnvelopeRef, SigningProvider } from "@/esign/provider";
import { tenancyMatches, TERMINAL, type ApplyOutcome, type LifecycleRequest } from "@/esign/lifecycle/apply";
import { isCancellable, isInFlight } from "@/esign/requests/status";

export interface CancelDeps {
  /** Org-scoped: returns null unless the request belongs to `orgId`. */
  load(orgId: string, requestId: string): Promise<LifecycleRequest | null>;
  provider: SigningProvider;
  /** The shared lifecycle engine (applyProviderState). */
  apply(req: LifecycleRequest): Promise<ApplyOutcome>;
  /** Compare-and-set on (id, org, state). */
  transition(orgId: string, requestId: string, from: string, to: string): Promise<boolean>;
  /** Revokes every unrevoked signing token of the request; returns how many. */
  revokeTokens(orgId: string, requestId: string): Promise<number>;
  log(event: string, fields: Record<string, string>): void;
}

export type CancelOutcome =
  | { status: "cancelled"; providerArchived: boolean }
  | { status: "already_cancelled"; providerArchived: boolean }
  | { status: "refused"; reason: "not_found" | "in_flight" | "finished" | "status_changed" | "provider_unreachable" };

/**
 * Archives the envelope at the provider ONLY while a fresh read still shows it open and ours. A
 * completed envelope (a signature that raced the cancel or arrived late) is never archived: the
 * lifecycle engine applies it instead, which on a terminal request only sets the late flag.
 */
async function archiveIfStillOpen(deps: CancelDeps, req: LifecycleRequest, ref: EnvelopeRef | null): Promise<boolean> {
  if (!ref || req.lateCompletionFlag) return false;
  let snap;
  try {
    snap = await deps.provider.getEnvelope(ref);
  } catch {
    return false;
  }
  if (snap.archived) {
    // Review S1: a repeat cancel after a failed post-archive read must still catch a completion
    // that raced the archive (the provider keeps the archived submission's evidence).
    if (snap.status === "completed") {
      deps.log("cancel_completed_during_archive", { requestId: req.id });
      try {
        await deps.apply({ ...req, state: "archived" });
      } catch {
        /* the completion webhook and the poller's late sweep retry */
      }
    }
    return true;
  }
  if (!tenancyMatches(req, snap)) {
    deps.log("cancel_archive_skipped", { requestId: req.id, reason: "tenancy" });
    return false;
  }
  if (snap.status !== "pending" && snap.status !== "viewed") {
    deps.log("cancel_archive_skipped", { requestId: req.id, reason: "not_open" });
    try {
      await deps.apply({ ...req, state: "archived" });
    } catch {
      /* the webhook and poller retry */
    }
    return false;
  }
  try {
    await deps.provider.archiveEnvelope(ref);
  } catch {
    return false;
  }
  await retainIfCompletedDuringArchive(deps, req, ref);
  return true;
}

/**
 * #315: a signature can land between the last read and the archive call. The provider keeps an
 * archived submission's completed documents and audit log (archive only sets archived_at) and
 * refuses form completion once archived, so one read AFTER the archive closes the window: if it
 * shows a completion, the lifecycle engine flags it late and copies the signed evidence into the
 * private bucket. A failed read here is not fatal: the provider still delivers the completion
 * webhook, which runs the same engine.
 */
async function retainIfCompletedDuringArchive(deps: CancelDeps, req: LifecycleRequest, ref: EnvelopeRef): Promise<void> {
  let after;
  try {
    after = await deps.provider.getEnvelope(ref);
  } catch {
    deps.log("cancel_post_archive_read_failed", { requestId: req.id });
    return;
  }
  if (after.status !== "completed") return;
  deps.log("cancel_completed_during_archive", { requestId: req.id });
  try {
    await deps.apply({ ...req, state: "archived" });
  } catch {
    /* the completion webhook and a repeated cancel retry the evidence copy */
  }
}

async function revokeQuietly(deps: CancelDeps, req: LifecycleRequest): Promise<number> {
  try {
    return await deps.revokeTokens(req.orgId, req.id);
  } catch {
    // The signing app already refuses every request that is not sent/viewed, so links are dead
    // even if revocation fails; the provider archive must still be attempted.
    deps.log("cancel_revoke_failed", { requestId: req.id });
    return 0;
  }
}

function refOf(deps: CancelDeps, req: LifecycleRequest): EnvelopeRef | null {
  if (!req.envelopeId || !req.signerId || req.provider !== deps.provider.id) return null;
  return { provider: deps.provider.id, envelopeId: req.envelopeId, signerId: req.signerId };
}

export async function cancelRequest(deps: CancelDeps, input: { orgId: string; requestId: string; actorUserId: string }): Promise<CancelOutcome> {
  const req = await deps.load(input.orgId, input.requestId);
  if (!req || req.orgId !== input.orgId) return { status: "refused", reason: "not_found" };

  if (req.state === "archived") {
    // Idempotent repeat: make sure every link is dead and retry the provider archive (only if still open).
    await revokeQuietly(deps, req);
    const providerArchived = await archiveIfStillOpen(deps, req, refOf(deps, req));
    deps.log("cancel_repeat", { requestId: req.id, providerArchived: String(providerArchived) });
    return { status: "already_cancelled", providerArchived };
  }
  if (isInFlight(req.state)) return { status: "refused", reason: "in_flight" };
  if (TERMINAL.has(req.state) || !isCancellable(req.state)) return { status: "refused", reason: "finished" };

  const ref = refOf(deps, req);
  if (!ref) return { status: "refused", reason: "in_flight" }; // sent/viewed always has one (0131 check)

  let open: boolean;
  try {
    const snap = await deps.provider.getEnvelope(ref);
    open = !snap.archived && (snap.status === "pending" || snap.status === "viewed") && tenancyMatches(req, snap);
  } catch {
    return { status: "refused", reason: "provider_unreachable" };
  }
  if (!open) {
    // The provider moved on (or the envelope is not ours): let the lifecycle engine decide.
    try {
      await deps.apply(req);
    } catch {
      /* the webhook and poller retry; the user is told the status changed either way */
    }
    return { status: "refused", reason: "status_changed" };
  }

  if (!(await deps.transition(req.orgId, req.id, req.state, "archived"))) {
    // A concurrent cancel won: report it as cancelled, not as a provider change.
    const now = await deps.load(input.orgId, input.requestId);
    if (now?.state === "archived") return { status: "already_cancelled", providerArchived: await archiveIfStillOpen(deps, now, refOf(deps, now)) };
    return { status: "refused", reason: "status_changed" };
  }
  const revoked = await revokeQuietly(deps, req);
  // Re-read again: a signature between the first read and the CAS must not be archived away.
  const providerArchived = await archiveIfStillOpen(deps, { ...req, state: "archived" }, ref);
  deps.log("cancelled", { requestId: req.id, from: req.state, revokedTokens: String(revoked), providerArchived: String(providerArchived) });
  return { status: "cancelled", providerArchived };
}

export function cancelMessage(o: CancelOutcome): { ok: boolean; message: string } {
  switch (o.status) {
    case "cancelled":
      return {
        ok: true,
        message: o.providerArchived
          ? "Cancelled. The signing link no longer works."
          : "Cancelled in Toolbox: the signing link no longer opens. The provider copy could not be archived yet, so a signer who already had the form open could still finish it; such a signature is flagged as late and never accepted. Cancel again later to retry.",
      };
    case "already_cancelled":
      return { ok: true, message: o.providerArchived ? "This request was already cancelled." : "This request was already cancelled. The provider copy is not archived (it is no longer open, could not be reached, or was signed late and is kept as evidence)." };
    case "refused":
      switch (o.reason) {
        case "in_flight":
          return { ok: false, message: "This request cannot be cancelled while it is being confirmed or verified, because a signature may exist. Check its status first." };
        case "finished":
          return { ok: false, message: "This request has already finished and cannot be cancelled." };
        case "status_changed":
          return { ok: false, message: "The signing status changed at the provider, so nothing was cancelled. Refresh to see the current status." };
        case "provider_unreachable":
          return { ok: false, message: "The signing provider could not be reached, so nothing was cancelled. Try again shortly." };
        default:
          return { ok: false, message: "This request was not found." };
      }
  }
}
