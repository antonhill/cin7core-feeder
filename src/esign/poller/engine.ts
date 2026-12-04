import "server-only";
// Reconciliation poller (design record §5.4). One bounded, time-budgeted batch per run, under a
// single-holder lease. It reuses PR6's lifecycle engine (`applyProviderState`) for every
// provider-driven transition, and adds only what needs no provider event:
//   * Toolbox expiry of sent/viewed requests, applied independently of any provider read once
//     the expiry plus a grace period has passed (the grace lets a completion made just before
//     the deadline be applied first; token, resolve and the provider envelope already close at
//     the expiry itself);
//   * stale `claimed` rows -> create_unconfirmed, only after the create timeout plus a wide margin;
//   * create_unconfirmed -> send_failed attempted only after a clean empty reconciliation; the
//     0131 trigger itself enforces "at least 3 empty lookups spanning 30 minutes, none found";
//   * age bounds: create_unconfirmed and a persistently failing completed_pending_recheck
//     escalate to needs_review instead of retrying forever;
//   * a bounded, throttled sweep that archives orphan or duplicate envelopes, NEVER an adopted one.
// Candidates are PRIORITISED (overdue; then each in-progress state under its own cap; then
// waiting requests), and every non-overdue class is read as a RANDOM wrapping window, so rows that
// stay unchanged can never starve the others and no fixed schedule can alias rows away.
// Counts only are returned: no ids, names or amounts.
import type { EnvelopeRef, SigningProvider } from "@/esign/provider";
import type { ApplyOutcome, LifecycleRequest } from "@/esign/lifecycle/apply";

export const POLLER = {
  /** Per-run caps for each candidate class (total <= 30). */
  dueLimit: 10,
  /** Per-state caps for in-progress work, so stuck rows of one state cannot starve another. */
  claimedLimit: 3,
  unconfirmedLimit: 4,
  recheckLimit: 4,
  rotationLimit: 10,
  /** Skip rows touched this recently (a webhook is probably processing them). */
  minAgeSeconds: 60,
  /** Toolbox expiry is applied without a provider read only after this grace. */
  expiryGraceSeconds: 15 * 60,
  /** DocuSeal create timeout is 15 s; ten minutes is far beyond any live create. */
  staleClaimSeconds: 600,
  /** completed_pending_recheck older than this with a still-failing re-check -> needs_review. */
  recheckTimeoutSeconds: 24 * 3600,
  /** create_unconfirmed older than this that never resolved -> needs_review. */
  unconfirmedTimeoutSeconds: 7 * 86400,
  sweepDays: 7,
  sweepFailedLimit: 12,
  sweepDuplicateLimit: 13,
  /** #315 backstop: terminal requests re-read per sweep for a late completion with no evidence. */
  sweepLateLimit: 10,
  /** The sweep (paid provider lookups) runs at most this often per scope. */
  sweepEverySeconds: 15 * 60,
  /** "Reconcile now" at most this often per org. */
  orgCooldownSeconds: 300,
  /** Stop starting new rows after this, so the sweep and the lease release always run. */
  budgetMs: 200_000,
  /** Lease TTL: above the 300 s maxDuration of every entry point, with a margin. */
  leaseSeconds: 360,
} as const;

export interface PollerRequest extends LifecycleRequest {
  createdAt: Date;
}

export interface PollerRepo {
  takeLease(holder: string, ttlSeconds: number): Promise<boolean>;
  releaseLease(holder: string): Promise<void>;
  cleanup(): Promise<void>;
  /** esign_rate_limit_hit on a domain-separated subject: true = allowed now. */
  cooldown(subject: string, windowSeconds: number): Promise<boolean>;
  /** sent/viewed whose expiry is at or before `before`. */
  dueForExpiry(opts: { orgId: string | null; before: Date; limit: number }): Promise<PollerRequest[]>;
  /**
   * One in-progress state, not updated since `olderThan` (and for `claimed`, created before
   * `createdBefore`), as a window starting at a RANDOM offset that wraps: every row is reachable
   * on every run, so no fixed schedule can systematically skip rows (no starvation, no aliasing).
   */
  inProgress(opts: { orgId: string | null; state: "claimed" | "create_unconfirmed" | "completed_pending_recheck"; olderThan: Date; createdBefore?: Date; limit: number }): Promise<PollerRequest[]>;
  /** sent/viewed not updated since `olderThan`, as a random wrapping window (same as above). */
  waiting(opts: { orgId: string | null; olderThan: Date; limit: number }): Promise<PollerRequest[]>;
  /** send_failed (and envelope-less needs_review) since `since`. */
  sweepFailed(opts: { orgId: string | null; since: Date; limit: number }): Promise<PollerRequest[]>;
  /** Adopted requests with a recorded 'many' lookup since `since`, most recent first. */
  sweepDuplicates(opts: { orgId: string | null; since: Date; limit: number }): Promise<PollerRequest[]>;
  /**
   * #315 backstop: archived/superseded/expired requests with an adopted envelope, terminal since
   * `since`, never completed in Toolbox, with NO signed evidence stored (a random subset of at most
   * `limit`). The lifecycle engine re-reads each: a late completion is flagged and its evidence copied.
   */
  sweepLate(opts: { orgId: string | null; since: Date; limit: number }): Promise<PollerRequest[]>;
  /** Compare-and-set. Returns false when the row was not in `from`; throws when the 0131 trigger refuses. */
  transition(requestId: string, from: string, to: string): Promise<boolean>;
}

export interface PollerDeps {
  repo: PollerRepo;
  provider: SigningProvider;
  apply(req: LifecycleRequest): Promise<ApplyOutcome>;
  now(): Date;
  /** Monotonic-ish clock for the time budget (defaults to Date.now). */
  clockMs?: () => number;
  holder: string;
  log(event: string, fields: Record<string, string>): void;
}

export interface PollerCounts {
  skipped?: "busy";
  examined: number;
  expired: number;
  staleClaims: number;
  sendFailed: number;
  transitioned: number;
  lateFlagged: number;
  retries: number;
  timeouts: number;
  archivedOrphans: number;
  errors: number;
  budgetExhausted: boolean;
  swept: boolean;
}

const zero = (): PollerCounts => ({ examined: 0, expired: 0, staleClaims: 0, sendFailed: 0, transitioned: 0, lateFlagged: 0, retries: 0, timeouts: 0, archivedOrphans: 0, errors: 0, budgetExhausted: false, swept: false });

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

/**
 * #315: one read after an archive. A signature that landed just before it (the provider keeps an
 * archived submission's documents and refuses form completion once archived) is handed to the
 * engine, which flags it late and copies the evidence. A failed read is left to the webhook and the
 * late sweep.
 */
async function retainIfCompletedDuringArchive(deps: PollerDeps, req: LifecycleRequest, ref: EnvelopeRef, counts: PollerCounts): Promise<void> {
  try {
    const after = await deps.provider.getEnvelope(ref);
    if (after.status !== "completed") return;
    deps.log("completed_during_archive", { requestId: req.id });
    if ((await deps.apply(req)).result === "late_flagged") counts.lateFlagged++;
  } catch {
    /* the completion webhook and the late sweep retry */
  }
}

const scopeKey = (orgId: string | null) => orgId ?? "all";

export async function runReconcileBatch(deps: PollerDeps, opts: { orgId: string | null } = { orgId: null }): Promise<PollerCounts> {
  const counts = zero();
  const clock = deps.clockMs ?? Date.now;
  const started = clock();
  // An org-triggered run is rate-limited per org BEFORE it can take the global lease.
  if (opts.orgId && !(await deps.repo.cooldown(`reconcile-now:${opts.orgId}`, POLLER.orgCooldownSeconds))) return { ...counts, skipped: "busy" };
  if (!(await deps.repo.takeLease(deps.holder, POLLER.leaseSeconds))) return { ...counts, skipped: "busy" };
  try {
    await deps.repo.cleanup().catch(() => undefined);
    const now = deps.now();
    const olderThan = new Date(now.getTime() - POLLER.minAgeSeconds * 1000);
    const seen = new Set<string>();
    const queue: PollerRequest[] = [];
    const add = (rows: PollerRequest[]) => {
      for (const r of rows) {
        if (seen.has(r.id)) continue;
        seen.add(r.id);
        queue.push(r);
      }
    };
    // Priority order: overdue, then work in progress, then a rotating window of waiting requests.
    add(await deps.repo.dueForExpiry({ orgId: opts.orgId, before: new Date(now.getTime() - POLLER.expiryGraceSeconds * 1000), limit: POLLER.dueLimit }));
    add(await deps.repo.inProgress({ orgId: opts.orgId, state: "claimed", olderThan, createdBefore: new Date(now.getTime() - POLLER.staleClaimSeconds * 1000), limit: POLLER.claimedLimit }));
    add(await deps.repo.inProgress({ orgId: opts.orgId, state: "create_unconfirmed", olderThan, limit: POLLER.unconfirmedLimit }));
    add(await deps.repo.inProgress({ orgId: opts.orgId, state: "completed_pending_recheck", olderThan, limit: POLLER.recheckLimit }));
    add(await deps.repo.waiting({ orgId: opts.orgId, olderThan, limit: POLLER.rotationLimit }));
    for (const req of queue) {
      if (clock() - started >= POLLER.budgetMs) {
        counts.budgetExhausted = true;
        break;
      }
      counts.examined++;
      try {
        await processOne(deps, req, now, counts);
      } catch {
        counts.errors++; // one bad row never abandons the rest of the batch
      }
    }
    if (clock() - started < POLLER.budgetMs && (await deps.repo.cooldown(`sweep:${scopeKey(opts.orgId)}`, POLLER.sweepEverySeconds).catch(() => false))) {
      counts.swept = true;
      await sweep(deps, opts.orgId, now, counts, () => clock() - started >= POLLER.budgetMs);
    }
    return counts;
  } finally {
    await deps.repo.releaseLease(deps.holder).catch(() => undefined);
  }
}

async function processOne(deps: PollerDeps, req: PollerRequest, now: Date, counts: PollerCounts): Promise<void> {
  const ageOf = (d: Date | null) => (d ? now.getTime() - d.getTime() : 0);
  // 1. Toolbox expiry (plus grace), with no provider read.
  if ((req.state === "sent" || req.state === "viewed") && req.expiresAt.getTime() + POLLER.expiryGraceSeconds * 1000 <= now.getTime()) {
    if (await cas(deps, req, "expired")) {
      counts.expired++;
      deps.log("expired", { requestId: req.id });
      if (req.envelopeId && req.signerId && req.provider === deps.provider.id) {
        const ref = { provider: deps.provider.id, envelopeId: req.envelopeId, signerId: req.signerId };
        if (await archiveQuietly(deps.provider, ref)) await retainIfCompletedDuringArchive(deps, { ...req, state: "expired" }, ref, counts);
      }
    }
    return;
  }
  // 2. A claim whose create outcome was never recorded.
  if (req.state === "claimed") {
    if (ageOf(req.createdAt) >= POLLER.staleClaimSeconds * 1000 && (await cas(deps, req, "create_unconfirmed"))) counts.staleClaims++;
    return;
  }
  // 3. Everything else goes through the shared engine (re-read, state machine, acceptance).
  let out: ApplyOutcome;
  try {
    out = await deps.apply(req);
  } catch {
    counts.errors++;
    out = { result: "retry", reason: "apply_threw" };
  }
  if (out.result === "transitioned") counts.transitioned++;
  else if (out.result === "late_flagged") counts.lateFlagged++;
  else if (out.result === "retry") counts.retries++;
  const stuck = out.result === "retry" || out.result === "unchanged";

  if (req.state === "create_unconfirmed" && stuck) {
    // Only after a clean, empty reconciliation (not a refusal or a failed lookup); the trigger
    // still decides whether the window is complete.
    if (out.result === "unchanged" && out.reason === "reconcile_create_unconfirmed" && (await cas(deps, req, "send_failed"))) {
      counts.sendFailed++;
      deps.log("send_failed", { requestId: req.id });
      return;
    }
    if (ageOf(req.createdAt) >= POLLER.unconfirmedTimeoutSeconds * 1000 && (await cas(deps, req, "needs_review"))) {
      counts.timeouts++;
      deps.log("unconfirmed_timeout", { requestId: req.id });
    }
    return;
  }
  // 4. Age bound for a re-check that keeps failing (also when the engine threw).
  if (req.state === "completed_pending_recheck" && stuck && ageOf(req.completedAt) >= POLLER.recheckTimeoutSeconds * 1000) {
    if (await cas(deps, req, "needs_review")) {
      counts.timeouts++;
      deps.log("recheck_timeout", { requestId: req.id, reason: ("reason" in out && out.reason) || "-" });
    }
  }
}

/**
 * Archives envelopes Toolbox will never use: every match of a request without an adopted
 * envelope (send_failed, or needs_review from an unresolved create), and every NON-adopted match
 * of a request with recorded duplicates. Only matches whose echoed tenancy names this exact org
 * and request are touched; an adopted envelope is never archived.
 */
async function sweep(deps: PollerDeps, orgId: string | null, now: Date, counts: PollerCounts, overBudget: () => boolean): Promise<void> {
  const since = new Date(now.getTime() - POLLER.sweepDays * 86400 * 1000);
  let rows: PollerRequest[];
  try {
    const [failed, dupes] = await Promise.all([
      deps.repo.sweepFailed({ orgId, since, limit: POLLER.sweepFailedLimit }),
      deps.repo.sweepDuplicates({ orgId, since, limit: POLLER.sweepDuplicateLimit }),
    ]);
    rows = [...failed, ...dupes];
  } catch {
    counts.errors++;
    return;
  }
  for (const req of rows) {
    if (overBudget()) {
      counts.budgetExhausted = true;
      return;
    }
    await archiveOrphans(deps, req, counts);
  }
  // #315 backstop: a late completion whose single webhook was lost still has its evidence copied.
  let late: PollerRequest[];
  try {
    late = await deps.repo.sweepLate({ orgId, since, limit: POLLER.sweepLateLimit });
  } catch {
    counts.errors++;
    return;
  }
  for (const req of late) {
    if (overBudget()) {
      counts.budgetExhausted = true;
      return;
    }
    try {
      const out = await deps.apply(req);
      if (out.result === "late_flagged") {
        counts.lateFlagged++;
        deps.log("late_sweep_retained", { requestId: req.id });
      }
    } catch {
      counts.errors++;
    }
  }
}

async function archiveOrphans(deps: PollerDeps, req: PollerRequest, counts: PollerCounts): Promise<void> {
  let matches;
  try {
    matches = await deps.provider.findByExternalId(req.id);
  } catch {
    counts.errors++;
    return;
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

/**
 * The ranges to read for a random wrapping window of `limit` rows out of `total`: start at a
 * random offset, wrap to the beginning when the window runs past the end. Pure; exported for tests.
 */
export function windowRanges(total: number, limit: number, random: number): Array<[number, number]> {
  if (total <= 0 || limit <= 0) return [];
  if (total <= limit) return [[0, total - 1]];
  const start = Math.min(total - 1, Math.floor(random * total));
  const end = start + limit - 1;
  return end < total ? [[start, end]] : [[start, total - 1], [0, end - total]];
}
