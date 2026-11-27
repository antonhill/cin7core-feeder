import { beforeEach, describe, expect, it, vi } from "vitest";
import { requireModuleAccess } from "@/lib/authorization";
import { requireOrgAdmin } from "@/lib/require-org-admin";
import { requireCurrentOrg } from "@/lib/current-org";
import { holdsManagerRoleForCommercialApproval } from "@/lib/approvals/role-store";
import { NEWQUIP_POC_ORG_IDS } from "@/newquip/access";
import * as scopeStore from "@/lib/projects/scope-store";
import * as catalogue from "@/lib/projects/catalogue-search";
import * as saleStore from "@/lib/projects/cin7-sale-creation-store";
import * as postingStore from "@/lib/projects/cin7-posting-store";
import * as bm from "@/lib/projects/business-manager";
import * as actions from "../cin7-actions";

// THE BUSINESS-MANAGER MODEL (UAT P0 2026-11-27). In the NewQuip organisation the explicit functional MANAGER role is what authorises Manager work, whatever the organisation tier
// (member / admin / owner); an owner/admin WITHOUT the role is NOT a Manager (admin = system administration). Elsewhere an org owner/admin, unchanged. These tests use the REAL
// business-manager.ts and the real action layer; only the session, the role lookup and the stores are replaced.
vi.mock("server-only", () => ({}));
vi.mock("@/lib/authorization", () => ({ requireModuleAccess: vi.fn() }));
vi.mock("@/lib/require-org-admin", () => ({ requireOrgAdmin: vi.fn() }));
vi.mock("@/lib/current-org", () => ({ requireCurrentOrg: vi.fn() }));
vi.mock("@/lib/demo-mode/context", () => ({ assertNoDemoImpersonation: vi.fn(async () => undefined) }));
vi.mock("@/lib/approvals/role-store", () => ({ holdsManagerRoleForCommercialApproval: vi.fn() }));
vi.mock("@/lib/projects/scope-access", async (orig) => ({ ...(await orig<typeof import("@/lib/projects/scope-access")>()), guardBillingScope: vi.fn(() => Promise.resolve()) }));
vi.mock("@/lib/activity-log", () => ({ logActivity: vi.fn(() => Promise.resolve()) }));
vi.mock("@/lib/projects/cin7-adapter", () => ({ buildCin7Port: vi.fn(() => ({})), singleActiveInstanceId: vi.fn(async () => "30eac8f2-d55c-486c-be70-a5f2d778a761") }));
vi.mock("@/lib/projects/cin7-sale-creation-adapter", () => ({ buildSaleCreationPort: vi.fn(() => ({ resolveProducts: async () => ({ ids: new Map(), missing: [] }) })) }));
vi.mock("@/lib/projects/catalogue-search", () => ({ searchCatalogue: vi.fn(async () => ({ products: [], detail: "" })), resolveVariationProducts: vi.fn() }));
vi.mock("@/lib/projects/scope-store", async (orig) => ({ ...(await orig<typeof import("@/lib/projects/scope-store")>()), resolveScopeItem: vi.fn(async () => []), loadProjectScope: vi.fn(async () => ({ items: [], blockers: [] })) }));
vi.mock("@/lib/projects/cin7-sale-creation-store", async (orig) => ({ ...(await orig<typeof import("@/lib/projects/cin7-sale-creation-store")>()), createSaleForProject: vi.fn(async () => ({ state: "X", message: "", creation: {}, linked: false })), reconcileSaleCreation: vi.fn(async () => ({ state: "X", message: "", creation: {}, linked: false })) }));
vi.mock("@/lib/projects/cin7-posting-store", async (orig) => ({ ...(await orig<typeof import("@/lib/projects/cin7-posting-store")>()), postClaimToCin7: vi.fn(async () => ({ state: "X", message: "", posting: { id: "p", cin7_invoice_number: null, idempotency_key: "k" } })), loadSaleLink: vi.fn(async () => ({ id: "l", instance_id: "30eac8f2-d55c-486c-be70-a5f2d778a761", cin7_sale_id: "s" })) }));
vi.mock("@/lib/projects/cin7-sale-recovery-store", () => ({ recoverLinkExistingSale: vi.fn(async () => ({})) }));
const INSTANCE = "30eac8f2-d55c-486c-be70-a5f2d778a761";
vi.mock("@/supabase/server", () => ({
  createServiceRoleClient: () => ({ __db: true, from: () => ({ select: () => ({ eq: () => ({ eq: async () => ({ data: [{ id: INSTANCE, name: "NewQuip POC" }], error: null }) }) }) }) }),
}));

const NQ = NEWQUIP_POC_ORG_IDS[0];
const OTHER = "00000000-0000-0000-0000-000000000099";
type Who = { orgId?: string; tier?: "member" | "admin" | "owner"; manager?: boolean };
const as = (o: Who) => {
  const orgId = o.orgId ?? NQ;
  vi.mocked(requireModuleAccess).mockResolvedValue({ orgId, userId: "sean", email: "sean@newquip.co.za" } as never);
  vi.mocked(requireCurrentOrg).mockResolvedValue({ orgId, userId: "sean" } as never);
  vi.mocked(requireOrgAdmin).mockImplementation(async () => { if (o.tier !== "admin" && o.tier !== "owner") throw new Error("Only an org owner or admin can do that."); return { orgId, userId: "sean" } as never; });
  vi.mocked(holdsManagerRoleForCommercialApproval).mockResolvedValue(o.manager === true);
};
const MAP = { itemId: "i1", kind: "MAP_LINES" as const, lines: [{ sku: "NQ3444", factor: 1 }], reason: "UAT: Sean confirmed NQ3444 for the PVC door" };
const gatesSeen = () => vi.mocked(scopeStore.resolveScopeItem).mock.calls[0][2];
beforeEach(() => { vi.clearAllMocks(); });

describe("business-manager: who is a Manager", () => {
  it("NewQuip: the Manager role qualifies at EVERY tier (member, admin, owner)", async () => {
    for (const tier of ["member", "admin", "owner"] as const) { as({ tier, manager: true }); expect(await bm.callerIsBusinessManager()).toBe(true); }
  });
  it("NewQuip: an owner/admin WITHOUT the Manager role is not a Manager (admin is system administration)", async () => {
    for (const tier of ["admin", "owner"] as const) { as({ tier, manager: false }); expect(await bm.callerIsBusinessManager()).toBe(false); await expect(bm.requireBusinessManager("x")).rejects.toThrow(/Manager role/); }
  });
  it("NewQuip: Rep / Estimator / Administrator-only / no role (the lookup says no) are refused", async () => {
    as({ tier: "member", manager: false }); expect(await bm.callerIsBusinessManager()).toBe(false);
  });
  it("a role lookup error fails closed", async () => {
    as({ manager: true }); vi.mocked(holdsManagerRoleForCommercialApproval).mockRejectedValue(new Error("db down")); expect(await bm.callerIsBusinessManager()).toBe(false);
  });
  it("no session / no organisation fails closed", async () => {
    as({ manager: true }); vi.mocked(requireCurrentOrg).mockRejectedValue(new Error("not signed in")); expect(await bm.callerIsBusinessManager()).toBe(false);
  });
  it("every other organisation: unchanged, an org owner/admin (the Manager role there means nothing)", async () => {
    as({ orgId: OTHER, tier: "admin", manager: false }); expect(await bm.callerIsBusinessManager()).toBe(true);
    as({ orgId: OTHER, tier: "member", manager: true }); expect(await bm.callerIsBusinessManager()).toBe(false);
    expect(holdsManagerRoleForCommercialApproval).not.toHaveBeenCalledWith(expect.anything(), OTHER, expect.anything());
  });
});

describe("Sean: NewQuip Manager, organisation tier MEMBER, can do the Manager work", () => {
  beforeEach(() => as({ tier: "member", manager: true }));
  it("maps and resolves product scope; the actor recorded is Sean from the session", async () => {
    expect((await actions.resolveScopeItemAction("p1", MAP)).ok).toBe(true);
    expect(gatesSeen()).toMatchObject({ isManager: true, canMapProducts: true });
    expect(vi.mocked(scopeStore.resolveScopeItem).mock.calls[0][3]).toBe("sean@newquip.co.za");
  });
  it("searches products to map", async () => { expect((await actions.searchMappingProductsAction("door")).ok).toBe(true); });
  it("creates and reconciles the Advanced Sale (the store receives isManager=true; the write switch still decides whether anything is sent)", async () => {
    await actions.createCin7SaleAction("p1", { confirmation: "x", customerName: "c", location: "MSTR", revenueAccount: "200", cin7TaxRule: "t" });
    expect(vi.mocked(saleStore.createSaleForProject).mock.calls[0][2]).toMatchObject({ isManager: true, writesEnabled: false });
    await actions.reconcileCin7SaleCreationAction("p1").catch(() => null);
  });
  it("posts an approved invoice (store receives isManager=true)", async () => {
    const r = await actions.postClaimToCin7Action("p1", "c1", "x");
    expect(vi.mocked(postingStore.postClaimToCin7).mock.calls[0]?.[2], r.error).toMatchObject({ isManager: true });
  });
});

describe("negative: who is refused Manager work", () => {
  const roleless: Array<[string, Who]> = [["Rep / Estimator / Administrator-only member", { tier: "member", manager: false }], ["an org ADMIN without the Manager role", { tier: "admin", manager: false }], ["an org OWNER without the Manager role", { tier: "owner", manager: false }], ["another organisation's Manager", { orgId: OTHER, tier: "member", manager: true }]];
  it.each(roleless)("%s cannot map, create the Sale or post", async (_n, who) => {
    as(who);
    await actions.resolveScopeItemAction("p1", MAP);
    if (who.orgId) expect(scopeStore.resolveScopeItem).not.toHaveBeenCalled(); // another organisation never reaches the store
    else { expect(scopeStore.resolveScopeItem).toHaveBeenCalledTimes(1); expect(gatesSeen()).toMatchObject({ isManager: false, canMapProducts: false }); } // the store is the second gate: it refuses these gates
    expect((await actions.searchMappingProductsAction("door")).ok).toBe(false);
    await actions.createCin7SaleAction("p1", { confirmation: "x", customerName: "c", location: "MSTR", revenueAccount: "200", cin7TaxRule: "t" });
    const sale = vi.mocked(saleStore.createSaleForProject).mock.calls[0]?.[2]; if (sale) expect(sale).toMatchObject({ isManager: false });
    await actions.postClaimToCin7Action("p1", "c1", "x");
    const post = vi.mocked(postingStore.postClaimToCin7).mock.calls[0]?.[2]; if (post) expect(post).toMatchObject({ isManager: false });
  });
});

describe("admin-only configuration stays admin-only (justified: shared configuration / break-glass, not Manager tasks)", () => {
  it("a Manager who is not an org admin cannot save a REUSABLE mapping or run Sale recovery", async () => {
    as({ tier: "member", manager: true });
    const r = await actions.resolveScopeItemAction("p1", { ...MAP, saveAsReusable: true });
    expect(r.ok).toBe(false); expect(r.error).toMatch(/owner\/admin/);
    const rec = await actions.recoverLinkCin7SaleAction("p1", { saleId: "s", customerName: "c", location: "MSTR", revenueAccount: "200", cin7TaxRule: "t", reason: "r" });
    expect(rec.ok).toBe(false); expect(rec.error).toMatch(/organisation administrator/);
  });
});
