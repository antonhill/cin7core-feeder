import { describe, expect, it } from "vitest";
import { ProviderError, REQUIRED_CAPABILITIES, type EnvelopeSnapshot, type SigningProvider } from "@/esign/provider";
import { readEsignConfig } from "@/esign/send/config";
import { sendQuoteForSignature, reconcileUnconfirmed, safeOrderNumber, type SendDeps, type SendInput, type EsignSendRepo } from "@/esign/send/flow";
import { hashSigningToken } from "@/esign/send/tokens";
import type { QuoteSnapshot } from "@/esign/quote/normalize";

const ORG = "11111111-1111-4111-8111-111111111111";
const INST = "22222222-2222-4222-8222-222222222222";
const SALE = "33333333-3333-4333-8333-333333333333";
const REQ = "44444444-4444-4444-8444-444444444444";
const RECIPIENT = "signer@sparkconsulting.co.za";

const ENV = {
  ESIGN_PROVIDER_MODE: "test",
  ESIGN_ENABLED: "true",
  VERCEL_ENV: "preview",
  ESIGN_SANDBOX_CIN7_INSTANCE_ID: INST,
  ESIGN_RECIPIENT_ALLOWLIST: `${RECIPIENT}, other@sparkconsulting.co.za`,
  ESIGN_SANDBOX_ATTESTATION: "owner-attestation-2026-12-03",
  ESIGN_SIGNING_APP_ORIGIN: "https://sign.example.test",
};

const snapshot = { saleId: SALE, orderNumber: "SO-00785", customer: "Fictitious Ltd", contact: "Pat Signer", email: RECIPIENT } as unknown as QuoteSnapshot;

function snap(id: string, createdAt: string, org = ORG, req = REQ): EnvelopeSnapshot {
  return {
    ref: { provider: "docuseal", envelopeId: id, signerId: `s-${id}` },
    status: "pending",
    archived: false,
    externalId: req,
    metadata: { org_id: org, request_id: req },
    createdAt,
    completedAt: null,
    expiresAt: null,
    completionSource: "unknown",
    events: [],
  };
}

function harness(over: { signals?: string[]; storedMode?: "test" | "live"; storedSource?: "cin7_contact" | "manual"; capabilityMissing?: boolean; providerMode?: "test" | "live"; markersThrow?: boolean; transitionThrowsTo?: string; emailThrows?: boolean; tokenThrows?: boolean; createKind?: never; env?: Record<string, string | undefined>; create?: () => Promise<unknown>; find?: () => Promise<EnvelopeSnapshot[]>; markers?: "test_markers_present" | "not_proven"; claimConflict?: boolean; storeFails?: boolean; casLoses?: boolean; emailOk?: boolean; validateVerdict?: "PASS" | "BLOCKED"; hygiene?: "PASS" | "FAIL"; matchVerdict?: "PASS" | "BLOCKED"; quoteEmail?: string } = {}) {
  const storedMode = over.storedMode ?? (over.env?.ESIGN_PROVIDER_MODE === "live" ? "live" : "test");
  const storedSource = over.storedSource ?? "cin7_contact";
  const log: string[] = [];
  const states = new Map<string, string>();
  const repo: EsignSendRepo = {
    claim: async (row) => {
      log.push(`claim:${row.recipientSource}:${row.pdfSource}:${row.providerMode}`);
      if (over.claimConflict) return { ok: false, reason: "active_request_exists" };
      states.set(REQ, "claimed");
      return { ok: true, requestId: REQ };
    },
    storeOriginalPdf: async () => {
      log.push("store");
      if (over.storeFails) throw new Error("storage down");
    },
    transition: async (id, from, to, env) => {
      log.push(`cas:${from}->${to}${env ? `:${env.envelopeId}` : ""}`);
      if (over.transitionThrowsTo === to) throw new Error("db down");
      if (over.casLoses && to === "sent") return false;
      if (states.get(id) !== from) return false;
      states.set(id, to);
      return true;
    },
    recordLookup: async (_o, _r, n, outcome) => void log.push(`lookup:${n}:${outcome}`),
    insertToken: async (_o, _r, sha) => {
      if (over.tokenThrows) throw new Error("db down");
      log.push(`token:${sha.length}`);
    },
    loadRequest: async (org, id) =>
      org === ORG && states.has(id)
        ? { state: states.get(id) as string, instanceId: INST, recipientEmail: RECIPIENT, expiresAt: new Date("2026-12-10T10:00:00Z"), orderNumber: "SO-00785", providerMode: storedMode, recipientSource: storedSource }
        : null,
  };
  const provider = {
    id: "docuseal",
    capabilities: Object.fromEntries(REQUIRED_CAPABILITIES.map((k, i) => [k, !(over.capabilityMissing && i === 0)])),
    detectTestModeMarkers: async () => {
      if (over.markersThrow) throw new Error("network");
      return { result: over.markers ?? "test_markers_present", heuristic: true, signals: over.signals ?? [] };
    },
    createEnvelope: async () => {
      log.push("create");
      if (over.create) return over.create();
      return { provider: "docuseal", envelopeId: "env-1", signerId: "sig-1" };
    },
    findByExternalId: async () => {
      log.push("find");
      return over.find ? over.find() : [];
    },
    archiveEnvelope: async (ref: { envelopeId: string }) => void log.push(`archive:${ref.envelopeId}`),
  } as unknown as SigningProvider;
  const sent: { to: string[]; text: string }[] = [];
  const deps: SendDeps = {
    config: readEsignConfig({ ...ENV, ...over.env }),
    provider,
    providerMode: over.providerMode ?? "test",
    cin7: {
      getSale: async () => ({ raw: true }),
      listAttachments: async () => [
        { id: "att-pdf", isPdf: true, downloadUrl: "https://inventory.dearsystems.com/a.pdf" },
        { id: "att-img", isPdf: false, downloadUrl: "https://inventory.dearsystems.com/a.png" },
      ],
      download: async () => new Uint8Array([37, 80, 68, 70]),
    },
    validate: () => ({ verdict: over.validateVerdict ?? "PASS", checks: over.validateVerdict === "BLOCKED" ? [{ name: "quote_status", status: "FAIL", reason: "NOT_AUTHORISED" }] : [], snapshot: { ...snapshot, email: over.quoteEmail ?? RECIPIENT } as QuoteSnapshot }),
    inspect: async () =>
      over.hygiene === "FAIL"
        ? { hygiene: { status: "FAIL", violations: [{ code: "JAVASCRIPT", layer: "bytes" }], pageCount: 1 }, lines: null, layout: null }
        : { hygiene: { status: "PASS", violations: [], pageCount: 2 }, lines: ["Total 100.00"], layout: null },
    match: () => ({ verdict: over.matchVerdict ?? "PASS", checks: over.matchVerdict === "BLOCKED" ? [{ name: "grand_total", status: "FAIL", reason: "MISMATCH" }] : [], stats: { lines: 1, grandTotalLabels: 1, grandTotalAmounts: 1, placeholders: 0 } }),
    hashes: { commercial: () => "a".repeat(64), pdf: () => "b".repeat(64) },
    repo,
    email: { send: async (m) => { if (over.emailThrows) throw new Error("smtp"); sent.push(m); log.push("email"); return { ok: over.emailOk ?? true }; } },
    newToken: () => ({ token: "tok_SECRET", sha256: hashSigningToken("tok_SECRET") }),
    now: () => new Date("2026-12-03T10:00:00Z"),
  };
  return { deps, log, sent, states };
}

const input = (over: Partial<SendInput> = {}): SendInput => ({
  orgId: ORG,
  actorUserId: "55555555-5555-4555-8555-555555555555",
  instanceId: INST,
  saleId: SALE,
  recipient: { email: RECIPIENT, name: "Pat Signer", source: "cin7_contact" },
  pdf: { source: "cin7_attachment", attachmentId: "att-pdf" },
  ...over,
});

describe("send flow: guards and pre-checks never reach the provider", () => {
  it.each([
    [{ ESIGN_ENABLED: undefined }, "ESIGN_DISABLED"],
    [{ VERCEL_ENV: "production" }, "PRODUCTION_DEPLOYMENT"],
    [{ VERCEL_ENV: undefined }, "UNKNOWN_DEPLOYMENT"],
    [{ ESIGN_SANDBOX_CIN7_INSTANCE_ID: "99999999-9999-4999-8999-999999999999" }, "NOT_SANDBOX_INSTANCE"],
    [{ ESIGN_SANDBOX_CIN7_INSTANCE_ID: undefined }, "SANDBOX_INSTANCE_NOT_CONFIGURED"],
    [{ ESIGN_RECIPIENT_ALLOWLIST: "someone@else.test" }, "RECIPIENT_NOT_ALLOWLISTED"],
    [{ ESIGN_SANDBOX_ATTESTATION: undefined }, "NO_OWNER_ATTESTATION"],
    [{ ESIGN_SIGNING_APP_ORIGIN: "http://sign.example.test" }, "SIGNING_APP_ORIGIN_MISSING"],
  ])("refuses %j with %s", async (env, code) => {
    const h = harness({ env });
    const out = await sendQuoteForSignature(h.deps, input());
    expect(out).toMatchObject({ status: "refused", stage: "guard" });
    expect((out as { codes: string[] }).codes).toContain(code);
    expect(h.log).toEqual([]);
  });

  it("refuses when the provider key is not proven to be test mode", async () => {
    const h = harness({ markers: "not_proven" });
    expect(await sendQuoteForSignature(h.deps, input())).toEqual({ status: "refused", stage: "guard", codes: ["PROVIDER_NOT_TEST_MODE"] });
    expect(h.log).toEqual([]);
  });

  it("blocks a quote that fails the contract or status policy", async () => {
    const h = harness({ validateVerdict: "BLOCKED" });
    expect(await sendQuoteForSignature(h.deps, input())).toEqual({ status: "refused", stage: "quote", codes: ["quote_status:NOT_AUTHORISED"] });
    expect(h.log).toEqual([]);
  });

  it("refuses a 'Cin7 contact' recipient who is not the quote's email", async () => {
    const h = harness({ quoteEmail: "other@sparkconsulting.co.za" });
    expect(await sendQuoteForSignature(h.deps, input())).toMatchObject({ status: "refused", stage: "recipient" });
  });

  it("allows a different address only as 'manual'", async () => {
    const h = harness({ quoteEmail: "other@sparkconsulting.co.za" });
    const out = await sendQuoteForSignature(h.deps, input({ recipient: { email: RECIPIENT, name: null, source: "manual" } }));
    expect(out).toMatchObject({ status: "sent" });
    expect(h.log[0]).toBe("claim:manual:cin7_attachment:test");
  });

  it("refuses an attachment that is not on the sale or not a PDF, and an upload without a reason", async () => {
    expect(await sendQuoteForSignature(harness().deps, input({ pdf: { source: "cin7_attachment", attachmentId: "nope" } }))).toMatchObject({ codes: ["ATTACHMENT_NOT_ON_SALE"] });
    expect(await sendQuoteForSignature(harness().deps, input({ pdf: { source: "cin7_attachment", attachmentId: "att-img" } }))).toMatchObject({ codes: ["ATTACHMENT_NOT_PDF"] });
    expect(await sendQuoteForSignature(harness().deps, input({ pdf: { source: "upload", bytes: new Uint8Array([1]), reason: " " } }))).toMatchObject({ codes: ["UPLOAD_REASON_REQUIRED"] });
  });

  it("with no attachment id, uses the sale's only PDF attachment; none or several PDFs are refused", async () => {
    const one = harness();
    expect(await sendQuoteForSignature(one.deps, input({ pdf: { source: "cin7_attachment", attachmentId: null } }))).toMatchObject({ status: "sent" });
    const none = harness();
    none.deps.cin7.listAttachments = async () => [{ id: "att-img", isPdf: false, downloadUrl: "https://inventory.dearsystems.com/a.png" }];
    expect(await sendQuoteForSignature(none.deps, input({ pdf: { source: "cin7_attachment", attachmentId: null } }))).toEqual({ status: "refused", stage: "pdf", codes: ["NO_PDF_ATTACHMENT"] });
    const two = harness();
    two.deps.cin7.listAttachments = async () => [
      { id: "a1", isPdf: true, downloadUrl: "https://inventory.dearsystems.com/1.pdf" },
      { id: "a2", isPdf: true, downloadUrl: "https://inventory.dearsystems.com/2.pdf" },
    ];
    expect(await sendQuoteForSignature(two.deps, input({ pdf: { source: "cin7_attachment", attachmentId: null } }))).toEqual({ status: "refused", stage: "pdf", codes: ["ATTACHMENT_AMBIGUOUS"] });
    expect(none.log).not.toContain("create");
    expect(two.log).not.toContain("create");
  });

  it("blocks on PDF hygiene and on the matcher, with no claim", async () => {
    const hy = harness({ hygiene: "FAIL" });
    expect(await sendQuoteForSignature(hy.deps, input())).toEqual({ status: "refused", stage: "hygiene", codes: ["JAVASCRIPT"] });
    const m = harness({ matchVerdict: "BLOCKED" });
    expect(await sendQuoteForSignature(m.deps, input())).toEqual({ status: "refused", stage: "match", codes: ["grand_total:MISMATCH"] });
    expect([...hy.log, ...m.log]).toEqual([]);
  });

  it("refuses a second active request for the same sale", async () => {
    const h = harness({ claimConflict: true });
    expect(await sendQuoteForSignature(h.deps, input())).toEqual({ status: "refused", stage: "conflict", codes: ["ACTIVE_REQUEST_EXISTS"] });
    expect(h.log).not.toContain("create");
  });
});

describe("send flow: create outcomes", () => {
  it("happy path: claim, store, create once, CAS to sent, token hash stored, link emailed", async () => {
    const h = harness();
    const out = await sendQuoteForSignature(h.deps, input());
    expect(out).toEqual({ status: "sent", requestId: REQ, emailSent: true });
    expect(h.log).toEqual(["claim:cin7_contact:cin7_attachment:test", "store", "create", "cas:claimed->sent:env-1", "token:64", "email"]);
    expect(h.sent[0].to).toEqual([RECIPIENT]);
    expect(h.sent[0].text).toContain("https://sign.example.test/s/tok_SECRET");
    expect(h.sent[0].text).not.toContain("docuseal");
  });

  it("an upload carries its reason into the claim", async () => {
    const h = harness();
    await sendQuoteForSignature(h.deps, input({ pdf: { source: "upload", bytes: new Uint8Array([1, 2]), reason: "Cin7 attachment missing" } }));
    expect(h.log[0]).toBe("claim:cin7_contact:upload:test");
  });

  it("a definite provider refusal is send_failed, with no token or email", async () => {
    const h = harness({ create: async () => { throw new ProviderError("definite_refusal", "422", 422); } });
    expect(await sendQuoteForSignature(h.deps, input())).toEqual({ status: "send_failed", requestId: REQ, code: "PROVIDER_REFUSED" });
    expect(h.log).toEqual(["claim:cin7_contact:cin7_attachment:test", "store", "create", "cas:claimed->send_failed"]);
  });

  it.each([
    ["ambiguous ProviderError", () => new ProviderError("ambiguous", "timeout")],
    ["unknown thrown value", () => new Error("socket hang up")],
  ])("%s -> create_unconfirmed, one immediate lookup, never re-created", async (_l, err) => {
    const h = harness({ create: async () => { throw err(); } });
    expect(await sendQuoteForSignature(h.deps, input())).toEqual({ status: "create_unconfirmed", requestId: REQ });
    expect(h.log.filter((l) => l === "create")).toHaveLength(1);
    expect(h.log).toContain("cas:claimed->create_unconfirmed");
    expect(h.log).toContain("lookup:0:none");
    expect(h.log.some((l) => l.startsWith("token") || l === "email")).toBe(false);
  });

  it("ambiguous create whose envelope is found immediately is adopted and notified", async () => {
    const h = harness({ create: async () => { throw new ProviderError("ambiguous", "502", 502); }, find: async () => [snap("env-9", "2026-12-03T10:00:01Z")] });
    expect(await sendQuoteForSignature(h.deps, input())).toEqual({ status: "sent", requestId: REQ, emailSent: true });
    expect(h.log).toEqual(expect.arrayContaining(["lookup:1:one", "cas:create_unconfirmed->sent:env-9", "token:64", "email"]));
  });

  it("losing the compare-and-set issues no token and no email", async () => {
    const h = harness({ casLoses: true });
    expect(await sendQuoteForSignature(h.deps, input())).toEqual({ status: "create_unconfirmed", requestId: REQ });
    expect(h.log.some((l) => l.startsWith("token") || l === "email")).toBe(false);
  });

  it("an original-PDF storage failure ends the request before any provider call", async () => {
    const h = harness({ storeFails: true });
    expect(await sendQuoteForSignature(h.deps, input())).toEqual({ status: "error", stage: "storage", code: "ORIGINAL_PDF_NOT_STORED", requestId: REQ });
    expect(h.log).not.toContain("create");
    expect(h.log).toContain("cas:claimed->send_failed");
  });

  it("an email failure leaves the request sent and reports emailSent=false", async () => {
    const h = harness({ emailOk: false });
    expect(await sendQuoteForSignature(h.deps, input())).toEqual({ status: "sent", requestId: REQ, emailSent: false });
  });
});

describe("reconcileUnconfirmed (§5.1a)", () => {
  const ids = { orgId: ORG, requestId: REQ };

  it("adopts the earliest of several matches, then (as the winner) archives the rest", async () => {
    const h = harness({ find: async () => [snap("env-late", "2026-12-03T10:00:05Z"), snap("env-early", "2026-12-03T10:00:01Z")] });
    h.states.set(REQ, "create_unconfirmed");
    expect(await reconcileUnconfirmed(h.deps, ids)).toMatchObject({ status: "sent" });
    const cas = h.log.indexOf("cas:create_unconfirmed->sent:env-early");
    expect(cas).toBeGreaterThan(-1);
    expect(h.log.indexOf("archive:env-late")).toBeGreaterThan(cas);
    expect(h.log).not.toContain("archive:env-early");
    expect(h.sent[0].text).toContain("/s/tok_SECRET");
  });

  it("a reconciler that loses the compare-and-set archives nothing and issues nothing", async () => {
    const h = harness({ casLoses: true, find: async () => [snap("env-a", "2026-12-03T10:00:01Z"), snap("env-b", "2026-12-03T10:00:02Z")] });
    h.states.set(REQ, "create_unconfirmed");
    expect(await reconcileUnconfirmed(h.deps, ids)).toEqual({ status: "create_unconfirmed", requestId: REQ });
    expect(h.log.some((l) => l.startsWith("archive") || l.startsWith("token") || l === "email")).toBe(false);
  });

  it("does nothing when the kill switch is off or the recipient is no longer allow-listed", async () => {
    for (const env of [{ ESIGN_ENABLED: "false" }, { ESIGN_RECIPIENT_ALLOWLIST: "someone@else.test" }]) {
      const h = harness({ env, find: async () => [snap("env-1", "2026-12-03T10:00:01Z")] });
      h.states.set(REQ, "create_unconfirmed");
      expect(await reconcileUnconfirmed(h.deps, ids)).toMatchObject({ status: "refused", stage: "guard" });
      expect(h.log).toEqual([]);
    }
  });

  it("only acts on a create_unconfirmed row of the given org (never send_failed, never another org)", async () => {
    const h = harness({ find: async () => [snap("env-1", "2026-12-03T10:00:01Z")] });
    h.states.set(REQ, "send_failed");
    expect(await reconcileUnconfirmed(h.deps, ids)).toEqual({ status: "refused", stage: "state", codes: ["NOT_UNCONFIRMED"] });
    h.states.set(REQ, "create_unconfirmed");
    expect(await reconcileUnconfirmed(h.deps, { orgId: "99999999-9999-4999-8999-999999999999", requestId: REQ })).toMatchObject({ status: "refused", stage: "state" });
    expect(h.log).toEqual([]);
  });

  it("ignores envelopes whose echoed metadata names another org or request", async () => {
    const h = harness({ find: async () => [snap("env-x", "2026-12-03T10:00:01Z", "99999999-9999-4999-8999-999999999999")] });
    h.states.set(REQ, "create_unconfirmed");
    expect(await reconcileUnconfirmed(h.deps, ids)).toEqual({ status: "create_unconfirmed", requestId: REQ });
    expect(h.log).toContain("lookup:0:none");
  });

  it("records a failed lookup as 'error' and stays unconfirmed", async () => {
    const h = harness({ find: async () => { throw new ProviderError("ambiguous", "503", 503); } });
    h.states.set(REQ, "create_unconfirmed");
    expect(await reconcileUnconfirmed(h.deps, ids)).toEqual({ status: "create_unconfirmed", requestId: REQ });
    expect(h.log).toEqual(["find", "lookup:0:error"]);
  });

  it("never prefers an envelope with an unparseable creation date as the earliest", async () => {
    const h = harness({ find: async () => [snap("env-bad", "not a date"), snap("env-good", "2026-12-03T10:00:09Z")] });
    h.states.set(REQ, "create_unconfirmed");
    await reconcileUnconfirmed(h.deps, ids);
    expect(h.log).toContain("cas:create_unconfirmed->sent:env-good");
  });
});

describe("review follow-ups", () => {
  it("refuses a provider missing a required capability, a non-test provider mode, and a failing mode check", async () => {
    expect(await sendQuoteForSignature(harness({ capabilityMissing: true }).deps, input())).toMatchObject({ codes: ["PROVIDER_CAPABILITY_MISSING"] });
    expect(await sendQuoteForSignature(harness({ providerMode: "live" }).deps, input())).toMatchObject({ codes: ["PROVIDER_MODE_MISMATCH"] });
    expect(await sendQuoteForSignature(harness({ markersThrow: true }).deps, input())).toMatchObject({ codes: ["PROVIDER_MODE_CHECK_FAILED"] });
  });

  it("refuses a development deployment (Preview only)", async () => {
    const out = await sendQuoteForSignature(harness({ env: { VERCEL_ENV: "development" } }).deps, input());
    expect((out as { codes: string[] }).codes).toContain("NOT_PREVIEW_DEPLOYMENT");
  });

  it("a local (configuration) refusal from create is send_failed, not create_unconfirmed", async () => {
    const h = harness({ create: async () => { throw new ProviderError("refused_locally", "not configured"); } });
    expect(await sendQuoteForSignature(h.deps, input())).toEqual({ status: "send_failed", requestId: REQ, code: "PROVIDER_NOT_CONFIGURED" });
    expect(h.log).not.toContain("find");
  });

  it("if recording the envelope fails after a successful create, the request falls back to create_unconfirmed", async () => {
    const h = harness({ transitionThrowsTo: "sent" });
    expect(await sendQuoteForSignature(h.deps, input())).toEqual({ status: "create_unconfirmed", requestId: REQ });
    expect(h.states.get(REQ)).toBe("create_unconfirmed");
    expect(h.log.some((l) => l.startsWith("token") || l === "email")).toBe(false);
  });

  it("a 'sent' write whose reply was lost is reported from the stored state (sent, no link issued)", async () => {
    const h = harness({ transitionThrowsTo: "sent" });
    // Simulate: the UPDATE committed, then the reply failed.
    const repo = h.deps.repo;
    const orig = repo.transition;
    repo.transition = async (id, from, to, env) => {
      if (to === "sent") { h.states.set(id, "sent"); throw new Error("reply lost"); }
      return orig(id, from, to, env);
    };
    expect(await sendQuoteForSignature(h.deps, input())).toEqual({ status: "sent", requestId: REQ, emailSent: false });
    expect(h.log.some((l) => l.startsWith("token") || l === "email")).toBe(false);
  });

  it("an email transport exception or a token insert failure leaves the request sent with emailSent=false", async () => {
    expect(await sendQuoteForSignature(harness({ emailThrows: true }).deps, input())).toEqual({ status: "sent", requestId: REQ, emailSent: false });
    const t = harness({ tokenThrows: true });
    expect(await sendQuoteForSignature(t.deps, input())).toEqual({ status: "sent", requestId: REQ, emailSent: false });
    expect(t.sent).toHaveLength(0);
  });

  it("a recipient with padding and mixed case is matched and used lower-cased", async () => {
    const h = harness();
    await sendQuoteForSignature(h.deps, input({ recipient: { email: "  Signer@SparkConsulting.co.za ", name: null, source: "cin7_contact" } }));
    expect(h.sent[0].to).toEqual([RECIPIENT]);
  });

  it("the email carries no URL other than the signing-app link", async () => {
    const h = harness();
    await sendQuoteForSignature(h.deps, input());
    const urls = h.sent[0].text.match(/https?:\/\/\S+/g) ?? [];
    expect(urls).toEqual(["https://sign.example.test/s/tok_SECRET"]);
  });

  it("only a quote-number-shaped order number reaches the subject", () => {
    expect(safeOrderNumber("SO-00785")).toBe("SO-00785");
    expect(safeOrderNumber("Visit evil.example/login")).toBeNull();
    expect(safeOrderNumber("Visit evil.example")).toBeNull();
    expect(safeOrderNumber("evil.example")).toBeNull();
    expect(safeOrderNumber("http://x")).toBeNull();
    expect(safeOrderNumber("a\nb")).toBeNull();
    expect(safeOrderNumber(null)).toBeNull();
  });
});

// ── PR9: production profile ────────────────────────────────────────────────────────────────────
const PROD = {
  ESIGN_PROFILE: "production",
  ESIGN_PROVIDER_MODE: "live",
  ESIGN_ENABLED: "true",
  VERCEL_ENV: "production",
  ESIGN_SANDBOX_CIN7_INSTANCE_ID: undefined,
  ESIGN_RECIPIENT_ALLOWLIST: undefined,
  ESIGN_SANDBOX_ATTESTATION: undefined,
  ESIGN_SIGNING_APP_ORIGIN: "https://sign.example.test",
};

describe("PR9 production profile: disabled by default, fails closed", () => {
  it("the default (no ESIGN_PROFILE) is the unchanged sandbox profile; production deployments stay refused", async () => {
    expect(readEsignConfig({}).profile).toBe("sandbox");
    expect(await sendQuoteForSignature(harness({ env: { VERCEL_ENV: "production" } }).deps, input())).toMatchObject({ codes: expect.arrayContaining(["PRODUCTION_DEPLOYMENT"]) });
  });

  it.each([["prod"], ["Production"], ["live"], [" production-ish"]])("an unrecognised ESIGN_PROFILE (%s) refuses everything", async (p) => {
    expect(readEsignConfig({ ESIGN_PROFILE: p }).profile).toBe("invalid");
    expect(await sendQuoteForSignature(harness({ env: { ...PROD, ESIGN_PROFILE: p }, providerMode: "live", markers: "not_proven" }).deps, input())).toEqual({ status: "refused", stage: "guard", codes: ["INVALID_PROFILE"] });
  });

  it("production on a Production deployment with a LIVE key and the Cin7 contact proceeds past every guard to the Cin7 read", async () => {
    const h = harness({ env: PROD, providerMode: "live", markers: "not_proven" });
    const out = await sendQuoteForSignature(h.deps, input());
    expect(out.status).toBe("sent");
    expect(h.log[0]).toBe("claim:cin7_contact:cin7_attachment:live");
  });

  it("a TEST-mode DocuSeal key under the production profile is refused before any Cin7 read, claim or provider write", async () => {
    const h = harness({ env: PROD, providerMode: "live", markers: "test_markers_present" });
    expect(await sendQuoteForSignature(h.deps, input())).toEqual({ status: "refused", stage: "guard", codes: ["PROVIDER_IN_TEST_MODE"] });
    expect(h.log).toEqual([]);
  });

  it("production needs ESIGN_PROVIDER_MODE=live; a failing mode check refuses", async () => {
    expect(await sendQuoteForSignature(harness({ env: { ...PROD, ESIGN_PROVIDER_MODE: "test" }, providerMode: "test", markers: "test_markers_present" }).deps, input())).toMatchObject({ codes: ["PROVIDER_MODE_NOT_LIVE"] });
    expect(await sendQuoteForSignature(harness({ env: PROD, providerMode: "live", markersThrow: true }).deps, input())).toMatchObject({ codes: ["PROVIDER_MODE_CHECK_FAILED"] });
  });

  it("any sandbox-only setting on a Production deployment refuses (a sandbox config can never leak into production)", async () => {
    for (const extra of [{ ESIGN_SANDBOX_ATTESTATION: "owner-attestation-2026-12-03" }, { ESIGN_SANDBOX_CIN7_INSTANCE_ID: INST }, { ESIGN_RECIPIENT_ALLOWLIST: RECIPIENT }]) {
      expect(await sendQuoteForSignature(harness({ env: { ...PROD, ...extra }, providerMode: "live", markers: "not_proven" }).deps, input())).toMatchObject({ codes: ["SANDBOX_CONFIG_IN_PRODUCTION"] });
    }
  });

  it("a manual recipient is refused in production unless ESIGN_ALLOW_MANUAL_RECIPIENTS=true", async () => {
    const manual = input({ recipient: { email: "someone.else@example.com", name: "X", source: "manual" } });
    expect(await sendQuoteForSignature(harness({ env: PROD, providerMode: "live", markers: "not_proven" }).deps, manual)).toMatchObject({ codes: ["RECIPIENT_MANUAL_NOT_APPROVED"] });
    const allowed = await sendQuoteForSignature(harness({ env: { ...PROD, ESIGN_ALLOW_MANUAL_RECIPIENTS: "true" }, providerMode: "live", markers: "not_proven" }).deps, manual);
    expect(allowed.status).toBe("sent");
  });

  it("production on a Preview is refused unless it is an explicit drill; a drill on Production is refused", async () => {
    expect(await sendQuoteForSignature(harness({ env: { ...PROD, VERCEL_ENV: "preview" }, providerMode: "live", markers: "not_proven" }).deps, input())).toMatchObject({ codes: ["PRODUCTION_PROFILE_ON_PREVIEW"] });
    expect(await sendQuoteForSignature(harness({ env: { ...PROD, ESIGN_PRODUCTION_DRILL: "true" }, providerMode: "live", markers: "not_proven" }).deps, input())).toMatchObject({ codes: ["DRILL_ON_PRODUCTION"] });
    for (const v of ["development", undefined]) {
      expect((await sendQuoteForSignature(harness({ env: { ...PROD, VERCEL_ENV: v }, providerMode: "live", markers: "not_proven" }).deps, input())).status).toBe("refused");
    }
  });

  it("a drill keeps the sandbox limits: Spark Demo instance and allow-listed recipient only", async () => {
    const drill = { ...PROD, VERCEL_ENV: "preview", ESIGN_PRODUCTION_DRILL: "true", ESIGN_SANDBOX_CIN7_INSTANCE_ID: INST, ESIGN_RECIPIENT_ALLOWLIST: RECIPIENT };
    expect(await sendQuoteForSignature(harness({ env: drill, providerMode: "live", markers: "test_markers_present" }).deps, input())).toMatchObject({ codes: ["PROVIDER_IN_TEST_MODE"] });
    expect(await sendQuoteForSignature(harness({ env: { ...drill, ESIGN_RECIPIENT_ALLOWLIST: "x@y.zz" }, providerMode: "live", markers: "not_proven" }).deps, input())).toMatchObject({ codes: ["RECIPIENT_NOT_ALLOWLISTED"] });
    expect(await sendQuoteForSignature(harness({ env: { ...drill, ESIGN_SANDBOX_CIN7_INSTANCE_ID: "99999999-9999-4999-8999-999999999999" }, providerMode: "live", markers: "not_proven" }).deps, input())).toMatchObject({ codes: ["NOT_SANDBOX_INSTANCE"] });
  });

  it("missing secrets and the kill switch refuse in production", async () => {
    expect(await sendQuoteForSignature(harness({ env: { ...PROD, ESIGN_ENABLED: undefined }, providerMode: "live", markers: "not_proven" }).deps, input())).toMatchObject({ codes: expect.arrayContaining(["ESIGN_DISABLED"]) });
    expect(await sendQuoteForSignature(harness({ env: { ...PROD, ESIGN_SIGNING_APP_ORIGIN: undefined }, providerMode: "live", markers: "not_proven" }).deps, input())).toMatchObject({ codes: ["SIGNING_APP_ORIGIN_MISSING"] });
  });
});

describe("PR9 review fixes", () => {
  const ids = { orgId: ORG, requestId: REQ };
  const LIVE = { env: PROD, providerMode: "live" as const, markers: "not_proven" as const };

  it("S2: production refuses a key showing ANY test-mode signal, not only all of them", async () => {
    const h = harness({ ...LIVE, signals: ["user_first_name_test"] });
    expect(await sendQuoteForSignature(h.deps, input())).toMatchObject({ codes: ["PROVIDER_IN_TEST_MODE"] });
    expect(h.log).toEqual([]);
  });

  it("S1: reconcile under production with ESIGN_PROVIDER_MODE=test adopts nothing and sends no email", async () => {
    const h = harness({ env: { ...PROD, ESIGN_PROVIDER_MODE: "test" }, storedMode: "test", find: async () => [snap("env-1", "2026-12-03T10:00:01Z")] });
    h.states.set(REQ, "create_unconfirmed");
    expect(await reconcileUnconfirmed(h.deps, ids)).toMatchObject({ status: "refused", stage: "guard", codes: expect.arrayContaining(["PROVIDER_MODE_NOT_LIVE"]) });
    expect(h.log).toEqual([]);
  });

  it("S1: reconcile refuses a stored request whose mode differs from the configured one", async () => {
    const h = harness({ ...LIVE, storedMode: "test", find: async () => [snap("env-1", "2026-12-03T10:00:01Z")] });
    h.states.set(REQ, "create_unconfirmed");
    expect(await reconcileUnconfirmed(h.deps, ids)).toMatchObject({ codes: ["PROVIDER_MODE_MISMATCH"] });
    expect(h.log).toEqual([]);
  });

  it("S1: a manual recipient approved earlier gets no email once ESIGN_ALLOW_MANUAL_RECIPIENTS is withdrawn", async () => {
    const h = harness({ ...LIVE, storedSource: "manual", find: async () => [snap("env-1", "2026-12-03T10:00:01Z")] });
    h.states.set(REQ, "create_unconfirmed");
    expect(await reconcileUnconfirmed(h.deps, ids)).toMatchObject({ codes: ["RECIPIENT_MANUAL_NOT_APPROVED"] });
    expect(h.log).toEqual([]);
    const ok = harness({ env: { ...PROD, ESIGN_ALLOW_MANUAL_RECIPIENTS: "true" }, providerMode: "live", markers: "not_proven", storedSource: "manual", find: async () => [snap("env-1", "2026-12-03T10:00:01Z")] });
    ok.states.set(REQ, "create_unconfirmed");
    expect(await reconcileUnconfirmed(ok.deps, ids)).toMatchObject({ status: "sent" });
  });

  it("nit: any sandbox-only variable present at all (even malformed) refuses on Production", async () => {
    for (const extra of [{ ESIGN_SANDBOX_ATTESTATION: "x" }, { ESIGN_RECIPIENT_ALLOWLIST: "not-an-email" }]) {
      expect(await sendQuoteForSignature(harness({ ...LIVE, env: { ...PROD, ...extra } }).deps, input())).toMatchObject({ codes: ["SANDBOX_CONFIG_IN_PRODUCTION"] });
    }
  });
});
