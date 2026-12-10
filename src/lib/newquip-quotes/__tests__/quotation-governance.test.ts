// Validity enforcement and commercial approval across the real customer-document paths (tests the stores against the in-memory database).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeDb } from "@/lib/projects/__tests__/fake-db";
import { evaluateDraft } from "@/newquip/grower/evaluate";
import { readyDraft } from "@/newquip/grower/__tests__/golden";
import { testPriceSource } from "@/newquip/grower/__tests__/test-snapshot";
import { GOLDEN_LIBRARY } from "@/newquip/grower/__tests__/golden-catalogue";
import { buildAcceptedBaseline } from "@/newquip/quote/baseline";
import { NEWQUIP_STANDARD_SCHEDULE } from "@/newquip/quote/billing-schedule";
import { buildCustomerSnapshot, withChosenContact } from "../customer-snapshot";
import { defaultDeps, issueQuotationDocument, latestGovernance, latestProfile, saveProfile, type DocumentDeps } from "../document-store";
import { approveReadiness, extendValidity, readinessFor } from "../governance";
import { renderCustomerPdf } from "../customer-pdf";
import { sendQuotationToCustomer } from "../send-store";
import { recordCustomerResponse, requireAcceptance, reviewResponse } from "../acceptance";
import { loadQuote } from "../quote-store";
import { approveForTest } from "./approve-for-test";

const ORG = "org-a";
const PROFILE = { brandName: "Fictional Feed", legalName: "Fictional Feed (Pty) Ltd", registrationNumber: "2099/000123/07", vatNumber: "4999000123", addressLines: ["12 Imaginary Road", "Exampleton"], phone: "+27 11 555 0199", email: "q@fictional.co.za", website: "", validityDays: 30,
  paymentTerms: "Invoices are payable within 7 days of the invoice date.", deliveryInstallationConditions: "Delivery is to the site address stated on the quotation.", termsAndConditions: "Standard terms apply to every quotation issued.", acceptanceInstructions: "Sign and return the acceptance page to accept." };
const approvals = { customerConfirmedAt: "t", customerConfirmedCents: 1, customerConfirmedBy: "r", handoffBy: "r", estimatorSignoffBy: "e", estimatorSignoffAt: "t", managerApprovedBy: "m", managerApprovedAt: "t" };
const who = { email: "mgr@x", ownerEmail: null };

async function world() {
  const db = new FakeDb(); db.deliveryApplied = true; db.portalApplied = true;
  const draft = readyDraft(); draft.customerName = "Boerdery (Pty) Ltd";
  const { baseline, hash } = buildAcceptedBaseline({ mappingLibrary: GOLDEN_LIBRARY as never, quoteRef: "NQ-Q-0009", revision: 1, draft, evaluation: evaluateDraft(draft, { priceSource: testPriceSource(), withholdCost: false }), approvals });
  db.rows("newquip_quotes").push({ id: "q1", org_id: ORG, quote_ref: "NQ-Q-0009", revision: 1, state: "MANAGER_APPROVED_FINAL", accepted_baseline: baseline, baseline_hash: hash, draft: {}, requires_customer_acceptance: true });
  const files = new Map<string, Uint8Array>();
  const deps: DocumentDeps = { today: () => new Date().toISOString().slice(0, 10), render: renderCustomerPdf, storage: { upload: async (p, b) => { files.set(p, b); }, download: async (p) => files.get(p)!, remove: async (p) => { files.delete(p); } } };
  const snap = withChosenContact(buildCustomerSnapshot({ ID: "c1", Name: "Boerdery (Pty) Ltd", Currency: "ZAR", Addresses: [{ Type: "Billing", Line1: "PO Box 1", DefaultForType: true }], Contacts: [{ Name: "Piet", Email: "piet@boerdery.example" }] }, "t"), { source: "CIN7_CONTACT", contactIndex: 0 });
  db.rows("newquip_quote_customers").push({ id: "s1", org_id: ORG, quote_id: "q1", seq: 1, cin7_customer_id: "c1", snapshot: snap, snapshot_hash: "h", captured_by_email: "rep@x" });
  await saveProfile(db as never, ORG, PROFILE, "m@x");
  return { db, deps };
}
type W = Awaited<ReturnType<typeof world>>;
const issue = (w: W, opts: { uatTest?: boolean } = {}) => issueQuotationDocument(w.db as never, ORG, "q1", who, NEWQUIP_STANDARD_SCHEDULE, w.deps, undefined, opts);
const send = (w: W, documentId: string, fn = vi.fn(async () => ({ ok: true, messageId: "m1" }))) => sendQuotationToCustomer(w.db as never, ORG, "q1", who, { documentId, to: ["rep@sparkconsulting.co.za"], message: "", idempotencyKey: `key-${Math.random()}-send` }, w.deps, { VERCEL_ENV: "preview" }, fn as never);
const respond = (w: W, documentId: string, respondedOn: string) => recordCustomerResponse(w.db as never, ORG, "q1", who, { documentId, response: "ACCEPTED", contactName: "Piet", respondedOn, evidenceRef: `email ${respondedOn}`, evidenceCount: 1 }, new Date().toISOString().slice(0, 10));
const at = (iso: string) => vi.setSystemTime(new Date(iso));

beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); at("2026-10-01T08:00:00Z"); });
afterEach(() => { vi.useRealTimers(); });

describe("commercial approval on the document paths", () => {
  it("an unapproved real document is refused with what a Manager must do; a testOnly document is not", async () => {
    const w = await world();
    await expect(issue(w)).rejects.toThrow(/not commercially approved.*Company details.*Manager/);
    expect((await issue(w, { uatTest: true })).document.content.testOnly).toBe(true);
  });
  it("approval is recorded with who, when and what; changing a value blocks again", async () => {
    const w = await world();
    const view = await readinessFor(w.db as never, ORG, "q1", {});
    await approveReadiness(w.db as never, ORG, "q1", who, view.items.filter((i) => i.status === "provisional").map((i) => ({ key: i.key, values: i.values })), {});
    const stored = (await latestGovernance(w.db as never, ORG)).approvals;
    expect(stored.every((a) => a.by === "mgr@x" && !!a.at && a.values.length > 0)).toBe(true);
    const { document } = await issue(w);
    expect(Object.keys((await latestProfile(w.db as never, ORG))!.profile)).not.toContain("commercialApprovals");
    await saveProfile(w.db as never, ORG, { ...PROFILE, paymentTerms: "Invoices are payable within 60 days of the invoice date." }, "m@x");
    expect((await latestGovernance(w.db as never, ORG)).approvals).toHaveLength(stored.length); // carried forward
    await expect(issue(w)).rejects.toThrow(/Company details/);
    expect((await send(w, document.id)).send.status).toBe("ACCEPTED"); // the issued document's own printed values are still the approved ones
  });
  it("a stale approval request (values changed since they were shown) is refused", async () => {
    const w = await world();
    await expect(approveReadiness(w.db as never, ORG, "q1", who, [{ key: "company", values: ["something-else"] }], {})).rejects.toThrow(/changed/);
    expect((await latestGovernance(w.db as never, ORG)).approvals).toHaveLength(0);
  });
  it("re-checking an unchanged document does not mint a version because a governance record was added", async () => {
    const w = await world(); await approveForTest(w.db, ORG, "q1");
    const first = await issue(w); await approveForTest(w.db, ORG, "q1", true);
    expect(await issue(w)).toMatchObject({ created: false, document: { id: first.document.id } });
  });
});

describe("quotation validity", () => {
  async function issued() { const w = await world(); await approveForTest(w.db, ORG, "q1"); const { document } = await issue(w); return { ...w, document }; }
  it("valid through the printed date in Johannesburg, expired from 00:00 SAST the next day", async () => {
    const w = await issued(); expect(w.document.content.quote.validUntil).toBe("2026-10-31");
    at("2026-10-31T21:59:00Z"); expect((await send(w, w.document.id)).send.status).toBe("ACCEPTED");
    at("2026-10-31T22:00:00Z");
    const fn = vi.fn(async () => ({ ok: true, messageId: "x" }));
    await expect(send(w, w.document.id, fn)).rejects.toThrow(/expired on 2026-10-31.*Manager/);
    expect(fn).not.toHaveBeenCalled();
  });
  it("an acceptance dated after expiry is refused; one dated before expiry may still be recorded", async () => {
    const w = await issued(); at("2026-11-05T08:00:00Z");
    await expect(respond(w, w.document.id, "2026-11-01")).rejects.toThrow(/expired on 2026-10-31/);
    expect((await respond(w, w.document.id, "2026-10-31")).created).toBe(true);
  });
  it("re-issue never re-dates an expired quotation, even when inputs changed", async () => {
    const w = await issued(); at("2026-11-05T08:00:00Z");
    await expect(issue(w)).rejects.toThrow(/expired/);
    await saveProfile(w.db as never, ORG, { ...PROFILE, phone: "+27 11 555 0100" }, "m@x");
    await approveForTest(w.db, ORG, "q1");
    await expect(issue(w)).rejects.toThrow(/expired/);
    expect(w.db.rows("newquip_quote_documents")).toHaveLength(1);
  });
  it("a Manager extension is the only exception: recorded, bounded, and the issued document is unchanged", async () => {
    const w = await issued(); at("2026-11-05T08:00:00Z");
    const before = JSON.stringify(w.db.rows("newquip_quote_documents"));
    const ext = (until: string, reason = "Customer asked for more time") => extendValidity(w.db as never, ORG, "q1", who, { until, reason });
    await expect(ext("2026-11-04")).rejects.toThrow(/today or later/);
    await expect(ext("2026-11-31")).rejects.toThrow(/real date/);
    await expect(ext("2026-11-20", "no")).rejects.toThrow(/reason/);
    const r = await ext("2026-11-20");
    expect(r).toMatchObject({ documentId: w.document.id, until: "2026-11-20", previousUntil: "2026-10-31", by: "mgr@x" });
    expect(r.at).toBe("2026-11-05T08:00:00.000Z");
    expect(JSON.stringify(w.db.rows("newquip_quote_documents"))).toBe(before);
    expect((await send(w, w.document.id)).send.status).toBe("ACCEPTED");
    expect((await respond(w, w.document.id, "2026-11-05")).created).toBe(true);
    await expect(ext("2026-12-20")).rejects.toThrow(/accepted/);
  });
  it("an emailed acceptance given after expiry cannot be verified; one given before can", async () => {
    for (const [received, ok] of [["2026-10-31T10:00:00Z", true], ["2026-11-02T10:00:00Z", false]] as const) {
      at("2026-10-01T08:00:00Z"); const w = await issued();
      w.db.rows("newquip_quote_responses").push({ id: "r1", org_id: ORG, quote_id: "q1", document_id: w.document.id, response: "ACCEPTED", origin: "CUSTOMER_LINK", created_at: received });
      at("2026-11-10T08:00:00Z");
      const p = reviewResponse(w.db as never, ORG, "q1", who, { responseId: "r1", decision: "VERIFIED", note: "" });
      if (ok) await expect(p).resolves.toBeTruthy(); else await expect(p).rejects.toThrow(/after the quotation expired/);
    }
  });
});

describe("review findings", () => {
  async function issued() { const w = await world(); await approveForTest(w.db, ORG, "q1"); const { document } = await issue(w); return { ...w, document }; }
  const extend = (w: W) => extendValidity(w.db as never, ORG, "q1", who, { until: "2026-11-20", reason: "Customer asked for more time" });
  it("a rejected acceptance does not block an extension; a pending one does", async () => {
    const w = await issued();
    w.db.rows("newquip_quote_responses").push({ id: "r1", org_id: ORG, quote_id: "q1", document_id: w.document.id, response: "ACCEPTED", origin: "CUSTOMER_LINK", created_at: "2026-10-02T08:00:00Z" });
    at("2026-11-05T08:00:00Z");
    await expect(extend(w)).rejects.toThrow(/accepted/);
    w.db.rows("newquip_response_reviews").push({ id: "v1", org_id: ORG, quote_id: "q1", response_id: "r1", decision: "REJECTED" });
    await expect(extend(w)).resolves.toMatchObject({ until: "2026-11-20" });
  });
  it("a UAT test document issued after an expired real one does not unlock a fresh real document", async () => {
    const w = await issued(); at("2026-11-05T08:00:00Z");
    await issue(w, { uatTest: true });
    await expect(issue(w)).rejects.toThrow(/expired on 2026-10-31/);
  });
  it("the issue date is the Johannesburg date", async () => {
    const w = await world(); await approveForTest(w.db, ORG, "q1");
    at("2026-10-01T22:30:00Z");
    const deps = { ...w.deps, today: defaultDeps(w.db as never).today };
    const { document } = await issueQuotationDocument(w.db as never, ORG, "q1", who, NEWQUIP_STANDARD_SCHEDULE, deps);
    expect(document.content.quote.issuedOn).toBe("2026-10-02");
  });
});

describe("a UAT test PDF issued after an expired real one does not strand it", () => {
  it("the real document can still be extended, sent and accepted", async () => {
    const w = await world(); await approveForTest(w.db, ORG, "q1"); const { document } = await issue(w);
    at("2026-11-05T08:00:00Z");
    const test = (await issue(w, { uatTest: true })).document;
    expect(test.id).not.toBe(document.id);
    await expect(extendValidity(w.db as never, ORG, "q1", who, { until: "2026-11-20", reason: "Customer asked for more time" })).resolves.toMatchObject({ documentId: document.id });
    expect((await send(w, document.id)).send.status).toBe("ACCEPTED");
    expect((await respond(w, document.id, "2026-11-05")).created).toBe(true);
    const q = (await loadQuote(w.db as never, ORG, "q1"))!;
    expect((await requireAcceptance(w.db as never, ORG, q))!.document.id).toBe(document.id);
  });
});
