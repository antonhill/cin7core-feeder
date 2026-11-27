import { beforeEach, describe, expect, it, vi } from "vitest";
import { requireModuleAccess } from "@/lib/authorization";
import { requireOrgAdmin } from "@/lib/require-org-admin";
import { requireCurrentOrg } from "@/lib/current-org";
import { resolveRoles } from "@/lib/approvals/role-store";
import { NEWQUIP_POC_ORG_IDS } from "@/newquip/access";
import * as scopeStore from "@/lib/projects/scope-store";
import * as catalogue from "@/lib/projects/catalogue-search";
import * as actions from "../cin7-actions";

// Who may MAP project equipment to Cin7 products: the NewQuip functional Manager role OR an org owner/admin. Nothing else about Manager authority widens.
vi.mock("server-only", () => ({}));
vi.mock("@/lib/authorization", () => ({ requireModuleAccess: vi.fn() }));
vi.mock("@/lib/require-org-admin", () => ({ requireOrgAdmin: vi.fn() }));
vi.mock("@/lib/current-org", () => ({ requireCurrentOrg: vi.fn() }));
vi.mock("@/lib/approvals/role-store", () => ({ resolveRoles: vi.fn() }));
vi.mock("@/lib/projects/scope-access", async (orig) => ({ ...(await orig<typeof import("@/lib/projects/scope-access")>()), guardBillingScope: vi.fn(() => Promise.resolve()) }));
vi.mock("@/lib/activity-log", () => ({ logActivity: vi.fn(() => Promise.resolve()) }));
vi.mock("@/lib/projects/cin7-adapter", () => ({ buildCin7Port: vi.fn(), singleActiveInstanceId: vi.fn() }));
vi.mock("@/lib/projects/cin7-sale-creation-adapter", () => ({ buildSaleCreationPort: vi.fn(() => ({ resolveProducts: async () => ({ ids: new Map(), missing: [] }) })) }));
vi.mock("@/lib/projects/catalogue-search", () => ({ searchCatalogue: vi.fn(async () => ({ products: [], detail: "" })), resolveVariationProducts: vi.fn() }));
vi.mock("@/lib/projects/scope-store", async (orig) => ({ ...(await orig<typeof import("@/lib/projects/scope-store")>()), resolveScopeItem: vi.fn(async () => []), loadProjectScope: vi.fn(async () => ({ items: [{ id: "i1", description: "PVC door", unit: "each", quantity: 12 }] })) }));
const INSTANCE = "30eac8f2-d55c-486c-be70-a5f2d778a761";
vi.mock("@/supabase/server", () => ({
  createServiceRoleClient: () => ({ from: () => ({ select: () => ({ eq: () => ({ eq: async () => ({ data: [{ id: INSTANCE, name: "NewQuip POC" }], error: null }) }) }) }) }),
}));

const NQ = NEWQUIP_POC_ORG_IDS[0];
const as = (o: { orgId?: string; admin?: boolean; roles?: string[] }) => {
  vi.mocked(requireModuleAccess).mockResolvedValue({ orgId: o.orgId ?? NQ, userId: "sean", email: "sean@newquip.co.za" } as never);
  vi.mocked(requireCurrentOrg).mockResolvedValue({ orgId: o.orgId ?? NQ, userId: "sean" } as never);
  vi.mocked(requireOrgAdmin).mockImplementation(async () => { if (!o.admin) throw new Error("no"); return {} as never; });
  vi.mocked(resolveRoles).mockResolvedValue(new Set(o.roles ?? []) as never);
};
const MAP = { itemId: "i1", kind: "MAP_LINES" as const, lines: [{ sku: "NQ3444", factor: 1 }], reason: "UAT: Sean confirmed NQ3444 for the PVC door" };
const gatesSeen = () => vi.mocked(scopeStore.resolveScopeItem).mock.calls[0][2];
beforeEach(() => { vi.clearAllMocks(); });

describe("the NewQuip Manager role can map equipment without organisation-admin rights", () => {
  it("a Manager who is only an org member may map; the store is told so, and is NOT told they are an org admin", async () => {
    as({ roles: ["MANAGER"] });
    const r = await actions.resolveScopeItemAction("p1", MAP);
    expect(r.ok).toBe(true);
    expect(gatesSeen()).toEqual({ isManager: false, canMapProducts: true });
    expect(vi.mocked(scopeStore.resolveScopeItem).mock.calls[0][3]).toBe("sean@newquip.co.za"); // the actor recorded is Sean, from the session
  });
  it("Rep and Estimator (and a member with no process role) cannot map", async () => {
    for (const roles of [["REP"], ["ESTIMATOR"], ["REP", "ESTIMATOR"], []]) {
      vi.clearAllMocks(); as({ roles });
      await actions.resolveScopeItemAction("p1", MAP);
      expect(gatesSeen()).toEqual({ isManager: false, canMapProducts: false });
    }
  });
  it("an org owner/admin keeps everything", async () => {
    as({ admin: true, roles: [] });
    await actions.resolveScopeItemAction("p1", MAP);
    expect(gatesSeen()).toEqual({ isManager: true, canMapProducts: true });
  });
  it("organisation isolation: the Manager role in any other organisation maps nothing", async () => {
    as({ orgId: "00000000-0000-0000-0000-000000000099", roles: ["MANAGER"] });
    const r = await actions.resolveScopeItemAction("p1", MAP);
    expect(r.ok).toBe(false); expect(r.error).toMatch(/Not enabled/);
    expect(scopeStore.resolveScopeItem).not.toHaveBeenCalled();
  });
  it("a role resolution failure fails closed", async () => {
    as({}); vi.mocked(resolveRoles).mockRejectedValue(new Error("db down"));
    await actions.resolveScopeItemAction("p1", MAP);
    expect(gatesSeen().canMapProducts).toBe(false);
  });
  it("saving a REUSABLE mapping stays org owner/admin only", async () => {
    as({ roles: ["MANAGER"] });
    const r = await actions.resolveScopeItemAction("p1", { ...MAP, saveAsReusable: true });
    expect(r.ok).toBe(false); expect(r.error).toMatch(/owner\/admin/);
    expect(scopeStore.resolveScopeItem).not.toHaveBeenCalled();
  });
  it("a session whose current org differs from the action's org fails closed", async () => {
    as({ roles: ["MANAGER"] });
    vi.mocked(requireCurrentOrg).mockResolvedValue({ orgId: "00000000-0000-0000-0000-000000000099", userId: "sean" } as never);
    await actions.resolveScopeItemAction("p1", MAP);
    expect(gatesSeen().canMapProducts).toBe(false);
  });
  it("another organisation's Manager cannot search products to map", async () => {
    as({ orgId: "00000000-0000-0000-0000-000000000099", roles: ["MANAGER"] });
    expect((await actions.searchMappingProductsAction("door")).ok).toBe(false);
    expect(catalogue.searchCatalogue).not.toHaveBeenCalled();
  });
  it("a saved mapping applied by a Manager is still a MAP (never an exclusion); an EXCLUDE request with a saved version cannot become one", async () => {
    as({ roles: ["MANAGER"] });
    await actions.resolveScopeItemAction("p1", { itemId: "i1", kind: "EXCLUDE", useSavedVersion: 1, reason: "reason long enough" }).catch(() => null);
    const c = vi.mocked(scopeStore.resolveScopeItem).mock.calls[0];
    if (c) expect(c[4].kind).toBe("MAP_LINES");
  });
  it("the mapping product search is for Managers and admins only", async () => {
    as({ roles: ["MANAGER"] }); expect((await actions.searchMappingProductsAction("door")).ok).toBe(true);
    as({ roles: ["REP"] }); expect((await actions.searchMappingProductsAction("door")).ok).toBe(false);
    as({ admin: true }); expect((await actions.searchMappingProductsAction("door")).ok).toBe(true);
    expect(catalogue.searchCatalogue).toHaveBeenCalledTimes(2);
  });
});

describe("the store: Manager may MAP but never EXCLUDE (equipment is not silently dropped)", () => {
  const actual = async () => await vi.importActual<typeof import("@/lib/projects/scope-store")>("@/lib/projects/scope-store");
  const db = { from: () => ({ select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) }) }) } as never;
  const port = { resolveProducts: async () => ({ missing: [] }) } as never;
  const input = { orgId: NQ, projectId: "p1", itemId: "i1", reason: "reason long enough" };
  it("EXCLUDE by the mapping role is refused before anything is read", async () => {
    const { resolveScopeItem } = await actual();
    await expect(resolveScopeItem(db, port, { isManager: false, canMapProducts: true }, "sean@x", { ...input, kind: "EXCLUDE" })).rejects.toThrow(/exclude/);
  });
  it("MAP by the mapping role passes the gate (it reaches the project lookup)", async () => {
    const { resolveScopeItem } = await actual();
    await expect(resolveScopeItem(db, port, { isManager: false, canMapProducts: true }, "sean@x", { ...input, kind: "MAP_LINES", lines: [{ sku: "NQ3444", factor: 1 }] })).rejects.toThrow(/Project not found/);
  });
  it("neither role: refused for both kinds; org admin may exclude", async () => {
    const { resolveScopeItem } = await actual();
    for (const kind of ["MAP", "MAP_LINES", "EXCLUDE"] as const)
      await expect(resolveScopeItem(db, port, { isManager: false, canMapProducts: false }, "rep@x", { ...input, kind })).rejects.toThrow(/Only a manager/);
    await expect(resolveScopeItem(db, port, { isManager: true }, "admin@x", { ...input, kind: "EXCLUDE" })).rejects.toThrow(/Project not found/);
  });
});
