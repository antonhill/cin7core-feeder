import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { FakeDb } from "@/lib/projects/__tests__/fake-db";
import { requireModuleAccess } from "@/lib/authorization";
import { requireOrgAdmin } from "@/lib/require-org-admin";
import { resolveActing } from "@/lib/demo-mode/context";
import { resolveRoles } from "@/lib/approvals/role-store";

// REP ISOLATION through the REAL server actions: one Rep must not read, change, send, record against or even detect another Rep's quotation. Only the session and role lookup are replaced.
let db: FakeDb;
vi.mock("server-only", () => ({}));
vi.mock("@/lib/authorization", () => ({ requireModuleAccess: vi.fn() }));
vi.mock("@/lib/require-org-admin", () => ({ requireOrgAdmin: vi.fn() }));
vi.mock("@/newquip/require-newquip-poc-org", () => ({ requireNewquipPocOrg: vi.fn(async () => ({ orgId: "org-a" })) }));
vi.mock("@/supabase/server", () => ({ createServiceRoleClient: () => db }));
vi.mock("@/lib/activity-log", () => ({ logActivity: vi.fn(() => Promise.resolve()) }));
vi.mock("@/lib/approvals/role-store", () => ({ resolveRoles: vi.fn(), canSeeCosts: vi.fn(async () => false) }));
vi.mock("@/lib/approvals/role-switch-store", () => ({ narrowTier: vi.fn(async () => true), resolveSwitchState: vi.fn(async () => null) }));
vi.mock("@/lib/demo-mode/context", async (orig) => ({ ...(await orig<typeof import("@/lib/demo-mode/context")>()), resolveActing: vi.fn() }));
import * as main from "../actions";
import * as customer from "../customer-actions";
import * as docs from "../document-actions";
import * as delivery from "../delivery-actions";
import * as gov from "../governance-actions";
import * as budget from "../budget-actions";
import * as mapping from "../mapping-actions";
import * as tmpl from "../template-adoption-actions";

const NOT_FOUND = /not found/i;
const as = (email: string, roles: string[], admin = false) => {
  vi.mocked(requireModuleAccess).mockResolvedValue({ orgId: "org-a", userId: `u-${email}`, email } as never);
  vi.mocked(resolveActing).mockResolvedValue({ orgId: "org-a", userId: `u-${email}`, email, tier: null, demo: null } as never);
  vi.mocked(requireOrgAdmin).mockImplementation(async () => { if (!admin) throw new Error("no"); return undefined as never; });
  vi.mocked(resolveRoles).mockResolvedValue(new Set(roles) as never);
};
const seed = (id: string, by: string, over: Record<string, unknown> = {}) => db.rows("newquip_quotes").push({ id, org_id: "org-a", quote_ref: `NQ-${id}`, revision: 1, state: "REP_DRAFT", draft: {}, created_by_email: by, handoff_by_email: null, customer_name: "Farm " + id, site_name: "S", contract_cents: null, project_id: null, created_at: "2026-12-01T00:00:00Z", ...over } as never);
beforeEach(() => { vi.stubEnv("NEWQUIP_TEST_DISABLE_REP_ISOLATION", ""); db = new FakeDb(); db.deliveryApplied = true; seed("qa", "rep-a@x.test"); seed("qb", "rep-b@x.test"); seed("qe", "rep-a@x.test", { state: "ESTIMATOR_REVIEW", handoff_by_email: "rep-a@x.test" }); });
afterEach(() => { vi.unstubAllEnvs(); });

describe("one Rep cannot reach another Rep's quotation through any action", () => {
  it("lists only their own", async () => {
    as("rep-b@x.test", ["REP"]);
    const r = await main.listGrowerQuotesAction();
    expect(r.data!.map((q) => q.id)).toEqual(["qb"]);
    as("rep-a@x.test", ["REP"]);
    expect((await main.listGrowerQuotesAction()).data!.map((q) => q.id).sort()).toEqual(["qa", "qe"]);
  });
  it("reads: the quotation, its page bundle, its customer, documents, delivery and scope all say 'not found'", async () => {
    as("rep-b@x.test", ["REP"]);
    for (const res of [
      await main.getGrowerQuoteAction("qa"), await main.getQuotePageBundleAction("qa"), await customer.getQuoteCustomerAction("qa"), await docs.getQuoteDocumentsAction("qa"),
      await delivery.getQuoteDeliveryAction("qa"), await gov.getCommercialReadinessAction("qa"), await budget.getBudgetStatusAction("qa"), await mapping.getQuoteScopeAction("qa"),
    ] as Array<{ ok: boolean; error?: string }>) {
      expect(res.ok).toBe(false); expect(res.error).toMatch(NOT_FOUND);
    }
  });
  it("writes: saving a draft, choosing a customer, handing off, sending, recording a response, revoking links and issuing a document are all refused and change nothing", async () => {
    as("rep-b@x.test", ["REP"]);
    const before = JSON.stringify(db.rows("newquip_quotes"));
    const results = [
      await main.saveGrowerDraftAction("qa", {} as never), await customer.selectQuoteCustomerAction("qa", "Some Farm"), await customer.clearQuoteCustomerAction("qa", true),
      await main.sendGrowerQuoteUnpricedToEstimatorAction("qa", true), await delivery.sendQuoteToCustomerAction("qa", { to: ["c@x.test"], message: "", idempotencyKey: "k", documentId: "d" } as never),
      await delivery.recordCustomerResponseAction("qa", { response: "ACCEPTED" } as never), await delivery.revokeResponseLinksAction("qa", "no reason"), await docs.issueQuoteDocumentAction("qa"),
      await main.approveGrowerQuoteAction("qa"), await tmpl.adoptTemplateRevisionAction("qa", { reason: "r", expectedDraftHash: "h", acknowledgeImpact: true, acknowledgedTotalExVat: 0, confirmNewLedPackage: false } as never),
    ] as Array<{ ok: boolean; error?: string }>;
    for (const r of results) { expect(r.ok).toBe(false); }
    expect(results.filter((r) => /not found/i.test(r.error ?? "")).length).toBeGreaterThanOrEqual(8);   // the rest are refused for role reasons first; either way nothing is written
    expect(JSON.stringify(db.rows("newquip_quotes"))).toBe(before);
    expect(db.rows("newquip_quote_responses") ?? []).toHaveLength(0);
  });
  it("an id that does not exist and another Rep's id are indistinguishable", async () => {
    as("rep-b@x.test", ["REP"]);
    const a = await main.getGrowerQuoteAction("qa"); const z = await main.getGrowerQuoteAction("does-not-exist");
    expect(a).toEqual(z);
  });
  it("an Estimator reaches the handed-off quotation but not a Rep's draft; a Manager reaches both", async () => {
    as("est@x.test", ["ESTIMATOR"]);
    const g = await main.getGrowerQuoteAction("qe"); expect(g.error ?? "").not.toMatch(NOT_FOUND);
    expect((await main.getGrowerQuoteAction("qa")).error).toMatch(NOT_FOUND);
    expect((await main.getGrowerQuoteAction("qb")).error).toMatch(NOT_FOUND);
    as("mgr@x.test", ["REP", "ESTIMATOR", "MANAGER"], true);
    for (const id of ["qa", "qb", "qe"]) expect((await main.getGrowerQuoteAction(id)).error ?? "").not.toMatch(NOT_FOUND);
    expect((await main.listGrowerQuotesAction()).data!).toHaveLength(3);
  });
});

describe("every quotation action is gated (static coverage)", () => {
  const dir = join(__dirname, "..");
  const files = ["actions", "budget-actions", "cost-actions", "customer-actions", "delivery-actions", "document-actions", "governance-actions", "mapping-actions", "pricing-actions", "supplier-actions", "template-adoption-actions", "auto-pricing-actions"];
  const GATES = /assertQuoteAccessFor\(|assertQuoteAccess\(|canAccessQuote\(|documentsViewOf\(|deliveryViewOf\(|\bviewOf\(|\bstep\(|\brun\(|\bgateQuote\(/;
  it.each(files)("%s: each exported action taking a quotation id reaches a quotation access check", (f) => {
    const src = readFileSync(join(dir, `${f}.ts`), "utf8");
    const parts = src.split(/^(?=export async function )/m).filter((p) => /^export async function \w+\(\s*quoteId\s*:/.test(p));
    for (const p of parts) expect(GATES.test(p), `${f}: ${p.split("(")[0]} has no quotation access check`).toBe(true);
  });
  it("the shared runners themselves perform the check", () => {
    expect(readFileSync(join(dir, "actions.ts"), "utf8")).toMatch(/async function step\([\s\S]*?assertQuoteAccessFor\(a, quoteId\)/);
    expect(readFileSync(join(dir, "pricing-actions.ts"), "utf8")).toMatch(/async function run\([\s\S]*?assertQuoteAccessFor\(a, quoteId\)/);
    expect(readFileSync(join(dir, "page-reads.ts"), "utf8")).toMatch(/deliveryViewOf[\s\S]*?assertQuoteAccess\(db, a, quoteId\)/);
    expect(readFileSync(join(dir, "page-reads.ts"), "utf8")).toMatch(/documentsViewOf[\s\S]*?assertQuoteAccess\(db, a, quoteId\)/);
  });
  it("every route that serves quotation data checks access", () => {
    for (const r of ["newquip-budget-preview/[id]", "newquip-quote-preview/[id]", "newquip-quote-responses", "newquip-response-evidence/[id]", "newquip-quote-documents/[id]", "newquip-budget-variance/[id]"]) {
      expect(readFileSync(join(__dirname, "..", "..", "api", r, "route.ts"), "utf8"), r).toMatch(/assertQuoteAccess\(/);
    }
  });
});
