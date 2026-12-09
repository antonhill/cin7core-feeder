import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeDb } from "@/lib/projects/__tests__/fake-db";
import { seedGoldenCatalogue } from "@/newquip/grower/__tests__/golden-catalogue";
import { POC_SIX_STAGE_SCHEDULE, NEWQUIP_STANDARD_SCHEDULE } from "@/newquip/quote/billing-schedule";
import { createQuote, createProjectFromAcceptedQuote, estimatorSignOff, loadQuote, managerApprove, saveDraft, sendToEstimator } from "../quote-store";
import { evaluateDraft } from "@/newquip/grower/evaluate";
import { readyDraft } from "@/newquip/grower/__tests__/golden";
import { testPriceSource } from "@/newquip/grower/__tests__/test-snapshot";
import { rolesFor } from "@/newquip/quote/roles";
import { buildCustomerSnapshot, withChosenContact } from "../customer-snapshot";
import { appendSnapshot } from "../customer-store";
import { issueQuotationDocument, saveProfile, type DocumentDeps } from "../document-store";
import { approveForTest } from "./approve-for-test";
import { extendValidity } from "../governance";
import { renderCustomerPdf } from "../customer-pdf";
import { sendQuotationToCustomer } from "../send-store";
import { listLinks, newToken, parseToken, revokeActiveLinks, MAX_LINK_ATTEMPTS } from "../response-links";
import { loadPublicQuotation, readTokenDocument, submitPublicResponse, type PublicSubmit } from "@/lib/newquip-portal/store";
import { storePdfCopy, backfillDocumentPdfCopies } from "../document-pdf-copy";
import { portalDbMode, rpcSource, serviceSource } from "@/lib/newquip-portal/source";
import { portalAccess } from "@/lib/newquip-portal/entry";
import { recordStaffResponse } from "../response-record";
import { countsAsAcceptance, listReviews, reviewResponse } from "../acceptance";
import { internalTokenSet } from "../customer-document";
import { allow, resetRateLimits } from "@/lib/newquip-portal/rate-limit";
import { sendEmail } from "@/lib/email/resend";
import { commercialStatus, listResponses, recordCustomerResponse, requireAcceptance, type ResponseInput } from "../acceptance";
import { listDocuments } from "../document-store";
import { listSends } from "../send-store";

vi.mock("server-only", () => ({}));
// the real Supabase client needs a WebSocket that older Node versions lack; these tests never talk to a database
vi.mock("@supabase/supabase-js", () => ({ createClient: () => ({ rpc: async () => ({ data: null, error: null }), from: () => ({}) }) }));
vi.mock("@/lib/email/resend", () => ({ sendEmail: vi.fn(async () => ({ ok: true, messageId: "msg-n" })), emailConfigStatus: () => ({ configured: true, missing: [], senderDomain: "x.test" }) }));

const ORG = "org-newquip"; const rep = rolesFor("member"); const mgr = rolesFor("admin"); const ctx = { priceSource: testPriceSource(), withholdCost: true };
const PROFILE = { brandName: "TestBrand", legalName: "Fixture Company (Pty) Ltd", registrationNumber: "2012/123456/07", vatNumber: "4123456789", addressLines: ["1 Test Street", "Testville 0001"], phone: "000", email: "sales@testbrand.example", website: "", validityDays: 30, paymentTerms: "Fictitious fixture: 40% deposit, 55% on delivery, 5% on completion.", deliveryInstallationConditions: "Fictitious fixture: delivery to the site gate; installation on a cleared site.", termsAndConditions: "Fictitious fixture: terms and conditions for automated tests only.", acceptanceInstructions: "Fictitious fixture: reply to the sender to accept this quotation." };
const TODAY = "2026-10-29";
// The clock stays inside the issued documents' validity; only Date is faked.
beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"], now: new Date(`${TODAY}T08:00:00Z`) }); });
afterEach(() => { vi.useRealTimers(); });
const PREVIEW = { VERCEL_ENV: "preview", NEXT_PUBLIC_SITE_URL: "https://internal.newquip.example", NEWQUIP_PUBLIC_PORTAL_URL: "https://preview.newquip.example", NEWQUIP_INTERNAL_APP_URL: "https://internal.newquip.example" };

async function world(opts: { gated: boolean; portal?: boolean }) {
  const db = new FakeDb();
  seedGoldenCatalogue(db as never, ORG); db.deliveryApplied = true; db.portalApplied = opts.portal ?? true; db.approvalsApplied = true; db.notificationStatuses = ["PENDING", "SENT", "FAILED", "ABANDONED", "SUPPRESSED"];
  const files = new Map<string, Uint8Array>();
  const deps: DocumentDeps = { today: () => TODAY, render: renderCustomerPdf, storage: { upload: async (p, b) => { files.set(p, b); }, download: async (p) => files.get(p)!, remove: async (p) => { files.delete(p); } } };
  const draft = readyDraft(); draft.customerName = "Boerdery (Pty) Ltd"; draft.siteName = "Paarl";
  const { id } = await createQuote(db as never, ORG, "rep@nq");
  (db.rows("newquip_quotes")[0] as Record<string, unknown>).requires_customer_acceptance = opts.gated; // the database default after 0115 for new rows
  await saveDraft(db as never, ORG, rep, id, draft);
  const snap = withChosenContact(buildCustomerSnapshot({ ID: "cin7-cust-42", Name: "Boerdery (Pty) Ltd", Currency: "ZAR", Addresses: [{ Type: "Billing", Line1: "PO Box 1", DefaultForType: true }], Contacts: [{ Name: "Piet", Email: "piet@boerdery.example" }] }, "t"), { source: "CIN7_CONTACT", contactIndex: 0 });
  await appendSnapshot(db as never, ORG, id, snap, { email: "rep@nq" }, "test");
  await saveProfile(db as never, ORG, PROFILE, "m@nq");
  const total = Math.round(evaluateDraft(draft, ctx).budget!.totals.subtotalExTax * 100);
  await sendToEstimator(db as never, ORG, rep, "rep@nq", id, ctx, { confirmedAmountCents: total, confirmedBy: "Farmer Joe" });
  await estimatorSignOff(db as never, ORG, rep, "est@nq", id, ctx);
  await managerApprove(db as never, ORG, mgr, "manager@nq", id, ctx);
  await approveForTest(db, ORG, id);
  return { db, deps, id, files, total };
}
const issue = (w: Awaited<ReturnType<typeof world>>) => issueQuotationDocument(w.db as never, ORG, w.id, { email: "mgr@nq" }, NEWQUIP_STANDARD_SCHEDULE, w.deps);
const project = (w: Awaited<ReturnType<typeof world>>) => createProjectFromAcceptedQuote(w.db as never, ORG, "m@nq", w.id, POC_SIX_STAGE_SCHEDULE);
const err = async (p: Promise<unknown>) => { try { await p; } catch (e) { return (e as Error).message; } return undefined; };


const IP = "203.0.113.7";
type W = Awaited<ReturnType<typeof world>>;
/** Sends the issued quotation to an allowlisted Spark mailbox as `repEmail`, capturing the email; returns the three emailed response tokens (read from the URL FRAGMENT). */
async function sendWithLinks(w: W, docId: string, over: { repEmail?: string; to?: string[]; key?: string } = {}) {
  const captured: string[] = [];
  const fn = vi.fn(async (i: { text: string }) => { captured.push(i.text); return { ok: true, messageId: "m-" + captured.length }; });
  const r = await sendQuotationToCustomer(w.db as never, ORG, w.id, { email: over.repEmail ?? "rep@sparkconsulting.co.za" }, { documentId: docId, to: over.to ?? ["anton@sparkconsulting.co.za"], message: "", idempotencyKey: over.key ?? "key-send-portal-1" }, w.deps, PREVIEW, fn as never);
  const text = captured.join("\n");
  const tokens = [...text.matchAll(/#t=([A-Za-z0-9_.-]+)&a=(accept|decline|changes)/g)].map((m) => ({ token: m[1], action: m[2] }));
  return { send: r.send, text, tokens, token: tokens[0]?.token ?? "" };
}
const accept = (token: string, over: Partial<PublicSubmit> = {}): PublicSubmit => ({ token, action: "ACCEPTED", fullName: "Piet Pompies", company: "Boerdery (Pty) Ltd", email: "piet@boerdery.example", authorityConfirmed: true, revisionConfirmed: true, revision: 1, reason: "", ...over });
const submit = (w: W, input: PublicSubmit, now = new Date()) => submitPublicResponse(w.db as never, input, { ip: IP, env: PREVIEW, now, baseEnv: PREVIEW });
async function ready(opts: { portal?: boolean } = {}) {
  const w = await world({ gated: true, portal: opts.portal });
  const { document: doc } = await issue(w);
  w.db.rows("approval_requests").push({ id: "req-1", org_id: ORG, doc_type: "QUOTE", doc_id: w.id, revision: 1, status: "APPROVED", prepared_by_email: "est@nq", originator_email: "rep@nq" });
  return { w, doc };
}
const notes = (w: W, channel: string) => (w.db.rows("approval_notifications") as Array<Record<string, any>>).filter((n) => n.channel === channel); // eslint-disable-line @typescript-eslint/no-explicit-any

beforeEach(() => { vi.stubEnv("VERCEL_ENV", "preview"); vi.mocked(sendEmail).mockClear(); resetRateLimits(); });

// ── a faithful in-memory stand-in for the three database functions of migration 0147 (the real ones are exercised against Postgres by supabase/tests/portal-scoped-access.sql) ──
function fakeRpc(db: FakeDb, env: string, files?: Map<string, Uint8Array>) {
  const calls: string[] = [];
  const rows = <T,>(t: string) => db.rows(t) as unknown as T[];
  const linkOf = (id: string, hash: string) => { const l = rows<Record<string, any>>("newquip_response_links").find((x) => x.id === id); return l && l.token_hash === hash ? l : null; }; // eslint-disable-line @typescript-eslint/no-explicit-any
  const client = {
    async rpc(name: string, a: Record<string, any>) { // eslint-disable-line @typescript-eslint/no-explicit-any
      calls.push(name);
      if (name === "portal_link_bundle") {
        const l = linkOf(a.p_link_id, a.p_secret_hash); if (!l) return { data: null, error: null };
        const { token_hash: _t, ...link } = l; void _t;
        const q = rows<Record<string, any>>("newquip_quotes").find((x) => x.org_id === l.org_id && x.id === l.quote_id); // eslint-disable-line @typescript-eslint/no-explicit-any
        const docs = rows<Record<string, any>>("newquip_quote_documents").filter((d) => d.org_id === l.org_id && d.quote_id === l.quote_id).sort((x, y) => y.version - x.version); // eslint-disable-line @typescript-eslint/no-explicit-any
        const pick = (o: Record<string, any>, ks: string[]) => Object.fromEntries(ks.map((k) => [k, o[k]])); // eslint-disable-line @typescript-eslint/no-explicit-any
        return { error: null, data: {
          link,
          quote: q ? pick(q, ["id", "state", "baseline_hash", "revision", "created_by_email", "handoff_by_email"]) : null,
          docs: docs.map((d) => pick(d, ["id", "org_id", "quote_id", "quote_ref", "revision", "baseline_hash", "content_hash", "storage_path", "content"])),
          responses: rows<Record<string, any>>("newquip_quote_responses").filter((r) => r.org_id === l.org_id && r.quote_id === l.quote_id).map((r) => pick(r, ["id", "document_id", "response", "origin", "link_id", "contact_source"])), // eslint-disable-line @typescript-eslint/no-explicit-any
          reviews: rows<Record<string, any>>("newquip_response_reviews").filter((r) => r.org_id === l.org_id && r.quote_id === l.quote_id).map((r) => pick(r, ["response_id", "decision"])), // eslint-disable-line @typescript-eslint/no-explicit-any
          evidence: rows<Record<string, any>>("newquip_response_evidence").filter((r) => r.org_id === l.org_id && r.quote_id === l.quote_id).map((r) => r.response_id), // eslint-disable-line @typescript-eslint/no-explicit-any
          profile: rows<Record<string, any>>("newquip_company_profiles").filter((p) => p.org_id === l.org_id).sort((x, y) => y.version - x.version)[0]?.profile ?? null, // eslint-disable-line @typescript-eslint/no-explicit-any
        } };
      }
      if (name === "portal_link_pdf") {
        const l = linkOf(a.p_link_id, a.p_secret_hash); if (!l || l.environment !== a.p_env || l.revoked_at) return { data: null, error: null };
        const d = rows<Record<string, any>>("newquip_quote_documents").find((x) => x.id === l.document_id); const bytes = d && files?.get(d.storage_path); // eslint-disable-line @typescript-eslint/no-explicit-any
        return { data: bytes ? { b64: Buffer.from(bytes).toString("base64"), sha256: d!.content_hash } : null, error: null };
      }
      if (name === "portal_note_failed_attempt") { const l = linkOf(a.p_link_id, a.p_secret_hash); if (l) l.attempts += 1; return { data: null, error: null }; }
      if (name === "portal_record_response") {
        const l = linkOf(a.p_link_id, a.p_secret_hash);
        if (!l || l.environment !== a.p_env || l.revoked_at || l.attempts >= 25 || !l.allowed_actions.includes(a.p_response.response) || a.p_response.document_id !== l.document_id) return { data: null, error: { message: "portal: invalid link", code: "P0001" } };
        if (rows<Record<string, any>>("newquip_quote_responses").some((r) => r.link_id === l.id)) return { data: null, error: { message: "duplicate key value violates unique constraint", code: "23505" } }; // eslint-disable-line @typescript-eslint/no-explicit-any
        const row = { ...a.p_response, org_id: l.org_id, quote_id: l.quote_id, origin: "CUSTOMER_LINK", link_id: l.id, contact_source: "CUSTOMER_PROVIDED", created_at: new Date().toISOString() };
        rows("newquip_quote_responses").push(row as never);
        rows("activity_log").push({ org_id: l.org_id, actor_email: `Customer response link (${String(row.contact_email)})`, action: `newquip.customer_link_${String(row.response).toLowerCase()}` } as never);
        const q2 = rows<Record<string, any>>("newquip_quotes").find((x) => x.id === l.quote_id); // eslint-disable-line @typescript-eslint/no-explicit-any
        const staff = [...new Set([l.created_by_email, q2?.handoff_by_email, q2?.created_by_email].filter(Boolean).map((e: string) => e.toLowerCase()))];
        if (["ACCEPTED_PENDING", "DECLINED", "CHANGES_REQUESTED"].includes(a.p_notification?.event)) for (const rec of staff) for (const channel of ["IN_APP", "EMAIL"]) rows("approval_notifications").push({ id: `n-${rec}-${channel}`, org_id: l.org_id, quote_id: l.quote_id, kind: `CUSTOMER_${a.p_notification.event}`, recipient_email: rec, channel, subject: a.p_notification.subject, body: a.p_notification.body, dedupe_key: `${a.p_notification.event}:${rec}:${channel}:${row.id}`, status: channel === "IN_APP" ? "SENT" : "PENDING", attempts: 0, origin_env: l.environment } as never);
        return { data: row, error: null };
      }
      return { data: null, error: { message: `unknown function ${name}` } };
    },
  };
  void env;
  return { client, calls };
}
const viaRpc = (w: W) => { const f = fakeRpc(w.db, "preview", w.files); return { ...f, src: rpcSource(f.client as never) }; };
const DENIED = new Proxy({}, { get() { throw new Error("service client used in rpc mode"); } }) as never;

describe("the portal through the scoped database functions (NEWQUIP_PORTAL_DB_MODE=rpc)", () => {
  it("shows the quotation for a valid token and nothing for a wrong secret, with no table access at all", async () => {
    const { w, doc } = await ready(); const s = await sendWithLinks(w, doc.id); const { src, calls } = viaRpc(w);
    const ok = await loadPublicQuotation(DENIED, s.token, PREVIEW, new Date(), src);
    expect(ok).toMatchObject({ ok: true, data: { quoteRef: doc.quote_ref, revision: 1, customerName: "Boerdery (Pty) Ltd" } });
    const t = parseToken(s.token)!; const wrong = `${t.id}.${"x".repeat(t.secret.length)}`;
    expect(await loadPublicQuotation(DENIED, wrong, PREVIEW, new Date(), src)).toMatchObject({ ok: false, reason: "INVALID" });
    expect(await loadPublicQuotation(DENIED, "garbage", PREVIEW, new Date(), src)).toMatchObject({ ok: false, reason: "INVALID" });
    expect(new Set(calls)).toEqual(new Set(["portal_link_bundle"]));
  });
  it("records an acceptance exactly as the service path does: pending verification, audit entry, tagged notifications, one response per link", async () => {
    const { w, doc } = await ready(); const s = await sendWithLinks(w, doc.id); const { src, calls } = viaRpc(w);
    const r = await submitPublicResponse(DENIED, accept(s.token), { ip: IP, env: PREVIEW, now: new Date(), baseEnv: PREVIEW, src });
    expect(r).toMatchObject({ ok: true, data: { action: "ACCEPTED", quoteRef: doc.quote_ref, revision: 1 } });
    const resp = (await listResponses(w.db as never, ORG, w.id))[0];
    expect(resp).toMatchObject({ origin: "CUSTOMER_LINK", response: "ACCEPTED", contact_email: "piet@boerdery.example", contact_source: "CUSTOMER_PROVIDED", authority_confirmed: true, document_hash: doc.content_hash });
    expect(resp.origin_hint).toMatch(/^[0-9a-f]{12}$/); expect(JSON.stringify(resp)).not.toContain(IP);
    expect(w.db.rows("activity_log").some((a) => (a as Record<string, unknown>).action === "newquip.customer_link_accepted")).toBe(true);
    expect(notes(w, "IN_APP").length).toBeGreaterThan(0); expect(notes(w, "EMAIL").every((n) => n.origin_env === "development" || n.origin_env === "preview")).toBe(true);
    expect(await submitPublicResponse(DENIED, accept(s.token), { ip: IP, env: PREVIEW, now: new Date(), baseEnv: PREVIEW, src })).toMatchObject({ ok: false });
    expect(new Set(calls)).toEqual(new Set(["portal_link_bundle", "portal_record_response"]));
  });
  it("invalid input counts against the holder's link only, and a link locks after its allowance, exactly as before", async () => {
    const { w, doc } = await ready(); const s = await sendWithLinks(w, doc.id); const { src, calls } = viaRpc(w);
    const bad = await submitPublicResponse(DENIED, accept(s.token, { fullName: "" }), { ip: IP, env: PREVIEW, now: new Date(), baseEnv: PREVIEW, src });
    expect(bad).toMatchObject({ ok: false, reason: "INVALID_INPUT" });
    expect((await listLinks(w.db as never, ORG, w.id))[0].attempts).toBe(1);
    expect(calls).toContain("portal_note_failed_attempt");
    expect((await listResponses(w.db as never, ORG, w.id))).toHaveLength(0);
  });
  it("a link from another environment, or a revoked one, is refused", async () => {
    const { w, doc } = await ready(); const s = await sendWithLinks(w, doc.id); const { src } = viaRpc(w);
    expect(await loadPublicQuotation(DENIED, s.token, { VERCEL_ENV: "production" }, new Date(), src)).toMatchObject({ ok: false, reason: "INVALID" });
    await revokeActiveLinks(w.db as never, ORG, w.id, "test", "m@nq");
    expect(await loadPublicQuotation(DENIED, s.token, PREVIEW, new Date(), src)).toMatchObject({ ok: false, reason: "REVOKED" });
  });
  it("a database failure is UNAVAILABLE, never an invalid link", async () => {
    const { w, doc } = await ready(); const s = await sendWithLinks(w, doc.id);
    const broken = rpcSource({ rpc: async () => ({ data: null, error: { message: "JWT expired", code: "PGRST301" } }) } as never);
    expect(await loadPublicQuotation(DENIED, s.token, PREVIEW, new Date(), broken)).toMatchObject({ ok: false, reason: "UNAVAILABLE" });
  });
});

describe("the PDF through the database copy (no Storage credential)", () => {
  it("serves exactly the bound document's bytes, verified against the issued hash, with no service client", async () => {
    const { w, doc } = await ready(); const s = await sendWithLinks(w, doc.id); const { src, calls } = viaRpc(w);
    const r = await readTokenDocument(DENIED, s.token, PREVIEW, src);
    expect(r.ok).toBe(true); if (r.ok) { expect(Buffer.from(r.bytes).equals(Buffer.from(w.files.get(doc.storage_path)!))).toBe(true); expect(r.fileName).toBe(`${doc.quote_ref}-r${doc.revision}.pdf`); }
    expect(calls).toContain("portal_link_pdf");
  });
  it("refuses a wrong secret, a revoked link, a document with no copy, and a tampered copy", async () => {
    const { w, doc } = await ready(); const s = await sendWithLinks(w, doc.id); const { src } = viaRpc(w);
    const t = parseToken(s.token)!;
    expect(await readTokenDocument(DENIED, `${t.id}.${"x".repeat(t.secret.length)}`, PREVIEW, src)).toEqual({ ok: false });
    const tampered = new Map(w.files); tampered.set(doc.storage_path, new Uint8Array([1, 2, 3]));
    const f2 = fakeRpc(w.db, "preview", tampered);
    expect(await readTokenDocument(DENIED, s.token, PREVIEW, rpcSource(f2.client as never))).toEqual({ ok: false });
    const f3 = fakeRpc(w.db, "preview", new Map());
    expect(await readTokenDocument(DENIED, s.token, PREVIEW, rpcSource(f3.client as never))).toEqual({ ok: false });
    await revokeActiveLinks(w.db as never, ORG, w.id, "test", "m@nq");
    expect(await readTokenDocument(DENIED, s.token, PREVIEW, src)).toEqual({ ok: false });
  });
  it("the default (service) source still reads Storage", async () => {
    const { w, doc } = await ready(); const s = await sendWithLinks(w, doc.id);
    const db = { ...w.db, storage: { from: () => ({ download: async (p: string) => ({ data: { arrayBuffer: async () => w.files.get(p)!.buffer.slice(0) }, error: null }) }) } } as never;
    const svc = serviceSource(Object.assign(Object.create(Object.getPrototypeOf(w.db)), w.db, { storage: (db as { storage: unknown }).storage }) as never, async () => ({ ok: false, reason: "UNAVAILABLE" }));
    const bytes = await svc.readPdf({ id: "x", environment: "preview" } as never, "h", { id: doc.id, storage_path: doc.storage_path });
    expect(bytes && Buffer.from(bytes).equals(Buffer.from(w.files.get(doc.storage_path)!))).toBe(true);
  });
});

describe("document PDF copies (migration 0148)", () => {
  it("stores once, reports an existing copy, and tells the caller when the table is not there yet", async () => {
    const db = new FakeDb();
    expect(await storePdfCopy(db as never, ORG, "d1", new Uint8Array([1, 2, 3]))).toBe("stored");
    expect(db.rows("newquip_quote_document_pdfs")[0]).toMatchObject({ document_id: "d1", org_id: ORG, pdf: "\\x010203" });
    const broken = { from: () => ({ insert: async () => ({ error: { message: 'relation "newquip_quote_document_pdfs" does not exist' } }) }) } as never;
    expect(await storePdfCopy(broken, ORG, "d1", new Uint8Array([1]))).toBe("unavailable");
  });
  it("the backfill copies only documents without a copy and refuses a file that does not match its issued hash", async () => {
    const db = new FakeDb(); db.deliveryApplied = true; db.portalApplied = true; const good = new Uint8Array([9, 9, 9]); const h = (await import("node:crypto")).createHash("sha256").update(good).digest("hex");
    db.rows("newquip_quote_documents").push({ id: "d1", org_id: ORG, storage_path: "p1", content_hash: h } as never, { id: "d2", org_id: ORG, storage_path: "p2", content_hash: h } as never, { id: "d3", org_id: ORG, storage_path: "p3", content_hash: "0".repeat(64) } as never);
    db.rows("newquip_quote_document_pdfs").push({ document_id: "d1", org_id: ORG } as never);
    db.rows("newquip_response_links").push({ document_id: "d1", org_id: ORG } as never, { document_id: "d2", org_id: ORG } as never, { document_id: "d3", org_id: ORG } as never);
    const r = await backfillDocumentPdfCopies(db as never, ORG, async () => good);
    expect(r).toEqual({ copied: 1, already: 1, mismatched: ["d3"], failed: [], skippedUnlinked: 0, dryRun: false });
  });
  it("a dry run verifies every file but writes nothing, and unlinked documents are left alone", async () => {
    const db = new FakeDb(); db.deliveryApplied = true; db.portalApplied = true; const good = new Uint8Array([4, 2]); const h = (await import("node:crypto")).createHash("sha256").update(good).digest("hex");
    db.rows("newquip_quote_documents").push({ id: "d1", org_id: ORG, storage_path: "p1", content_hash: h } as never, { id: "d2", org_id: ORG, storage_path: "p2", content_hash: h } as never, { id: "d9", org_id: ORG, storage_path: "p9", content_hash: "bad" } as never);
    db.rows("newquip_response_links").push({ document_id: "d1", org_id: ORG } as never, { document_id: "d9", org_id: ORG } as never);
    const dry = await backfillDocumentPdfCopies(db as never, ORG, async () => good, { dryRun: true });
    expect(dry).toEqual({ copied: 1, already: 0, mismatched: ["d9"], failed: [], skippedUnlinked: 1, dryRun: true });
    expect(db.rows("newquip_quote_document_pdfs")).toHaveLength(0);
    const real = await backfillDocumentPdfCopies(db as never, ORG, async () => good);
    expect(real.copied).toBe(1); expect(db.rows("newquip_quote_document_pdfs")).toHaveLength(1);
  });
});

describe("portal entry selection", () => {
  it("defaults to the service path, and rpc only for exactly 'rpc'", () => {
    for (const v of [undefined, "", "RPC", "rpc ", "true", "service"]) expect(portalDbMode({ NEWQUIP_PORTAL_DB_MODE: v })).toBe("service");
    expect(portalDbMode({ NEWQUIP_PORTAL_DB_MODE: "rpc" })).toBe("rpc");
  });
  it("in rpc mode NO portal operation, the PDF route included, can create or use the service client", () => {
    const env = { NEWQUIP_PORTAL_DB_MODE: "rpc", SUPABASE_URL: "https://aaaaaaaaaaaaaaaaaaaa.supabase.co", NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon", SUPABASE_SERVICE_ROLE_KEY: "svc" };
    vi.stubEnv("SUPABASE_URL", env.SUPABASE_URL); vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "svc");   // createServiceRoleClient reads the process environment
    const a = portalAccess({}, env);
    expect(a.src?.mode).toBe("rpc");
    expect(() => (a.db as unknown as { from: unknown }).from).toThrow(/not available/);
    expect(() => (portalAccess({ needsStorage: true }, env).db as unknown as { storage: unknown }).storage).toThrow(/not available/);
    expect(portalAccess({}, { SUPABASE_URL: env.SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY: "svc" }).src).toBeUndefined();
  });
});
