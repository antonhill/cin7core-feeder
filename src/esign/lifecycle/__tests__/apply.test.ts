import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { ProviderError, REQUIRED_CAPABILITIES, type EnvelopeSnapshot, type NormalisedEvidence, type SigningProvider } from "@/esign/provider";
import { applyProviderState, DefiniteInputFailure, type LifecycleDeps, type LifecycleRequest, type StoreResult } from "@/esign/lifecycle/apply";
import type { QuoteSnapshot } from "@/esign/quote/normalize";

const ORG = "11111111-1111-4111-8111-111111111111";
const REQ = "44444444-4444-4444-8444-444444444444";
const SALE = "33333333-3333-4333-8333-333333333333";
const ORIGINAL = "a".repeat(64);
const HASH = "c".repeat(64);

const baseReq = (over: Partial<LifecycleRequest> = {}): LifecycleRequest => ({
  id: REQ,
  orgId: ORG,
  state: "sent",
  instanceId: "22222222-2222-4222-8222-222222222222",
  saleId: SALE,
  commercialSha256: HASH,
  originalPdfSha256: ORIGINAL,
  providerMode: "test",
  provider: "docuseal",
  envelopeId: "123",
  signerId: "456",
  requiredVerification: "email_otp",
  lateCompletionFlag: false,
  completedAt: null,
  expiresAt: new Date("2026-12-11T00:00:00Z"),
  ...over,
});

const snap = (over: Partial<EnvelopeSnapshot> = {}): EnvelopeSnapshot => ({
  ref: { provider: "docuseal", envelopeId: "123", signerId: "456" },
  status: "completed",
  archived: false,
  externalId: REQ,
  metadata: { org_id: ORG, request_id: REQ },
  createdAt: "2026-12-04T08:00:00Z",
  completedAt: "2026-12-04T09:00:00Z",
  expiresAt: null,
  completionSource: "signer",
  events: [],
  ...over,
});

const evidence = (over: Partial<NormalisedEvidence> = {}): NormalisedEvidence => ({
  signedPdf: Buffer.from("%PDF-signed"),
  auditLog: Buffer.from("%PDF-audit"),
  originalSha256FromProvider: ORIGINAL,
  signedSha256: createHash("sha256").update("%PDF-signed").digest("hex"),
  signatureValid: true,
  completionSource: "signer",
  signerVerification: { method: "email_otp", passedAt: "2026-12-04T08:59:00Z" },
  signerSession: { ip: "203.0.113.9", userAgent: "Mozilla/5.0", viewed: true, started: true, completed: true },
  providerTestModeStamp: true,
  ...over,
});

type Over = {
  snap?: Partial<EnvelopeSnapshot>;
  readThrows?: "not_found" | "ambiguous";
  evidence?: Partial<NormalisedEvidence>;
  evidenceThrows?: boolean;
  store?: StoreResult | "throws";
  cin7Throws?: boolean | "definite";
  verdict?: "PASS" | "BLOCKED";
  hash?: string;
  casWins?: boolean;
  reconcile?: string | "throws";
  saleId?: string;
};

function harness(o: Over = {}) {
  const log: string[] = [];
  const deps: LifecycleDeps = {
    provider: {
      id: "docuseal",
      capabilities: Object.fromEntries(REQUIRED_CAPABILITIES.map((k) => [k, true])),
      getEnvelope: async () => {
        log.push("read");
        if (o.readThrows) throw new ProviderError(o.readThrows, "x");
        return snap(o.snap);
      },
      fetchEvidence: async () => {
        log.push("evidence");
        if (o.evidenceThrows) throw new ProviderError("ambiguous", "x");
        return evidence(o.evidence);
      },
    } as unknown as SigningProvider,
    repo: {
      transition: async (_id, from, to) => (log.push(`cas:${from}->${to}`), o.casWins ?? true),
      flagLate: async () => void log.push("late"),
      storeEvidence: async (_r, kind) => {
        log.push(`store:${kind}`);
        if (o.store === "throws") throw new Error("bucket down");
        return o.store ?? "stored";
      },
    },
    reconcile: async () => {
      log.push("reconcile");
      if (o.reconcile === "throws") throw new Error("x");
      return { status: o.reconcile ?? "create_unconfirmed" };
    },
    cin7GetSale: async () => {
      log.push("cin7");
      if (o.cin7Throws === "definite") throw new DefiniteInputFailure("cin7_instance_missing");
      if (o.cin7Throws) throw new Error("429");
      return {};
    },
    validate: () => ({ verdict: o.verdict ?? "PASS", checks: [], snapshot: { saleId: o.saleId ?? SALE } as QuoteSnapshot }),
    commercialHash: () => o.hash ?? HASH,
    sha256: (b) => createHash("sha256").update(b).digest("hex"),
    log: (e) => void log.push(`log:${e}`),
  };
  return { deps, log };
}

const casOnly = (log: string[]) => log.filter((l) => l.startsWith("cas:"));

describe("acceptance: all five conditions, fail closed (§6)", () => {
  it("a signer completion with every condition met: sent -> completed_pending_recheck -> accepted, evidence stored first", async () => {
    const h = harness();
    expect(await applyProviderState(h.deps, baseReq())).toEqual({ result: "transitioned", from: "completed_pending_recheck", to: "accepted", reason: undefined });
    expect(casOnly(h.log)).toEqual(["cas:sent->completed_pending_recheck", "cas:completed_pending_recheck->accepted"]);
    expect(h.log.indexOf("store:signed_pdf")).toBeLessThan(h.log.indexOf("cin7"));
    expect(h.log).toContain("store:audit_log");
  });

  it.each<[string, Over, string, string]>([
    ["condition 1: API completion", { evidence: { completionSource: "api" } }, "rejected_api_completion", "api_completion"],
    ["condition 1: completion source unknown", { evidence: { completionSource: "unknown" } }, "needs_review", "completion_source_unknown"],
    ["condition 2: no passed verification event", { evidence: { signerVerification: { method: "email_otp", passedAt: null } } }, "needs_review", "verification_not_evidenced"],
    ["condition 2: another verification method", { evidence: { signerVerification: { method: "none", passedAt: "2026-12-04T08:59:00Z" } } }, "needs_review", "verification_not_evidenced"],
    ["condition 2: unparseable passedAt", { evidence: { signerVerification: { method: "email_otp", passedAt: "soon" } } }, "needs_review", "verification_not_evidenced"],
    ["condition 3: no IP", { evidence: { signerSession: { ip: null, userAgent: "ua", viewed: true, started: true, completed: true } } }, "needs_review", "session_chain_incomplete"],
    ["condition 3: chain missing 'started'", { evidence: { signerSession: { ip: "1.1.1.1", userAgent: "ua", viewed: true, started: false, completed: true } } }, "needs_review", "session_chain_incomplete"],
    ["condition 4: quote changed in Cin7", { hash: "d".repeat(64) }, "needs_review", "quote_changed"],
    ["condition 4: quote no longer passes the contract or status policy", { verdict: "BLOCKED" }, "needs_review", "quote_policy_failed"],
    ["condition 5: signature invalid", { evidence: { signatureValid: false } }, "needs_review", "signature_invalid"],
    ["condition 5: provider signed a different original", { evidence: { originalSha256FromProvider: "b".repeat(64) } }, "needs_review", "original_hash_mismatch"],
    ["condition 5: no single provider original hash", { evidence: { originalSha256FromProvider: null } }, "needs_review", "original_hash_mismatch"],
    ["condition 5: stored evidence differs from a re-read", { store: "exists_different" }, "needs_review", "evidence_changed"],
    ["condition 5: evidence that can never be stored", { store: "unstorable" }, "needs_review", "evidence_unstorable"],
    ["condition 3: no user agent", { evidence: { signerSession: { ip: "1.1.1.1", userAgent: null, viewed: true, started: true, completed: true } } }, "needs_review", "session_chain_incomplete"],
    ["condition 3: chain missing 'viewed'", { evidence: { signerSession: { ip: "1.1.1.1", userAgent: "ua", viewed: false, started: true, completed: true } } }, "needs_review", "session_chain_incomplete"],
    ["condition 3: chain missing 'completed'", { evidence: { signerSession: { ip: "1.1.1.1", userAgent: "ua", viewed: true, started: true, completed: false } } }, "needs_review", "session_chain_incomplete"],
    ["condition 4: Cin7 returns another sale", { saleId: "99999999-9999-4999-8999-999999999999" }, "needs_review", "quote_policy_failed"],
    ["condition 4: the Cin7 instance row is gone (definite, not transient)", { cin7Throws: "definite" }, "needs_review", "cin7_instance_missing"],
    ["completed after the Toolbox expiry", { snap: { completedAt: "2026-12-11T00:00:01Z" } }, "needs_review", "completed_after_expiry"],
    ["no provider completion time", { snap: { completedAt: null } }, "needs_review", "completion_time_missing"],
    ["an API completion after the expiry is still rejected as an API completion", { evidence: { completionSource: "api" }, snap: { completedAt: "2026-12-12T00:00:00Z" } }, "rejected_api_completion", "api_completion"],
    ["sandbox request without the provider's test stamp", { evidence: { providerTestModeStamp: false } }, "needs_review", "test_mode_stamp_mismatch"],
  ])("%s -> %s", async (_l, over, to, reason) => {
    const h = harness(over);
    expect(await applyProviderState(h.deps, baseReq({ state: "completed_pending_recheck" }))).toEqual({ result: "transitioned", from: "completed_pending_recheck", to, reason });
    expect(casOnly(h.log)).not.toContain("cas:completed_pending_recheck->accepted");
  });

  it("a live request carrying a test stamp is not accepted either", async () => {
    const h = harness({ evidence: { providerTestModeStamp: true } });
    expect(await applyProviderState(h.deps, baseReq({ state: "completed_pending_recheck", providerMode: "live" }))).toMatchObject({ to: "needs_review", reason: "test_mode_stamp_mismatch" });
  });

  it("evidence that was already stored identically (re-processing) is fine", async () => {
    expect(await applyProviderState(harness({ store: "exists_same" }).deps, baseReq({ state: "completed_pending_recheck" }))).toMatchObject({ to: "accepted" });
  });
});

describe("transient failures are not evidence: state unchanged, caller retries (§6)", () => {
  it.each<[string, Over]>([
    ["provider re-read fails", { readThrows: "ambiguous" }],
    ["evidence fetch fails", { evidenceThrows: true }],
    ["bucket or document write fails", { store: "throws" }],
    ["Cin7 GET fails (timeout, 429)", { cin7Throws: true }],
  ])("%s", async (_l, over) => {
    const h = harness(over);
    const out = await applyProviderState(h.deps, baseReq({ state: "completed_pending_recheck" }));
    expect(out.result).toBe("retry");
    expect(casOnly(h.log)).toEqual([]);
  });

  it("a request already moved to completed_pending_recheck stays there when the re-check is transient", async () => {
    const h = harness({ cin7Throws: true });
    expect(await applyProviderState(h.deps, baseReq({ state: "sent" }))).toMatchObject({ result: "retry", reason: "cin7_read_failed" });
    expect(casOnly(h.log)).toEqual(["cas:sent->completed_pending_recheck"]);
  });
});

describe("other provider states", () => {
  it.each<[string, Partial<EnvelopeSnapshot>, string, string | null]>([
    ["viewed", { status: "viewed", completedAt: null }, "sent", "viewed"],
    ["declined", { status: "declined" }, "viewed", "declined"],
    ["expired", { status: "expired" }, "sent", "expired"],
    ["pending", { status: "pending" }, "sent", null],
    ["viewed again", { status: "viewed" }, "viewed", null],
  ])("%s", async (_l, s, from, to) => {
    const h = harness({ snap: s });
    const out = await applyProviderState(h.deps, baseReq({ state: from }));
    if (to) expect(out).toMatchObject({ result: "transitioned", from, to });
    else expect(out.result).toBe("unchanged");
  });

  it.each<[string, Over, string]>([
    ["echoed org differs (another tenant)", { snap: { metadata: { org_id: "99999999-9999-4999-8999-999999999999", request_id: REQ } } }, "tenancy_mismatch"],
    ["external id differs", { snap: { externalId: "55555555-5555-4555-8555-555555555555" } }, "tenancy_mismatch"],
    ["archived at the provider while live in Toolbox", { snap: { archived: true } }, "archived_by_provider"],
    ["metadata names another request", { snap: { metadata: { org_id: ORG, request_id: "55555555-5555-4555-8555-555555555555" } } }, "tenancy_mismatch"],
    ["provider status 'archived'", { snap: { status: "archived" } }, "archived_by_provider"],
    ["declined after a recorded completion", { snap: { status: "declined" } }, "declined_after_completion"],
    ["expired after a recorded completion", { snap: { status: "expired" } }, "expired_after_completion"],
    ["provider status went back to pending after completion", { snap: { status: "pending" } }, "status_regressed"],
    ["provider status went back to viewed after completion", { snap: { status: "viewed" } }, "status_regressed"],
  ])("definite inconsistency -> needs_review: %s", async (_l, over, reason) => {
    const state = ["declined_after_completion", "expired_after_completion", "status_regressed"].includes(reason) ? "completed_pending_recheck" : "sent";
    expect(await applyProviderState(harness(over).deps, baseReq({ state }))).toMatchObject({ to: "needs_review", reason });
  });

  it("a lost compare-and-set changes nothing further and is reported as a retry, never as done", async () => {
    const h = harness({ casWins: false });
    expect(await applyProviderState(h.deps, baseReq())).toEqual({ result: "retry", reason: "lost_race" });
    expect(h.log).not.toContain("evidence");
  });
});

describe("terminal states never change (§6 late events)", () => {
  it.each(["declined", "expired", "archived", "superseded", "send_failed", "needs_review"])("completion for a %s request that never reached the re-check: flagged late, never accepted, evidence retained (#315)", async (state) => {
    const h = harness();
    expect(await applyProviderState(h.deps, baseReq({ state }))).toEqual({ result: "late_flagged" });
    expect(casOnly(h.log)).toEqual([]);
    expect(h.log.indexOf("late")).toBeLessThan(h.log.indexOf("evidence"));
    expect(h.log).toContain("store:signed_pdf");
    expect(h.log).toContain("store:audit_log");
    expect(h.log).toContain("log:late_evidence_retained");
    expect(h.log).not.toContain("cin7");
  });

  it.each(["rejected_api_completion", "needs_review"])("a %s request whose completion WAS evaluated is not flagged late", async (state) => {
    const h = harness();
    expect(await applyProviderState(h.deps, baseReq({ state, completedAt: new Date("2026-12-04T09:00:00Z") }))).toEqual({ result: "unchanged", reason: "terminal" });
    expect(h.log).not.toContain("late");
  });

  it.each<["not_found" | "ambiguous"]>([["not_found"], ["ambiguous"]])("a provider read failure (%s) for a terminal request is unchanged, not retried", async (k) => {
    expect(await applyProviderState(harness({ readThrows: k }).deps, baseReq({ state: "superseded" }))).toEqual({ result: "unchanged", reason: "terminal" });
  });

  it("accepted is never flagged; non-completion events move nothing", async () => {
    const acc = harness();
    expect(await applyProviderState(acc.deps, baseReq({ state: "accepted" }))).toEqual({ result: "unchanged", reason: "terminal" });
    expect(acc.log).not.toContain("evidence");
    expect(await applyProviderState(harness({ snap: { status: "viewed" } }).deps, baseReq({ state: "superseded" }))).toEqual({ result: "unchanged", reason: "terminal" });
  });

  it("an already-flagged request is not flagged again, but its evidence copy is (idempotently) confirmed", async () => {
    const h = harness({ store: "exists_same" });
    expect(await applyProviderState(h.deps, baseReq({ state: "archived", lateCompletionFlag: true }))).toEqual({ result: "late_flagged" });
    expect(h.log).not.toContain("late");
    expect(h.log).toContain("store:signed_pdf");
  });

  it("evidence that cannot be fetched yet is a retry AFTER the flag is set (the webhook re-delivers)", async () => {
    const h = harness({ evidenceThrows: true });
    expect(await applyProviderState(h.deps, baseReq({ state: "archived" }))).toEqual({ result: "retry", reason: "late_evidence_fetch_failed" });
    expect(h.log).toContain("late");
  });

  it("a storage failure is a retry; definite storage problems are logged, not looped", async () => {
    expect(await applyProviderState(harness({ store: "throws" }).deps, baseReq({ state: "archived" }))).toEqual({ result: "retry", reason: "late_evidence_store_failed" });
    const h = harness({ store: "exists_different" });
    expect(await applyProviderState(h.deps, baseReq({ state: "archived" }))).toEqual({ result: "late_flagged" });
    expect(h.log).toContain("log:late_evidence_problem");
  });

  it("evidence is never copied from an envelope whose echoed tenancy is not this request", async () => {
    const h = harness({ snap: { metadata: { org_id: ORG, request_id: "55555555-5555-4555-8555-555555555555" } } });
    expect(await applyProviderState(h.deps, baseReq({ state: "archived" }))).toEqual({ result: "late_flagged" });
    expect(h.log).not.toContain("evidence");
    expect(h.log).toContain("log:security_tenancy_mismatch");
  });

  it("a terminal request is never re-checked against Cin7", async () => {
    const h = harness();
    await applyProviderState(h.deps, baseReq({ state: "superseded" }));
    expect(h.log).not.toContain("cin7");
  });
});

describe("an envelope the provider says does not exist", () => {
  it("is NOT escalated by one read (a wrong or rotated API key 404s everything); logged, unchanged", async () => {
    const h = harness({ readThrows: "not_found" });
    expect(await applyProviderState(h.deps, baseReq())).toEqual({ result: "unchanged", reason: "envelope_not_found" });
    expect(casOnly(h.log)).toEqual([]);
    expect(h.log).toContain("log:envelope_not_found");
  });
});

describe("pre-adoption states", () => {
  it("create_unconfirmed: the webhook only triggers reconciliation (ids only)", async () => {
    expect(await applyProviderState(harness({ reconcile: "sent" }).deps, baseReq({ state: "create_unconfirmed", envelopeId: null, signerId: null }))).toMatchObject({ to: "sent" });
    expect(await applyProviderState(harness().deps, baseReq({ state: "create_unconfirmed", envelopeId: null, signerId: null }))).toMatchObject({ result: "unchanged" });
    expect(await applyProviderState(harness({ reconcile: "throws" }).deps, baseReq({ state: "create_unconfirmed", envelopeId: null, signerId: null }))).toMatchObject({ result: "retry" });
  });

  it("claimed is left to the poller", async () => {
    const h = harness();
    expect(await applyProviderState(h.deps, baseReq({ state: "claimed", envelopeId: null, signerId: null }))).toEqual({ result: "unchanged", reason: "claimed" });
    expect(h.log).toEqual([]);
  });
});
