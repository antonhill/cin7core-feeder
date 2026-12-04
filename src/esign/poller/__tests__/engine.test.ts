import { describe, expect, it } from "vitest";
import { REQUIRED_CAPABILITIES, type EnvelopeSnapshot, type SigningProvider } from "@/esign/provider";
import { POLLER, runReconcileBatch, windowRanges, type PollerDeps, type PollerRequest } from "@/esign/poller/engine";
import type { ApplyOutcome } from "@/esign/lifecycle/apply";

const ORG = "11111111-1111-4111-8111-111111111111";
const NOW = new Date("2026-12-05T12:00:00Z");
let n = 0;
const req = (over: Partial<PollerRequest> = {}): PollerRequest => ({
  id: `44444444-4444-4444-8444-${String(++n).padStart(12, "0")}`,
  orgId: ORG,
  state: "sent",
  instanceId: "i",
  saleId: "s",
  commercialSha256: "c".repeat(64),
  originalPdfSha256: "a".repeat(64),
  providerMode: "test",
  provider: "docuseal",
  envelopeId: "123",
  signerId: "456",
  requiredVerification: "email_otp",
  lateCompletionFlag: false,
  completedAt: null,
  expiresAt: new Date("2026-12-10T00:00:00Z"),
  createdAt: new Date("2026-12-04T00:00:00Z"),
  ...over,
});

const env = (id: string, reqId: string, over: Partial<EnvelopeSnapshot> = {}): EnvelopeSnapshot => ({
  ref: { provider: "docuseal", envelopeId: id, signerId: `s${id}` },
  status: "pending",
  archived: false,
  externalId: reqId,
  metadata: { org_id: ORG, request_id: reqId },
  createdAt: "x",
  completedAt: null,
  expiresAt: null,
  completionSource: "unknown",
  events: [],
  ...over,
});

type H = {
  due?: PollerRequest[];
  work?: PollerRequest[];
  waiting?: PollerRequest[];
  failed?: PollerRequest[];
  dupes?: PollerRequest[];
  late?: PollerRequest[];
  afterArchive?: Partial<EnvelopeSnapshot> | "throws";
  lease?: boolean;
  cooldownDenied?: string[];
  outcome?: ApplyOutcome | ((r: PollerRequest) => ApplyOutcome);
  casRefuses?: string[];
  matches?: EnvelopeSnapshot[];
  applyThrows?: boolean;
  clockStep?: number;
};

function harness(o: H = {}) {
  const log: string[] = [];
  let t = 0;
  const deps: PollerDeps = {
    holder: "h1",
    now: () => NOW,
    clockMs: () => (t += o.clockStep ?? 0),
    log: (e) => void log.push(`log:${e}`),
    repo: {
      takeLease: async (h, ttl) => (log.push(`lease:${h}:${ttl}`), o.lease ?? true),
      releaseLease: async () => void log.push("release"),
      cleanup: async () => void log.push("cleanup"),
      cooldown: async (subject) => (log.push(`cooldown:${subject}`), !(o.cooldownDenied ?? []).some((d) => subject.startsWith(d))),
      dueForExpiry: async (q) => (log.push(`due:${q.orgId ?? "all"}:${q.before.toISOString()}`), o.due ?? []),
      inProgress: async (q) => (log.push(`inProgress:${q.state}:${q.limit}${q.createdBefore ? ":young-claims-excluded" : ""}`), (o.work ?? []).filter((r) => r.state === q.state)),
      waiting: async () => o.waiting ?? [],
      sweepFailed: async (q) => (log.push(`sweepFailed:${q.limit}`), o.failed ?? []),
      sweepDuplicates: async (q) => (log.push(`sweepDupes:${q.limit}`), o.dupes ?? []),
      sweepLate: async (q) => (log.push(`sweepLate:${q.limit}`), o.late ?? []),
      transition: async (_id, from, to) => {
        log.push(`cas:${from}->${to}`);
        if ((o.casRefuses ?? []).includes(to)) throw new Error("esign_requests: send_failed needs at least 3 empty lookups");
        return true;
      },
    },
    provider: {
      id: "docuseal",
      capabilities: Object.fromEntries(REQUIRED_CAPABILITIES.map((k) => [k, true])),
      archiveEnvelope: async (ref: { envelopeId: string }) => void log.push(`archive:${ref.envelopeId}`),
      findByExternalId: async () => (log.push("find"), o.matches ?? []),
      getEnvelope: async () => {
        log.push("read");
        if (o.afterArchive === "throws") throw new Error("timeout");
        return { status: "pending", archived: true, ...(o.afterArchive ?? {}) };
      },
    } as unknown as SigningProvider,
    apply: async (r) => {
      log.push(`apply:${r.id.slice(-4)}:${r.state}`);
      if (o.applyThrows) throw new Error("x");
      const out = o.outcome ?? { result: "unchanged", reason: "pending" };
      return typeof out === "function" ? out(r as PollerRequest) : out;
    },
  };
  return { deps, log };
}
const cas = (log: string[]) => log.filter((l) => l.startsWith("cas:"));
const GRACE = POLLER.expiryGraceSeconds * 1000;

describe("poller batch (§5.4)", () => {
  it("runs under a lease, cleans up, always releases; a busy lease skips the run", async () => {
    const h = harness({ work: [req({ state: "completed_pending_recheck", completedAt: NOW })], applyThrows: true });
    const c = await runReconcileBatch(h.deps);
    expect(c.errors).toBe(1);
    expect(h.log[0]).toBe(`lease:h1:${POLLER.leaseSeconds}`);
    expect(h.log).toContain("cleanup");
    expect(h.log.at(-1)).toBe("release");
    const busy = harness({ lease: false, work: [req()] });
    expect(await runReconcileBatch(busy.deps)).toMatchObject({ skipped: "busy", examined: 0 });
    expect(busy.log).not.toContain("release");
  });

  it("B1: unchanged waiting rows can never starve overdue or in-progress work (prioritised queries)", async () => {
    const waiting = Array.from({ length: 30 }, () => req());
    const overdue = req({ expiresAt: new Date(NOW.getTime() - GRACE - 1000) });
    const completed = req({ state: "completed_pending_recheck", completedAt: NOW });
    const h = harness({ due: [overdue], work: [completed], waiting: waiting.slice(0, POLLER.rotationLimit) });
    const c = await runReconcileBatch(h.deps);
    expect(c.expired).toBe(1);
    expect(h.log).toContain(`apply:${completed.id.slice(-4)}:completed_pending_recheck`);
    expect(c.examined).toBe(2 + POLLER.rotationLimit);
    // The expiry query looks for rows overdue by MORE than the grace period.
    expect(h.log).toContain(`due:all:${new Date(NOW.getTime() - GRACE).toISOString()}`);
  });

  it("R2: each in-progress state has its own cap; young claims are excluded in the query", async () => {
    const h = harness();
    await runReconcileBatch(h.deps);
    expect(h.log).toContain(`inProgress:claimed:${POLLER.claimedLimit}:young-claims-excluded`);
    expect(h.log).toContain(`inProgress:create_unconfirmed:${POLLER.unconfirmedLimit}`);
    expect(h.log).toContain(`inProgress:completed_pending_recheck:${POLLER.recheckLimit}`);
  });

  it("R1: the random wrapping window covers every row of a fixed population (no aliasing)", () => {
    for (const [total, limit] of [[15, 10], [30, 10], [12, 10], [61, 10], [3, 10]]) {
      const seen = new Set<number>();
      for (let i = 0; i < 400; i++) {
        for (const [a, b] of windowRanges(total, limit, Math.random())) for (let x = a; x <= b; x++) seen.add(x);
      }
      expect(seen.size).toBe(total);
    }
    expect(windowRanges(15, 10, 0.9)).toEqual([[13, 14], [0, 7]]);
    expect(windowRanges(5, 10, 0.5)).toEqual([[0, 4]]);
    expect(windowRanges(0, 10, 0.5)).toEqual([]);
  });

  it("N-b: one row that throws does not abandon the rest of the batch", async () => {
    const a = req({ state: "completed_pending_recheck", completedAt: NOW });
    const b = req({ state: "completed_pending_recheck", completedAt: NOW });
    const h = harness({ work: [a, b] });
    let first = true;
    h.deps.log = (e) => {
      if (first && e === "never") first = false;
    };
    const orig = h.deps.apply;
    h.deps.apply = async (r) => {
      if (r.id === a.id) throw new Error("boom");
      return orig(r);
    };
    const c = await runReconcileBatch(h.deps);
    expect(c.examined).toBe(2);
  });

  it("a row returned by two queries is processed once", async () => {
    const r = req({ state: "completed_pending_recheck", completedAt: NOW });
    const h = harness({ work: [r], waiting: [r] });
    expect((await runReconcileBatch(h.deps)).examined).toBe(1);
  });

  it("S1: expiry (no provider read) only after the grace; inside it the request is re-read first", async () => {
    const late = harness({ due: [req({ state: "viewed", expiresAt: new Date(NOW.getTime() - GRACE) })] });
    expect(await runReconcileBatch(late.deps)).toMatchObject({ expired: 1 });
    expect(cas(late.log)).toEqual(["cas:viewed->expired"]);
    expect(late.log).toContain("archive:123");
    expect(late.log.some((l) => l.startsWith("apply"))).toBe(false);
    const justExpired = harness({ waiting: [req({ expiresAt: new Date(NOW.getTime() - 1000) })] });
    expect(await runReconcileBatch(justExpired.deps)).toMatchObject({ expired: 0 });
    expect(justExpired.log.some((l) => l.startsWith("apply"))).toBe(true);
  });

  it("N4: no archive for a request of another provider", async () => {
    const h = harness({ due: [req({ provider: "other", expiresAt: new Date(0) })] });
    await runReconcileBatch(h.deps);
    expect(h.log.some((l) => l.startsWith("archive"))).toBe(false);
  });

  it("stale claims become create_unconfirmed; fresh ones are left alone", async () => {
    const stale = harness({ work: [req({ state: "claimed", envelopeId: null, signerId: null, createdAt: new Date(NOW.getTime() - POLLER.staleClaimSeconds * 1000) })] });
    expect(await runReconcileBatch(stale.deps)).toMatchObject({ staleClaims: 1 });
    const fresh = harness({ work: [req({ state: "claimed", envelopeId: null, signerId: null, createdAt: new Date(NOW.getTime() - 60_000) })] });
    await runReconcileBatch(fresh.deps);
    expect(cas(fresh.log)).toEqual([]);
  });

  it("S3: send_failed is attempted ONLY after a clean empty reconciliation, and the trigger decides", async () => {
    const u = () => req({ state: "create_unconfirmed", envelopeId: null, signerId: null });
    const clean = harness({ work: [u()], outcome: { result: "unchanged", reason: "reconcile_create_unconfirmed" } });
    expect(await runReconcileBatch(clean.deps)).toMatchObject({ sendFailed: 1 });
    const refusedByTrigger = harness({ work: [u()], outcome: { result: "unchanged", reason: "reconcile_create_unconfirmed" }, casRefuses: ["send_failed"] });
    expect(await runReconcileBatch(refusedByTrigger.deps)).toMatchObject({ sendFailed: 0, errors: 0 });
    for (const outcome of [{ result: "unchanged", reason: "reconcile_refused" } as ApplyOutcome, { result: "retry", reason: "reconcile_failed" } as ApplyOutcome]) {
      const h = harness({ work: [u()], outcome });
      await runReconcileBatch(h.deps);
      expect(cas(h.log)).toEqual([]);
    }
  });

  it("S2: create_unconfirmed that never resolves escalates to needs_review after its age bound", async () => {
    const h = harness({ work: [req({ state: "create_unconfirmed", envelopeId: null, signerId: null, createdAt: new Date(NOW.getTime() - POLLER.unconfirmedTimeoutSeconds * 1000) })], outcome: { result: "retry", reason: "reconcile_failed" } });
    expect(await runReconcileBatch(h.deps)).toMatchObject({ timeouts: 1 });
    expect(cas(h.log)).toEqual(["cas:create_unconfirmed->needs_review"]);
  });

  it("re-check age bound: failing past 24 h -> needs_review (also when the engine threw, N3); recent -> retry only", async () => {
    const old = { state: "completed_pending_recheck", completedAt: new Date(NOW.getTime() - POLLER.recheckTimeoutSeconds * 1000) };
    const r1 = harness({ work: [req(old)], outcome: { result: "retry", reason: "cin7_read_failed" } });
    expect(await runReconcileBatch(r1.deps)).toMatchObject({ timeouts: 1, retries: 1 });
    const r2 = harness({ work: [req(old)], applyThrows: true });
    expect(await runReconcileBatch(r2.deps)).toMatchObject({ timeouts: 1, errors: 1 });
    const recent = harness({ work: [req({ state: "completed_pending_recheck", completedAt: new Date(NOW.getTime() - 3600_000) })], outcome: { result: "retry", reason: "x" } });
    expect(await runReconcileBatch(recent.deps)).toMatchObject({ timeouts: 0, retries: 1 });
    const accepted = harness({ work: [req(old)], outcome: { result: "transitioned", from: "completed_pending_recheck", to: "accepted" } });
    await runReconcileBatch(accepted.deps);
    expect(cas(accepted.log)).toEqual([]);
  });

  it("B2: an org-triggered run is rate-limited per org BEFORE taking the global lease", async () => {
    const h = harness({ cooldownDenied: [`reconcile-now:${ORG}`] });
    expect(await runReconcileBatch(h.deps, { orgId: ORG })).toMatchObject({ skipped: "busy" });
    expect(h.log.some((l) => l.startsWith("lease:"))).toBe(false);
    const ok = harness();
    await runReconcileBatch(ok.deps, { orgId: ORG });
    expect(ok.log).toContain(`cooldown:reconcile-now:${ORG}`);
    expect(ok.log).toContain(`due:${ORG}:${new Date(NOW.getTime() - GRACE).toISOString()}`);
    const global = harness();
    await runReconcileBatch(global.deps);
    expect(global.log.some((l) => l.startsWith("cooldown:reconcile-now"))).toBe(false);
  });

  it("S4: the time budget stops new rows but still releases the lease", async () => {
    const h = harness({ waiting: Array.from({ length: 5 }, () => req()), clockStep: POLLER.budgetMs });
    const c = await runReconcileBatch(h.deps);
    expect(c.budgetExhausted).toBe(true);
    expect(c.examined).toBeLessThan(5);
    expect(h.log.at(-1)).toBe("release");
  });
});

describe("orphan and duplicate sweep", () => {
  it("send_failed: every one of OUR matches is archived (none was ever adopted)", async () => {
    const r = req({ state: "send_failed", envelopeId: null, signerId: null });
    const h = harness({ failed: [r], matches: [env("900", r.id), env("901", r.id)] });
    expect(await runReconcileBatch(h.deps)).toMatchObject({ archivedOrphans: 2 });
  });

  it("duplicates: the adopted envelope is NEVER archived; already-archived and foreign matches are skipped", async () => {
    const r = req({ state: "accepted", envelopeId: "123" });
    const h = harness({
      dupes: [r],
      matches: [
        env("123", r.id),
        env("124", r.id),
        env("125", r.id, { archived: true }),
        env("126", r.id, { metadata: { org_id: "99999999-9999-4999-8999-999999999999", request_id: r.id } }),
        env("127", "55555555-5555-4555-8555-555555555555"),
      ],
    });
    expect(await runReconcileBatch(h.deps)).toMatchObject({ archivedOrphans: 1 });
    expect(h.log.filter((l) => l.startsWith("archive:"))).toEqual(["archive:124"]);
  });

  it("S5: the sweep splits its slots between failed and duplicate requests, and is throttled", async () => {
    const h = harness();
    await runReconcileBatch(h.deps);
    expect(h.log).toContain(`sweepFailed:${POLLER.sweepFailedLimit}`);
    expect(h.log).toContain(`sweepDupes:${POLLER.sweepDuplicateLimit}`);
    const throttled = harness({ cooldownDenied: ["sweep:"] });
    expect(await runReconcileBatch(throttled.deps)).toMatchObject({ swept: false });
    expect(throttled.log.some((l) => l.startsWith("sweep"))).toBe(false);
  });
});

describe("#315 late-completion evidence (independent review S1)", () => {
  it("after archiving an expired request, one read catches a signature that landed just before the archive and hands it to the engine", async () => {
    const h = harness({ due: [req({ state: "viewed", expiresAt: new Date(NOW.getTime() - GRACE) })], afterArchive: { status: "completed" }, outcome: { result: "late_flagged" } });
    const c = await runReconcileBatch(h.deps);
    expect(c).toMatchObject({ expired: 1, lateFlagged: 1 });
    const i = h.log.findIndex((l) => l.startsWith("archive:"));
    expect(h.log.slice(i, i + 3)).toEqual([h.log[i], "read", "log:completed_during_archive"]);
    expect(h.log.some((l) => /^apply:.*:expired$/.test(l))).toBe(true);
  });

  it("a still-open envelope after the archive, or a failed read, applies nothing", async () => {
    for (const afterArchive of [{ status: "pending" as const }, "throws" as const]) {
      const h = harness({ due: [req({ state: "viewed", expiresAt: new Date(NOW.getTime() - GRACE) })], afterArchive });
      expect(await runReconcileBatch(h.deps)).toMatchObject({ expired: 1, lateFlagged: 0 });
      expect(h.log.some((l) => l.startsWith("apply:"))).toBe(false);
    }
  });

  it("the sweep re-reads terminal requests with no signed evidence and counts retained late completions", async () => {
    const late = [req({ id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0001", state: "superseded" }), req({ id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0002", state: "archived" })];
    const h = harness({ late, outcome: (r) => (r.state === "superseded" ? { result: "late_flagged" } : { result: "unchanged", reason: "terminal" }) });
    const c = await runReconcileBatch(h.deps);
    expect(h.log).toContain(`sweepLate:${POLLER.sweepLateLimit}`);
    expect(h.log).toContain("apply:0001:superseded");
    expect(h.log).toContain("apply:0002:archived");
    expect(c.lateFlagged).toBe(1);
  });

  it("a failing late sweep is an error, never a crash, and the lease is still released", async () => {
    const h = harness({ late: [req({ state: "archived" })], applyThrows: true });
    const c = await runReconcileBatch(h.deps);
    expect(c.errors).toBeGreaterThan(0);
    expect(h.log.at(-1)).toBe("release");
  });
});
