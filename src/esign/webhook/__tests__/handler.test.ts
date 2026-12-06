import { beforeEach, describe, expect, it } from "vitest";
import { DocusealAdapter } from "@/esign/docuseal/adapter";
import { computeSignature, SIGNATURE_HEADER } from "@/esign/docuseal/webhook-signature";
import { handleWebhook, MAX_WEBHOOK_BYTES, type WebhookDeps } from "@/esign/webhook/handler";
import type { ApplyOutcome, LifecycleRequest } from "@/esign/lifecycle/apply";
import type { ProviderEvent } from "@/esign/provider";

// Synthetic secret, same convention as the PR1 tests (not a real credential).
const SECRET = "whsec_synthetic";
const NOW = new Date("2026-12-04T10:00:00Z");
const TS = Math.floor(NOW.getTime() / 1000);
const REQ_ID = "44444444-4444-4444-8444-444444444444";

const adapter = () => new DocusealAdapter({ apiBase: "https://api.docuseal.com", apiKey: "synthetic-key-not-real", webhookSecret: SECRET, fetchImpl: (async () => { throw new Error("no network in tests"); }) as unknown as typeof fetch });

const request: LifecycleRequest = {
  id: REQ_ID, orgId: "11111111-1111-4111-8111-111111111111", state: "sent", instanceId: "i", saleId: "s", commercialSha256: "c".repeat(64), originalPdfSha256: "a".repeat(64),
  providerMode: "test", provider: "docuseal", envelopeId: "123", signerId: "456", requiredVerification: "email_otp", lateCompletionFlag: false,
  completedAt: null, expiresAt: new Date("2026-12-11T00:00:00Z"),
};

const formCompleted = (over: Record<string, unknown> = {}) => JSON.stringify({ event_type: "form.completed", timestamp: "2026-12-04T09:59:58Z", data: { id: 456, external_id: REQ_ID, submission: { id: 123 }, ...over } });

function req(body: string, o: { sig?: string; ts?: number; secret?: string; method?: string } = {}) {
  const ts = o.ts ?? TS;
  const sig = o.sig ?? `${ts}.${computeSignature(Buffer.from(body), o.secret ?? SECRET, ts)}`;
  return new Request("https://toolbox.test/api/webhooks/esign-docuseal", { method: o.method ?? "POST", body, headers: { "content-type": "application/json", [SIGNATURE_HEADER]: sig } });
}

type Calls = { db: string[]; applied: string[]; logs: string[] };
function deps(o: { existing?: string; find?: "external" | "envelope" | "none"; outcome?: ApplyOutcome; applyThrows?: boolean; env?: Record<string, string | undefined>; providerThrows?: boolean } = {}, c: Calls = { db: [], applied: [], logs: [] }): WebhookDeps {
  return {
    env: { ESIGN_ENABLED: "true", ...o.env },
    now: () => NOW,
    provider: () => {
      if (o.providerThrows) throw new Error("not configured");
      return adapter();
    },
    events: {
      record: async (e: ProviderEvent) => (c.db.push(`record:${e.dedupKey}`), { id: "ev1", state: o.existing ?? "received" }),
      markProcessing: async () => void c.db.push("processing"),
      markDone: async (_id, link, state) => void c.db.push(`${state}:${link ? link.requestId : "-"}`),
      markFailed: async (_id, code) => void c.db.push(`failed:${code}`),
    },
    findByExternalId: async (id) => (c.db.push(`byExternal:${id}`), o.find === "external" || o.find === undefined ? request : null),
    findByEnvelopeId: async (_p, id) => (c.db.push(`byEnvelope:${id}`), o.find === "envelope" ? request : null),
    apply: async (r) => {
      c.applied.push(r.id);
      if (o.applyThrows) throw new Error("esign lifecycle request read failed: 08006");
      return o.outcome ?? { result: "transitioned", from: "sent", to: "viewed" };
    },
    log: (e, f) => void c.logs.push(`${e} ${JSON.stringify(f)}`),
  };
}

describe("DocuSeal webhook (§5.3)", () => {
  let c: Calls;
  beforeEach(() => {
    c = { db: [], applied: [], logs: [] };
  });

  it("a signed event is recorded, mapped by external id, applied (re-read happens inside apply) and marked done", async () => {
    const res = await handleWebhook(req(formCompleted()), deps({}, c));
    expect(res.status).toBe(200);
    expect(c.db).toEqual([`record:form.completed|456|2026-12-04T09:59:58Z`, "processing", `byExternal:${REQ_ID}`, `done:${REQ_ID}`]);
    expect(c.applied).toEqual([REQ_ID]);
  });

  it.each([
    ["no signature", (b: string) => new Request("https://t/x", { method: "POST", body: b })],
    ["a signature by another secret", (b: string) => req(b, { secret: "whsec_other" })],
    ["a stale timestamp (> 300 s)", (b: string) => req(b, { ts: TS - 301 })],
    ["a future timestamp (> 300 s)", (b: string) => req(b, { ts: TS + 301 })],
    ["a malformed signature header", (b: string) => req(b, { sig: "nope" })],
  ])("%s -> 401, no body, NO database write", async (_l, make) => {
    const res = await handleWebhook(make(formCompleted()), deps({}, c));
    expect(res.status).toBe(401);
    expect(await res.text()).toBe("");
    expect(c.db).toEqual([]);
    expect(c.applied).toEqual([]);
  });

  it("a body changed after signing is refused", async () => {
    const r = req(formCompleted());
    const tampered = new Request(r.url, { method: "POST", body: formCompleted({ id: 457 }), headers: r.headers });
    expect((await handleWebhook(tampered, deps({}, c))).status).toBe(401);
    expect(c.db).toEqual([]);
  });

  it("the kill switch, or an unconfigured provider, is a plain 404 with nothing written", async () => {
    expect((await handleWebhook(req(formCompleted()), deps({ env: { ESIGN_ENABLED: undefined } }, c))).status).toBe(404);
    expect((await handleWebhook(req(formCompleted()), deps({ providerThrows: true }, c))).status).toBe(404);
    expect(c.db).toEqual([]);
  });

  it("an oversized body is refused before verification", async () => {
    const big = JSON.stringify({ event_type: "form.viewed", timestamp: "t", data: { id: 1, pad: "x".repeat(MAX_WEBHOOK_BYTES) } });
    expect((await handleWebhook(req(big), deps({}, c))).status).toBe(413);
    expect(c.db).toEqual([]);
  });

  it("a signed but malformed body is 400 with nothing written", async () => {
    expect((await handleWebhook(req(JSON.stringify({ hello: "world" })), deps({}, c))).status).toBe(400);
    expect(c.db).toEqual([]);
  });

  it.each(["done", "ignored"])("a duplicate delivery of a %s event is 200 and is not processed again", async (state) => {
    expect((await handleWebhook(req(formCompleted()), deps({ existing: state }, c))).status).toBe(200);
    expect(c.applied).toEqual([]);
  });

  it("a previously failed event is processed again (reprocessing is safe: compare-and-set)", async () => {
    expect((await handleWebhook(req(formCompleted()), deps({ existing: "failed" }, c))).status).toBe(200);
    expect(c.applied).toEqual([REQ_ID]);
  });

  it("a submission Toolbox did not create (shared account) is recorded as ignored, 200", async () => {
    const res = await handleWebhook(req(formCompleted({ external_id: null })), deps({ find: "none" }, c));
    expect(res.status).toBe(200);
    expect(c.db).toContain("ignored:-");
    expect(c.applied).toEqual([]);
  });

  it("a submission event (no external id) is mapped by envelope id", async () => {
    const body = JSON.stringify({ event_type: "submission.completed", timestamp: "2026-12-04T09:59:59Z", data: { id: 123 } });
    expect((await handleWebhook(req(body), deps({ find: "envelope" }, c))).status).toBe(200);
    expect(c.db).toContain("byEnvelope:123");
    expect(c.applied).toEqual([REQ_ID]);
  });

  it("a non-UUID external id is never used for a lookup", async () => {
    await handleWebhook(req(formCompleted({ external_id: "x' or 1=1" })), deps({ find: "envelope" }, c));
    expect(c.db.some((d) => d.startsWith("byExternal:"))).toBe(false);
  });

  it("a transient failure is 503 with the event left failed (the provider retries); unexpected errors too", async () => {
    expect((await handleWebhook(req(formCompleted()), deps({ outcome: { result: "retry", reason: "cin7_read_failed" } }, c))).status).toBe(503);
    expect(c.db).toContain("failed:cin7_read_failed");
    const c2: Calls = { db: [], applied: [], logs: [] };
    expect((await handleWebhook(req(formCompleted()), deps({ applyThrows: true }, c2))).status).toBe(503);
    expect(c2.db.at(-1)).toMatch(/^failed:/);
  });

  it("concurrent duplicate delivery: the one that loses the compare-and-set is NOT marked done (503, provider retries)", async () => {
    const winner: Calls = { db: [], applied: [], logs: [] };
    const loser: Calls = { db: [], applied: [], logs: [] };
    const [a, b] = await Promise.all([
      handleWebhook(req(formCompleted()), deps({ outcome: { result: "transitioned", from: "sent", to: "completed_pending_recheck" } }, winner)),
      handleWebhook(req(formCompleted()), deps({ outcome: { result: "retry", reason: "lost_race" } }, loser)),
    ]);
    expect([a.status, b.status]).toEqual([200, 503]);
    expect(loser.db.at(-1)).toBe("failed:lost_race");
    expect(loser.db.some((d) => d.startsWith("done:"))).toBe(false);
  });

  it("logs never contain the body, signature or personal data", async () => {
    await handleWebhook(req(formCompleted({ email: "signer@example.com" })), deps({}, c));
    await handleWebhook(req(formCompleted(), { secret: "whsec_other" }), deps({}, c));
    const all = c.logs.join("\n");
    expect(all).not.toMatch(/signer@example\.com|whsec_|form\.completed\|/);
  });
});
