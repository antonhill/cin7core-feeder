import { describe, expect, it } from "vitest";
import { REQUIRED_CAPABILITIES, type EnvelopeSnapshot, type SigningProvider } from "@/esign/provider";
import { POLLER, runReconcileBatch, type PollerDeps, type PollerRequest } from "@/esign/poller/engine";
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

function harness(o: { rows?: PollerRequest[]; sweep?: PollerRequest[]; lease?: boolean; outcome?: ApplyOutcome; casRefuses?: string[]; matches?: EnvelopeSnapshot[]; applyThrows?: boolean } = {}) {
  const log: string[] = [];
  const deps: PollerDeps = {
    holder: "h1",
    now: () => NOW,
    log: (e) => void log.push(`log:${e}`),
    repo: {
      takeLease: async (h, ttl) => (log.push(`lease:${h}:${ttl}`), o.lease ?? true),
      releaseLease: async () => void log.push("release"),
      cleanup: async () => void log.push("cleanup"),
      candidates: async (q) => (log.push(`candidates:${q.orgId ?? "all"}:${q.limit}`), o.rows ?? []),
      sweepCandidates: async () => o.sweep ?? [],
      transition: async (id, from, to) => {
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
    } as unknown as SigningProvider,
    apply: async (r) => {
      log.push(`apply:${r.state}`);
      if (o.applyThrows) throw new Error("x");
      return o.outcome ?? { result: "unchanged", reason: "pending" };
    },
  };
  return { deps, log };
}
const cas = (log: string[]) => log.filter((l) => l.startsWith("cas:"));

describe("poller batch (§5.4)", () => {
  it("runs under a lease, cleans up, releases the lease even on errors; a busy lease skips the run", async () => {
    const h = harness({ rows: [req()], applyThrows: true });
    const c = await runReconcileBatch(h.deps);
    expect(c.errors).toBe(1);
    expect(h.log[0]).toBe(`lease:h1:${POLLER.leaseSeconds}`);
    expect(h.log).toContain("cleanup");
    expect(h.log.at(-1)).toBe("release");
    const busy = harness({ lease: false, rows: [req()] });
    expect(await runReconcileBatch(busy.deps)).toMatchObject({ skipped: "lease_busy", examined: 0 });
    expect(busy.log).not.toContain("release");
  });

  it("Toolbox expiry of sent/viewed happens WITHOUT a provider read, then archives the envelope", async () => {
    for (const state of ["sent", "viewed"]) {
      const h = harness({ rows: [req({ state, expiresAt: new Date("2026-12-05T11:59:59Z") })] });
      expect(await runReconcileBatch(h.deps)).toMatchObject({ expired: 1 });
      expect(cas(h.log)).toEqual([`cas:${state}->expired`]);
      expect(h.log).toContain("archive:123");
      expect(h.log.some((l) => l.startsWith("apply"))).toBe(false);
    }
  });

  it("a not-yet-expired request goes through the shared lifecycle engine", async () => {
    const h = harness({ rows: [req()], outcome: { result: "transitioned", from: "sent", to: "viewed" } });
    expect(await runReconcileBatch(h.deps)).toMatchObject({ transitioned: 1, expired: 0 });
    expect(h.log).toContain("apply:sent");
  });

  it("a stale claim (> create timeout + margin) becomes create_unconfirmed; a fresh one is left alone", async () => {
    const stale = harness({ rows: [req({ state: "claimed", envelopeId: null, signerId: null, createdAt: new Date(NOW.getTime() - POLLER.staleClaimSeconds * 1000) })] });
    expect(await runReconcileBatch(stale.deps)).toMatchObject({ staleClaims: 1 });
    expect(cas(stale.log)).toEqual(["cas:claimed->create_unconfirmed"]);
    const fresh = harness({ rows: [req({ state: "claimed", envelopeId: null, signerId: null, createdAt: new Date(NOW.getTime() - 60_000) })] });
    await runReconcileBatch(fresh.deps);
    expect(cas(fresh.log)).toEqual([]);
  });

  it("create_unconfirmed: reconciliation runs, then send_failed is attempted and the 0131 trigger decides", async () => {
    const allowed = harness({ rows: [req({ state: "create_unconfirmed", envelopeId: null, signerId: null })] });
    expect(await runReconcileBatch(allowed.deps)).toMatchObject({ sendFailed: 1 });
    expect(allowed.log).toContain("apply:create_unconfirmed");
    const refused = harness({ rows: [req({ state: "create_unconfirmed", envelopeId: null, signerId: null })], casRefuses: ["send_failed"] });
    expect(await runReconcileBatch(refused.deps)).toMatchObject({ sendFailed: 0, errors: 0 });
    const adopted = harness({ rows: [req({ state: "create_unconfirmed", envelopeId: null, signerId: null })], outcome: { result: "transitioned", from: "create_unconfirmed", to: "sent" } });
    await runReconcileBatch(adopted.deps);
    expect(cas(adopted.log)).toEqual([]);
  });

  it("a re-check that keeps failing past the age bound escalates to needs_review; a recent one just retries", async () => {
    const old = harness({ rows: [req({ state: "completed_pending_recheck", completedAt: new Date(NOW.getTime() - POLLER.recheckTimeoutSeconds * 1000) })], outcome: { result: "retry", reason: "cin7_read_failed" } });
    expect(await runReconcileBatch(old.deps)).toMatchObject({ recheckTimeouts: 1, retries: 1 });
    expect(cas(old.log)).toEqual(["cas:completed_pending_recheck->needs_review"]);
    const recent = harness({ rows: [req({ state: "completed_pending_recheck", completedAt: new Date(NOW.getTime() - 3600_000) })], outcome: { result: "retry", reason: "cin7_read_failed" } });
    expect(await runReconcileBatch(recent.deps)).toMatchObject({ recheckTimeouts: 0, retries: 1 });
    const accepted = harness({ rows: [req({ state: "completed_pending_recheck", completedAt: new Date(0) })], outcome: { result: "transitioned", from: "completed_pending_recheck", to: "accepted" } });
    await runReconcileBatch(accepted.deps);
    expect(cas(accepted.log)).toEqual([]);
  });

  it("an org-scoped run (Reconcile now) asks only for that org", async () => {
    const h = harness();
    await runReconcileBatch(h.deps, { orgId: ORG });
    expect(h.log).toContain(`candidates:${ORG}:${POLLER.batchSize}`);
  });
});

describe("orphan and duplicate sweep", () => {
  it("send_failed: every one of OUR matches is archived (none was ever adopted)", async () => {
    const r = req({ state: "send_failed", envelopeId: null, signerId: null });
    const h = harness({ sweep: [r], matches: [env("900", r.id), env("901", r.id)] });
    expect(await runReconcileBatch(h.deps)).toMatchObject({ archivedOrphans: 2 });
  });

  it("duplicates: the adopted envelope is NEVER archived; already-archived and foreign matches are skipped", async () => {
    const r = req({ state: "accepted", envelopeId: "123" });
    const h = harness({
      sweep: [r],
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
});
