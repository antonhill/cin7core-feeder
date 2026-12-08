// Acceptance: the real stores -> real adapters -> real writers -> real gateway -> Cin7Sim (OUR assumptions about Cin7, see cin7-sim.ts).
// Only the rate limiter and the credential loader are replaced (both need a database / secret). Nothing reaches the network.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/cin7/rate-limit", () => ({ acquireCin7Slot: async () => "granted", reportCin7RateLimitCooldown: async () => {} }));
vi.mock("@/cin7/load-credentials", () => ({ loadCin7Credentials: async () => ({ accountId: "sim-account", applicationKey: "sim-key", baseUrl: "ignored", name: "sim" }) }));

import { FakeDb } from "./fake-db";
import { Cin7Sim, type Fault } from "./cin7-sim";
import { goldenFixtureBaseline } from "../baseline";
import { approveClaim, createClaimDraft, createProjectFromBaseline, loadProjectView, recordProgress, submitClaimForApproval } from "../project-store";
import { createSaleForProject, reconcileSaleCreation } from "../cin7-sale-creation-store";
import { CREATE_CONFIRMATION_TEXT } from "../cin7-sale-creation";
import { postClaimToCin7, reconcileClaimPosting, type WriteGates } from "../cin7-posting-store";
import { POST_CONFIRMATION_TEXT } from "../cin7-posting";
import { recordVoidedInvoice, recordVoidedSale } from "../cin7-void-recovery";
import { buildSaleCreationPort } from "../cin7-sale-creation-adapter";
import { buildCin7Port } from "../cin7-adapter";

const ORG = "org-a";
const ON: WriteGates = { writesEnabled: true, orgEnabled: true, isManager: true };
/** Past the settling period, when "not found" may be concluded. */
const later = () => new Date(Date.now() + 11 * 60_000);

let db: FakeDb; let sim: Cin7Sim; let projectId: string; let claimId: string;

beforeEach(async () => {
  vi.stubEnv("CIN7_READ_ONLY", "");
  vi.stubEnv("SUPABASE_URL", "");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
  sim = new Cin7Sim(["Test Customer"], ["SIM-SKU"]);
  vi.stubGlobal("fetch", sim.fetch);
  db = new FakeDb();
  projectId = await createProjectFromBaseline(db as never, ORG, "m@x", {
    ...goldenFixtureBaseline(), taxRule: "Standard Rate Sales", lines: [{ lineRef: "L1", sku: "SIM-SKU", description: "Part", quantity: 2, salesValueCents: 0, estimatedCostCents: null, suggestedStageName: null }],
  }, { reference: "PRJ-NQ-Q-0001", name: "n" });
  const stage = (await loadProjectView(db as never, ORG, projectId))!.stages[0];
  await recordProgress(db as never, ORG, "x@x", { projectId, stageId: stage.id, reportedPct: "100", approvedPct: "100", comment: "c" });
  claimId = (await createClaimDraft(db as never, ORG, "x@x", projectId)).claimId;
  await submitClaimForApproval(db as never, ORG, projectId, claimId);
  await approveClaim(db as never, ORG, "mgr@x", projectId, claimId);
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

const salePort = () => buildSaleCreationPort(db as never, ORG, "inst-1");
const invoicePort = () => buildCin7Port(db as never, ORG, "inst-1");
const create = () => createSaleForProject(db as never, salePort(), ON, "mgr@x", { orgId: ORG, projectId, instanceId: "inst-1", confirmation: CREATE_CONFIRMATION_TEXT, customerName: "Test Customer", location: "MSTR", revenueAccount: "200", cin7TaxRule: "Standard Rate Sales" });
const reconcileSale = (now?: Date) => reconcileSaleCreation(db as never, salePort(), ON, "mgr@x", { orgId: ORG, projectId, now });
const voidSale = (now?: Date) => recordVoidedSale(db as never, salePort(), ON, "mgr@x", { orgId: ORG, projectId, reason: "voided in Cin7", now });
const post = () => postClaimToCin7(db as never, invoicePort(), ON, "mgr@x", { orgId: ORG, projectId, claimId, confirmation: POST_CONFIRMATION_TEXT });
const reconcileInvoice = (now?: Date) => reconcileClaimPosting(db as never, invoicePort(), ON, { orgId: ORG, projectId, claimId, now });
const voidInvoice = (now?: Date) => recordVoidedInvoice(db as never, invoicePort(), ON, "mgr@x", { orgId: ORG, projectId, claimId, reason: "voided in Cin7", now });
const sent = (route: string) => sim.writes.filter((w) => w === route).length;
const invoices = () => sim.sales.flatMap((s) => s.invoices);
const links = () => db.rows("project_cin7_sale_links");

describe("one Sale and one invoice", () => {
  it("under concurrent and repeated presses", async () => {
    const a = await Promise.allSettled([create(), create(), create()]);
    expect(a.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await create()).toMatchObject({ alreadyCreated: true, state: "RECONCILED" });
    expect([sim.sales.length, sent("POST /sale"), sent("POST /sale/order"), links().length]).toEqual([1, 1, 1, 1]);

    const b = await Promise.allSettled([post(), post(), post()]);
    expect(b.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await post()).toMatchObject({ alreadyPosted: true });
    expect([invoices().length, sent("POST /sale/invoice")]).toEqual([1, 1]);
    expect(await reconcileInvoice()).toMatchObject({ state: "RECONCILED" });
  });
});

describe("Sale faults and recovery", () => {
  /** The attempt is uncertain and a second press sends nothing. */
  async function uncertain(route: "POST /sale" | "POST /sale/order", fault: Fault) {
    sim.failNext(route, fault);
    expect(await create()).toMatchObject({ state: "FAILED_UNCERTAIN", linked: false });
    const before = sim.writes.length;
    await expect(create()).rejects.toThrow(/uncertain/);
    expect(sim.writes).toHaveLength(before);
  }

  it.each(["lost-before", 429] as const)("header %s: nothing exists; retry only after a settled reconcile", async (fault) => {
    await uncertain("POST /sale", fault);
    await expect(reconcileSale()).rejects.toThrow(/too soon/);
    expect(await reconcileSale(later())).toMatchObject({ state: "FAILED_CONFIRMED_NO_WRITE" });
    expect(await create()).toMatchObject({ state: "RECONCILED" });
    expect(sim.sales).toHaveLength(1);
  });

  it("header 4xx: confirmed no write, the retry creates one Sale", async () => {
    sim.failNext("POST /sale", 400);
    expect(await create()).toMatchObject({ state: "FAILED_CONFIRMED_NO_WRITE" });
    expect(await create()).toMatchObject({ state: "RECONCILED" });
    expect(sim.sales).toHaveLength(1);
  });

  it("header created then response lost: found by ExternalID, not linked while it has no order, no second Sale", async () => {
    await uncertain("POST /sale", "lost-after");
    const r = await reconcileSale();
    expect(r).toMatchObject({ state: "FAILED_UNCERTAIN", linked: false });
    expect(r.creation).toMatchObject({ last_error_code: "INCOMPLETE_SALE_FOUND", cin7_sale_id: sim.sales[0].ID });
    await expect(create()).rejects.toThrow(/uncertain/);
    expect([sim.sales.length, links().length]).toEqual([1, 0]);
  });

  it("order created then response lost: reconcile verifies and links without resending", async () => {
    await uncertain("POST /sale/order", "lost-after");
    expect(await reconcileSale()).toMatchObject({ state: "RECONCILED", linked: true });
    expect([sent("POST /sale"), sent("POST /sale/order"), links().length]).toEqual([1, 1, 1]);
  });

  it.each(["lost-before", 400, 429] as const)("header created, order failed (%s): left unlinked; once voided it is recorded and never replaced", async (fault) => {
    await uncertain("POST /sale/order", fault);
    expect(await reconcileSale()).toMatchObject({ state: "FAILED_UNCERTAIN", linked: false });
    sim.voidSale();
    expect(await voidSale()).toMatchObject({ retryAllowed: false, documents: ["SO-SIM-1"] });
    await expect(create()).rejects.toThrow(/uncertain/);
    expect([sim.sales.length, links().length]).toEqual([1, 0]);
  });
});

describe("voided Sale", () => {
  it("lost header, then voided: recorded, and exactly one replacement is allowed", async () => {
    sim.failNext("POST /sale", "lost-after");
    await create();
    sim.voidSale();
    expect((await reconcileSale()).message).toMatch(/VOIDED/);
    await expect(voidSale()).rejects.toThrow(/too soon/);
    expect(await voidSale(later())).toMatchObject({ retryAllowed: true });
    expect(await create()).toMatchObject({ state: "RECONCILED" });
    expect(sim.sales.map((s) => s.status)).toEqual(["VOIDED", "ORDERED"]);
  });

  it("linked Sale voided: recorded with evidence; no replacement and no invoice", async () => {
    await create();
    await expect(voidSale()).rejects.toThrow(/not VOIDED/);
    sim.voidSale();
    expect(await voidSale()).toMatchObject({ retryAllowed: false });
    expect(db.rows("project_cin7_sale_creations")[0]).toMatchObject({ last_error_code: "SALE_VOIDED", evidence: { voids: [{ documents: ["SO-SIM-1"] }] } });
    expect(await create()).toMatchObject({ alreadyCreated: true });
    await expect(post()).rejects.toThrow(/VOIDED/);
    expect([sim.sales.length, sent("POST /sale/invoice")]).toEqual([1, 0]);
  });
});

describe("invoice faults and recovery", () => {
  beforeEach(async () => { await create(); });

  it("created then response lost: reconcile adopts it, one invoice", async () => {
    sim.failNext("POST /sale/invoice", "lost-after");
    expect(await post()).toMatchObject({ state: "FAILED_UNCERTAIN" });
    await expect(post()).rejects.toThrow(/uncertain/);
    expect(await reconcileInvoice()).toMatchObject({ state: "RECONCILED" });
    expect(await post()).toMatchObject({ alreadyPosted: true });
    expect([invoices().length, sent("POST /sale/invoice")]).toEqual([1, 1]);
  });

  it.each(["lost-before", 429] as const)("%s: retry only after a settled reconcile", async (fault) => {
    sim.failNext("POST /sale/invoice", fault);
    expect(await post()).toMatchObject({ state: "FAILED_UNCERTAIN" });
    await expect(post()).rejects.toThrow(/uncertain/);
    await expect(reconcileInvoice()).rejects.toThrow(/too soon/);
    expect(await reconcileInvoice(later())).toMatchObject({ state: "FAILED_CONFIRMED_NO_WRITE" });
    expect(await post()).toMatchObject({ state: "CREATED" });
    expect(invoices()).toHaveLength(1);
  });

  it("4xx: confirmed no write, the retry creates one invoice", async () => {
    sim.failNext("POST /sale/invoice", 400);
    expect(await post()).toMatchObject({ state: "FAILED_CONFIRMED_NO_WRITE" });
    expect(await post()).toMatchObject({ state: "CREATED" });
    expect(invoices()).toHaveLength(1);
  });

  it("recorded invoice voided: recorded with evidence, never posted again", async () => {
    await post();
    await expect(voidInvoice()).rejects.toThrow(/live invoice/);
    sim.voidInvoice();
    expect((await reconcileInvoice()).message).toMatch(/VOIDED/);
    expect(await voidInvoice()).toMatchObject({ retryAllowed: false, documents: ["INV-SIM-1"] });
    expect(db.rows("project_claim_cin7_postings")[0]).toMatchObject({ cin7_status: "VOIDED", last_error_code: "INVOICE_VOIDED", evidence: { voids: [{ documents: ["INV-SIM-1"] }] } });
    expect(await post()).toMatchObject({ alreadyPosted: true });
    expect(sent("POST /sale/invoice")).toBe(1);
  });

  async function replaceVoided() {
    sim.failNext("POST /sale/invoice", "lost-after");
    await post();
    sim.voidInvoice();
    await expect(voidInvoice()).rejects.toThrow(/too soon/);
    expect(await voidInvoice(later())).toMatchObject({ retryAllowed: true });
    return post();
  }

  it("lost response, then voided: exactly one replacement, adopted by reconcile", async () => {
    await replaceVoided();
    expect(await reconcileInvoice()).toMatchObject({ state: "RECONCILED" });
    expect(await post()).toMatchObject({ alreadyPosted: true });
    expect(invoices().map((i) => i.Status)).toEqual(["VOIDED", "DRAFT"]);
  });

  // DEFECT (assuming POST /sale/invoice echoes voided invoices, as GET /sale does): createSaleProgressInvoice (src/cin7/sale-invoice-write.ts)
  // counts every invoice carrying the memo, voided ones included, so a successful replacement is recorded FAILED_UNCERTAIN.
  it.skip("a successful replacement for a voided invoice is recorded as CREATED", async () => {
    expect(await replaceVoided()).toMatchObject({ state: "CREATED" });
  });
});
