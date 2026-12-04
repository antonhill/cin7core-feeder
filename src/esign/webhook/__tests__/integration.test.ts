import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { DocusealAdapter } from "@/esign/docuseal/adapter";
import { computeSignature, SIGNATURE_HEADER } from "@/esign/docuseal/webhook-signature";
import { handleWebhook, type WebhookDeps } from "@/esign/webhook/handler";
import { applyProviderState, type LifecycleDeps, type LifecycleRequest } from "@/esign/lifecycle/apply";
import type { EnvelopeSnapshot, NormalisedEvidence, ProviderEvent } from "@/esign/provider";
import type { QuoteSnapshot } from "@/esign/quote/normalize";

// Controlled integration: the REAL DocuSeal signature check and payload parser, the REAL handler and
// the REAL lifecycle engine, over an in-memory store with the schema's semantics (unique
// (provider, dedup_key) events, compare-and-set transitions, insert-only evidence). Only the
// provider API read is simulated. Synthetic secret, never a real one.
const SECRET = "whsec_synthetic_integration";
const T0 = new Date("2026-12-04T10:00:00Z");
const ORG = "11111111-1111-4111-8111-111111111111";
const REQ = "44444444-4444-4444-8444-444444444444";

function world(initialState = "sent") {
  const events = new Map<string, { id: string; state: string; attempts: number; requestId: string | null }>();
  const docs = new Map<string, string>();
  const row: LifecycleRequest = {
    id: REQ, orgId: ORG, state: initialState, instanceId: "i", saleId: "s", commercialSha256: "c".repeat(64), originalPdfSha256: "a".repeat(64),
    providerMode: "test", provider: "docuseal", envelopeId: "123", signerId: "456", requiredVerification: "email_otp", lateCompletionFlag: false,
    completedAt: null, expiresAt: new Date("2026-12-11T00:00:00Z"),
  };
  let providerSnap: Partial<EnvelopeSnapshot> = { status: "viewed" };
  let reads = 0;
  let now = T0;
  const adapter = new DocusealAdapter({ apiBase: "https://api.docuseal.com", apiKey: "synthetic-key-not-real", webhookSecret: SECRET, fetchImpl: (async () => { throw new Error("no network"); }) as unknown as typeof fetch });
  const provider = Object.create(adapter) as DocusealAdapter;
  provider.getEnvelope = async () => {
    reads++;
    return { ref: { provider: "docuseal", envelopeId: "123", signerId: "456" }, status: "pending", archived: false, externalId: REQ, metadata: { org_id: ORG, request_id: REQ }, createdAt: "2026-12-04T08:00:00Z", completedAt: null, expiresAt: null, completionSource: "signer", events: [], ...providerSnap } as EnvelopeSnapshot;
  };
  provider.fetchEvidence = async () => ({ signedPdf: Buffer.from("%PDF-signed"), auditLog: Buffer.from("%PDF-audit"), originalSha256FromProvider: "a".repeat(64), signedSha256: createHash("sha256").update("%PDF-signed").digest("hex"), signatureValid: true, completionSource: "signer", signerVerification: { method: "email_otp", passedAt: "2026-12-04T09:59:00Z" }, signerSession: { ip: "203.0.113.9", userAgent: "UA", viewed: true, started: true, completed: true }, providerTestModeStamp: true }) as NormalisedEvidence;

  const lifecycle: LifecycleDeps = {
    provider,
    repo: {
      transition: async (_id, from, to) => (row.state === from ? ((row.state = to), true) : false),
      flagLate: async () => void (row.lateCompletionFlag = true),
      storeEvidence: async (_r, kind, _b, sha) => (docs.has(kind) ? (docs.get(kind) === sha ? "exists_same" : "exists_different") : (docs.set(kind, sha), "stored")),
    },
    reconcile: async () => ({ status: "sent" }),
    cin7GetSale: async () => ({}),
    validate: () => ({ verdict: "PASS", checks: [], snapshot: { saleId: "s" } as QuoteSnapshot }),
    commercialHash: () => "c".repeat(64),
    sha256: (b) => createHash("sha256").update(b).digest("hex"),
    log: () => undefined,
  };
  let seq = 0;
  const deps: WebhookDeps = {
    env: { ESIGN_ENABLED: "true" },
    now: () => now,
    provider: () => provider,
    events: {
      // unique (provider, dedup_key): a re-delivery returns the existing row
      record: async (e: ProviderEvent) => {
        const k = `${e.provider}|${e.dedupKey}`;
        const ex = events.get(k);
        if (ex) return { id: ex.id, state: ex.state };
        const r = { id: `ev${++seq}`, state: "received", attempts: 0, requestId: null };
        events.set(k, r);
        return { id: r.id, state: r.state };
      },
      markProcessing: async (id) => { for (const r of events.values()) if (r.id === id) { r.state = "processing"; r.attempts++; } },
      markDone: async (id, link, state) => { for (const r of events.values()) if (r.id === id) { r.state = state; r.requestId = link?.requestId ?? null; } },
      markFailed: async (id) => { for (const r of events.values()) if (r.id === id) r.state = "failed"; },
    },
    findByExternalId: async (id) => (id === REQ ? { ...row } : null),
    findByEnvelopeId: async (_p, id) => (id === row.envelopeId ? { ...row } : null),
    apply: (r) => applyProviderState(lifecycle, r),
    log: () => undefined,
  };
  const signed = (body: string, at = now) => {
    const ts = Math.floor(at.getTime() / 1000);
    return new Request("https://toolbox.test/api/webhooks/esign-docuseal", { method: "POST", body, headers: { "content-type": "application/json", [SIGNATURE_HEADER]: `${ts}.${computeSignature(Buffer.from(body), SECRET, ts)}` } });
  };
  return {
    row, events, docs, deps, signed,
    setProvider: (s: Partial<EnvelopeSnapshot>) => void (providerSnap = s),
    advance: (sec: number) => void (now = new Date(now.getTime() + sec * 1000)),
    reads: () => reads,
  };
}

const body = (type: string, submitterId: number, externalId: string | null, ts = "2026-12-04T09:59:58Z") =>
  JSON.stringify({ event_type: type, timestamp: ts, data: { id: submitterId, external_id: externalId, submission: { id: submitterId === 456 ? 123 : 999 } } });

describe("webhook integration: duplicate, replayed and unknown-submission deliveries", () => {
  it("a re-delivery of the same event (freshly signed, as the relay does) is answered 200 and never re-applied", async () => {
    const w = world();
    expect((await handleWebhook(w.signed(body("form.viewed", 456, REQ)), w.deps)).status).toBe(200);
    expect(w.row.state).toBe("viewed");
    const readsAfterFirst = w.reads();
    w.advance(60);
    expect((await handleWebhook(w.signed(body("form.viewed", 456, REQ)), w.deps)).status).toBe(200);
    expect(w.reads()).toBe(readsAfterFirst); // the provider was not even re-read
    expect([...w.events.values()]).toHaveLength(1);
    expect([...w.events.values()][0]).toMatchObject({ state: "done", attempts: 1, requestId: REQ });
  });

  it("a captured request replayed byte-for-byte after the 300 s window is refused 401 with nothing written", async () => {
    const w = world();
    const captured = body("form.completed", 456, REQ);
    const sentAt = new Date(T0);
    w.advance(301);
    const res = await handleWebhook(w.signed(captured, sentAt), w.deps);
    expect(res.status).toBe(401);
    expect(w.events.size).toBe(0);
    expect(w.reads()).toBe(0);
    expect(w.row.state).toBe("sent");
  });

  it("a replay inside the window carrying a forged (re-timestamped) signature is refused 401", async () => {
    const w = world();
    const b = body("form.completed", 456, REQ);
    const good = w.signed(b);
    const [, mac] = (good.headers.get(SIGNATURE_HEADER) as string).split(".");
    const forged = new Request(good.url, { method: "POST", body: b, headers: { "content-type": "application/json", [SIGNATURE_HEADER]: `${Math.floor(T0.getTime() / 1000) + 5}.${mac}` } });
    expect((await handleWebhook(forged, w.deps)).status).toBe(401);
    expect(w.events.size).toBe(0);
  });

  it("an event for a submission Toolbox did not create is recorded as ignored (200), touches no request, and its re-delivery is a no-op", async () => {
    const w = world();
    expect((await handleWebhook(w.signed(body("form.viewed", 777, null)), w.deps)).status).toBe(200);
    expect([...w.events.values()][0]).toMatchObject({ state: "ignored", requestId: null });
    expect(w.reads()).toBe(0);
    expect(w.row.state).toBe("sent");
    expect((await handleWebhook(w.signed(body("form.viewed", 777, null)), w.deps)).status).toBe(200);
    expect(w.events.size).toBe(1);
  });

  it("an unknown external id that is not a UUID is never looked up; still ignored", async () => {
    const w = world();
    expect((await handleWebhook(w.signed(body("form.viewed", 777, "'; drop table x; --")), w.deps)).status).toBe(200);
    expect([...w.events.values()][0].state).toBe("ignored");
  });

  it("#315: the completion webhook of a cancelled (archived) request flags it late and retains the signed evidence; its re-delivery changes nothing", async () => {
    const w = world("archived");
    w.setProvider({ status: "completed", archived: true, completedAt: "2026-12-04T09:59:57Z" });
    expect((await handleWebhook(w.signed(body("form.completed", 456, REQ)), w.deps)).status).toBe(200);
    expect(w.row).toMatchObject({ state: "archived", lateCompletionFlag: true });
    expect([...w.docs.keys()].sort()).toEqual(["audit_log", "signed_pdf"]);
    expect((await handleWebhook(w.signed(body("form.completed", 456, REQ)), w.deps)).status).toBe(200);
    expect(w.row.state).toBe("archived");
    expect(w.docs.size).toBe(2);
  });

  it("a full signer journey: viewed -> completed -> accepted, then a duplicate completion is a no-op", async () => {
    const w = world();
    await handleWebhook(w.signed(body("form.viewed", 456, REQ, "2026-12-04T09:59:00Z")), w.deps);
    w.setProvider({ status: "completed", completedAt: "2026-12-04T09:59:57Z" });
    expect((await handleWebhook(w.signed(body("form.completed", 456, REQ)), w.deps)).status).toBe(200);
    expect(w.row.state).toBe("accepted");
    expect((await handleWebhook(w.signed(body("form.completed", 456, REQ)), w.deps)).status).toBe(200);
    expect(w.row.state).toBe("accepted");
    expect(w.events.size).toBe(2);
  });
});
