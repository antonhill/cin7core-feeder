import "server-only";
// Reconciliation poller (design record §5.4). One bounded batch per run, under a single-holder
// lease. It reuses PR6's lifecycle engine (`applyProviderState`) for every provider-driven
// transition, and adds only what needs no provider event:
//   * Toolbox expiry of sent/viewed requests, applied BEFORE and independently of any provider
//     read (an envelope that 404s still expires);
//   * stale `claimed` rows (the process died between claim and the create outcome) ->
//     create_unconfirmed, only after the create timeout plus a wide margin;
//   * create_unconfirmed -> send_failed attempts after each reconciliation; the 0131 trigger
//     itself enforces "at least 3 empty lookups spanning 30 minutes, none found";
//   * an age bound on completed_pending_recheck: persistently failing re-checks escalate to
//     needs_review instead of retrying forever;
//   * a bounded sweep that archives orphan or duplicate envelopes, NEVER an adopted one.
// Counts only are returned: no ids, names or amounts.
import type { EnvelopeRef, SigningProvider } from "@/esign/provider";
import type { ApplyOutcome, LifecycleRequest } from "@/esign/lifecycle/apply";

export const POLLER = {
  batchSize: 25,
  /** Skip rows touched this recently (a webhook is probably processing them). */
  minAgeSeconds: 60,
  /** DocuSeal create timeout is 15 s; ten minutes is far beyond any live create. */
  staleClaimSeconds: 600,
  /** completed_pending_recheck older than this with a still-failing re-check -> needs_review. */
  recheckTimeoutSeconds: 24 * 3600,
  sweepDays: 7,
  sweepLimit: 25,
  leaseSeconds: 300,
} as const;

export interface PollerRequest extends LifecycleRequest {
  createdAt: Date;
}

export interface PollerRepo {
  takeLease(holder: string, ttlSeconds: number): Promise<boolean>;
  releaseLease(holder: string): Promise<void>;
  cleanup(): Promise<void>;
  /** Non-terminal requests, least recently updated first, not updated since `olderThan`. */
  candidates(opts: { orgId: string | null; olderThan: Date; limit: number }): Promise<PollerRequest[]>;
  /** send_failed since `since`, and adopted requests with a recorded 'many' lookup. */
  sweepCandidates(opts: { orgId: string | null; since: Date; limit: number }): Promise<PollerRequest[]>;
  /** Compare-and-set. Returns false when the row was not in `from`; throws when the 0131 trigger refuses. */
  transition(requestId: string, from: string, to: string): Promise<boolean>;
}

export interface PollerDeps {
  repo: PollerRepo;
  provider: SigningProvider;
  apply(req: LifecycleRequest): Promise<ApplyOutcome>;
  now(): Date;
  holder: string;
  log(event: string, fields: Record<string, string>): void;
}

export interface PollerCounts {
  skipped?: "lease_busy";
  examined: number;
  expired: number;
  staleClaims: number;
  sendFailed: number;
  transitioned: number;
  lateFlagged: number;
  retries: number;
  recheckTimeouts: number;
  archivedOrphans: number;
  errors: number;
}

const zero = (): PollerCounts => ({ examined: 0, expired: 0, staleClaims: 0, sendFailed: 0, transitioned: 0, lateFlagged: 0, retries: 0, recheckTimeouts: 0, archivedOrphans: 0, errors: 0 });

async function cas(deps: PollerDeps, req: LifecycleRequest, to: string): Promise<boolean> {
  try {
    return await deps.repo.transition(req.id, req.state, to);
  } catch {
    return false; // the 0131 trigger refused (e.g. send_failed window not yet met)
  }
}

async function archiveQuietly(provider: SigningProvider, ref: EnvelopeRef): Promise<boolean> {
  try {
    await provider.archiveEnvelope(ref);
    return true;
  } catch {
    return false; // a later run retries
  }
}

export async function runReconcileBatch(deps: PollerDeps, opts: { orgId: string | null } = { orgId: null }): Promise<PollerCounts> {
  const counts = zero();
  if (!(await deps.repo.takeLease(deps.holder, POLLER.leaseSeconds))) return { ...counts, skipped: "lease_busy" };
  try {
    await deps.repo.cleanup().catch(() => undefined);
    const now = deps.now();
    const rows = await deps.repo.candidates({ orgId: opts.orgId, olderThan: new Date(now.getTime() - POLLER.minAgeSeconds * 1000), limit: POLLER.batchSize });
    for (const req of rows) {
      counts.examined++;
      try {
        await processOne(deps, req, now, counts);
      } catch {
        counts.errors++;
      }
    }
    await sweep(deps, opts.orgId, now, counts);
    return counts;
  } finally {
    await deps.repo.releaseLease(deps.holder).catch(() => undefined);
  }
}

async function processOne(deps: PollerDeps, req: PollerRequest, now: Date, counts: PollerCounts): Promise<void> {
  // 1. Toolbox expiry first, with no provider read.
  if ((req.state === "sent" || req.state === "viewed") && req.expiresAt.getTime() <= now.getTime()) {
    if (await cas(deps, req, "expired")) {
      counts.expired++;
      deps.log("expired", { requestId: req.id });
      if (req.envelopeId && req.signerId) await archiveQuietly(deps.provider, { provider: deps.provider.id, envelopeId: req.envelopeId, signerId: req.signerId });
    }
    return;
  }
  // 2. A claim whose create outcome was never recorded.
  if (req.state === "claimed") {
    if (now.getTime() - req.createdAt.getTime() >= POLLER.staleClaimSeconds * 1000 && (await cas(deps, req, "create_unconfirmed"))) counts.staleClaims++;
    return;
  }
  // 3. Everything else goes through the shared engine (re-read, state machine, acceptance).
  const out = await deps.apply(req);
  tally(out, counts);
  if (req.state === "create_unconfirmed" && out.result === "unchanged") {
    // The trigger decides whether the reconciliation window is complete.
    if (await cas(deps, req, "send_failed")) {
      counts.sendFailed++;
      deps.log("send_failed", { requestId: req.id });
    }
  }
  // 4. Age bound for a re-check that keeps failing (transient forever is not acceptable).
  if (req.state === "completed_pending_recheck" && (out.result === "retry" || out.result === "unchanged") && req.completedAt && now.getTime() - req.completedAt.getTime() >= POLLER.recheckTimeoutSeconds * 1000) {
    if (await cas(deps, req, "needs_review")) {
      counts.recheckTimeouts++;
      deps.log("recheck_timeout", { requestId: req.id, reason: "reason" in out ? out.reason : "-" });
    }
  }
}

function tally(out: ApplyOutcome, counts: PollerCounts): void {
  if (out.result === "transitioned") counts.transitioned++;
  else if (out.result === "late_flagged") counts.lateFlagged++;
  else if (out.result === "retry") counts.retries++;
}

/**
 * Archives envelopes Toolbox will never use: every match of a send_failed request (it has no
 * adopted envelope, and no token can be issued for a terminal request), and every NON-adopted
 * match of a request with recorded duplicates. Only matches whose echoed tenancy names this exact
 * org and request are touched; an adopted envelope is never archived.
 */
async function sweep(deps: PollerDeps, orgId: string | null, now: Date, counts: PollerCounts): Promise<void> {
  let rows: PollerRequest[];
  try {
    rows = await deps.repo.sweepCandidates({ orgId, since: new Date(now.getTime() - POLLER.sweepDays * 86400 * 1000), limit: POLLER.sweepLimit });
  } catch {
    counts.errors++;
    return;
  }
  for (const req of rows) {
    let matches;
    try {
      matches = await deps.provider.findByExternalId(req.id);
    } catch {
      counts.errors++;
      continue;
    }
    for (const m of matches) {
      const ours = m.externalId === req.id && m.metadata.request_id === req.id && m.metadata.org_id === req.orgId;
      const adopted = req.envelopeId !== null && m.ref.envelopeId === req.envelopeId;
      if (!ours || adopted || m.archived) continue;
      if (await archiveQuietly(deps.provider, m.ref)) {
        counts.archivedOrphans++;
        deps.log("orphan_archived", { requestId: req.id });
      }
    }
  }
}
