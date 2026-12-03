import { describe, expect, it } from "vitest";
import { ProviderError, type EnvelopeSnapshot, type SigningProvider } from "@/esign/provider";
import { readEsignConfig } from "@/esign/send/config";
import { sendQuoteForSignature, reconcileUnconfirmed, type SendDeps, type SendInput, type EsignSendRepo } from "@/esign/send/flow";
import { hashSigningToken } from "@/esign/send/tokens";
import type { QuoteSnapshot } from "@/esign/quote/normalize";

const ORG = "11111111-1111-4111-8111-111111111111";
const INST = "22222222-2222-4222-8222-222222222222";
const SALE = "33333333-3333-4333-8333-333333333333";
const REQ = "44444444-4444-4444-8444-444444444444";
const RECIPIENT = "signer@sparkconsulting.co.za";

const ENV = {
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

function harness(over: { env?: Record<string, string | undefined>; create?: () => Promise<unknown>; find?: () => Promise<EnvelopeSnapshot[]>; markers?: "test_markers_present" | "not_proven"; claimConflict?: boolean; storeFails?: boolean; casLoses?: boolean; emailOk?: boolean; validateVerdict?: "PASS" | "BLOCKED"; hygiene?: "PASS" | "FAIL"; matchVerdict?: "PASS" | "BLOCKED"; quoteEmail?: string } = {}) {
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
      if (over.casLoses && to === "sent") return false;
      if (states.get(id) !== from) return false;
      states.set(id, to);
      return true;
    },
    recordLookup: async (_o, _r, n, outcome) => void log.push(`lookup:${n}:${outcome}`),
    insertToken: async (_o, _r, sha) => void log.push(`token:${sha.length}`),
  };
  const provider = {
    id: "docuseal",
    detectTestModeMarkers: async () => ({ result: over.markers ?? "test_markers_present", heuristic: true, signals: [] }),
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
    providerMode: "test",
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
    email: { send: async (m) => { sent.push(m); log.push("email"); return { ok: over.emailOk ?? true }; } },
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
  const req = { orgId: ORG, requestId: REQ, recipientEmail: RECIPIENT, expiresAt: new Date("2026-12-10T10:00:00Z") };

  it("adopts the earliest of several matches and archives the rest", async () => {
    const h = harness({ find: async () => [snap("env-late", "2026-12-03T10:00:05Z"), snap("env-early", "2026-12-03T10:00:01Z")] });
    h.states.set(REQ, "create_unconfirmed");
    expect(await reconcileUnconfirmed(h.deps, req)).toMatchObject({ status: "sent" });
    expect(h.log).toEqual(expect.arrayContaining(["lookup:2:many", "archive:env-late", "cas:create_unconfirmed->sent:env-early"]));
    expect(h.log).not.toContain("archive:env-early");
  });

  it("ignores envelopes whose echoed metadata names another org or request", async () => {
    const h = harness({ find: async () => [snap("env-x", "2026-12-03T10:00:01Z", "99999999-9999-4999-8999-999999999999")] });
    h.states.set(REQ, "create_unconfirmed");
    expect(await reconcileUnconfirmed(h.deps, req)).toEqual({ status: "create_unconfirmed", requestId: REQ });
    expect(h.log).toContain("lookup:0:none");
  });

  it("records a failed lookup as 'error' and stays unconfirmed", async () => {
    const h = harness({ find: async () => { throw new ProviderError("ambiguous", "503", 503); } });
    h.states.set(REQ, "create_unconfirmed");
    expect(await reconcileUnconfirmed(h.deps, req)).toEqual({ status: "create_unconfirmed", requestId: REQ });
    expect(h.log).toEqual(["find", "lookup:0:error"]);
  });
});
